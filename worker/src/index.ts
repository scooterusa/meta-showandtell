/**
 * meta-showandtell: authentication + signaling Worker.
 *
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root for the terms of use.
 *
 * Responsibilities
 *  - POST /api/auth   Check the supplied key against the ACCESS_KEY variable,
 *                     then hand back a short-lived signed session token plus
 *                     ICE (STUN/TURN) servers.
 *  - GET  /api/ws     WebSocket signaling relay (one Durable Object "room").
 *                     Requires a valid session token.
 *
 * The key is never shipped in the front-end. It only exists as a Worker
 * variable (secret) named ACCESS_KEY.
 */
import {DurableObject} from 'cloudflare:workers';

interface Env {
  /** 24 alphanumeric, case-sensitive characters. Set with `wrangler secret put`. */
  ACCESS_KEY: string;
  /** Comma-separated list of allowed browser origins. */
  ALLOWED_ORIGINS?: string;
  /** Optional Cloudflare Realtime TURN credentials (enables relay fallback). */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  ROOM: DurableObjectNamespace<Room>;
}

type Role = 'host' | 'viewer';

const KEY_RE = /^[A-Za-z0-9]{24}$/;
const ID_RE = /^[a-f0-9]{10}$/;
const PROTOCOL = 'showandtell.v1';
const TOKEN_TTL_S = 12 * 60 * 60;
const MAX_VIEWERS = 4;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_MESSAGE_BYTES = 64 * 1024;

const enc = new TextEncoder();

/* ------------------------------------------------------------------ utils */

function b64url(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {Vary: 'Origin'};
  if (origin) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'POST, GET, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

function json(
  body: unknown,
  status: number,
  origin: string | null,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...corsHeaders(origin),
      ...extra,
    },
  });
}

/** Browsers always send Origin on cross-site POST and WebSocket requests. */
function checkOrigin(env: Env, request: Request): {ok: boolean; origin: string | null} {
  const origin = request.headers.get('Origin');
  if (!origin) return {ok: true, origin: null}; // non-browser client; the key still protects it
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return allowed.includes(origin) ? {ok: true, origin} : {ok: false, origin: null};
}

/* ----------------------------------------------------------- key + tokens */

type KeyResult = 'ok' | 'bad' | 'misconfigured';

async function verifyKey(env: Env, supplied: unknown): Promise<KeyResult> {
  if (typeof env.ACCESS_KEY !== 'string' || !KEY_RE.test(env.ACCESS_KEY)) {
    return 'misconfigured';
  }
  if (typeof supplied !== 'string' || !KEY_RE.test(supplied)) return 'bad';
  // Hash both sides so the comparison is fixed length, then compare in constant time.
  const [a, b] = await Promise.all([sha256(supplied), sha256(env.ACCESS_KEY)]);
  return crypto.subtle.timingSafeEqual(a, b) ? 'ok' : 'bad';
}

async function signingKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    enc.encode('showandtell-token-v1:' + env.ACCESS_KEY),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign', 'verify'],
  );
}

async function mintToken(env: Env, role: Role): Promise<{token: string; expiresAt: number}> {
  const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_S;
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(9)));
  const payload = b64url(enc.encode(JSON.stringify({r: role, e: expiresAt, n: nonce})));
  const sig = await crypto.subtle.sign('HMAC', await signingKey(env), enc.encode(payload));
  return {token: `${payload}.${b64url(sig)}`, expiresAt};
}

async function verifyToken(env: Env, token: string): Promise<Role | null> {
  if (KEY_RE.test(env.ACCESS_KEY ?? '') === false) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const ok = await crypto.subtle.verify(
      'HMAC',
      await signingKey(env),
      fromB64url(parts[1]),
      enc.encode(parts[0]),
    );
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64url(parts[0]))) as {
      r?: string;
      e?: number;
    };
    if (typeof p.e !== 'number' || p.e < Date.now() / 1000) return null;
    return p.r === 'host' || p.r === 'viewer' ? p.r : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------- ICE config */

const FALLBACK_ICE: RTCIceServerLike[] = [
  {urls: ['stun:stun.cloudflare.com:3478']},
  {urls: ['stun:stun.l.google.com:19302']},
];

interface RTCIceServerLike {
  urls: string | string[];
  username?: string;
  credential?: string;
}

async function getIceServers(env: Env): Promise<RTCIceServerLike[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return FALLBACK_ICE;
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
        env.TURN_KEY_ID,
      )}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ttl: TOKEN_TTL_S}),
      },
    );
    if (!res.ok) return FALLBACK_ICE;
    const data = (await res.json()) as {iceServers?: RTCIceServerLike[]};
    if (!Array.isArray(data.iceServers) || data.iceServers.length === 0) return FALLBACK_ICE;
    // Port 53 URLs are blocked by browsers and only cause connection delays.
    return data.iceServers.map(s => ({
      ...s,
      urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(u => !/:53(\?|$)/.test(u)),
    }));
  } catch {
    return FALLBACK_ICE;
  }
}

/* ---------------------------------------------------------------- handlers */

async function handleAuth(request: Request, env: Env, origin: string | null): Promise<Response> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const room = env.ROOM.get(env.ROOM.idFromName('main'));

  const wait = await room.checkBlocked(ip);
  if (wait > 0) {
    return json({error: 'too_many_attempts', retryAfter: wait}, 429, origin, {
      'Retry-After': String(wait),
    });
  }

  const len = Number(request.headers.get('Content-Length') ?? '0');
  if (len > 1024) return json({error: 'too_large'}, 413, origin);

  let body: {key?: unknown; role?: unknown};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({error: 'bad_request'}, 400, origin);
  }
  if (body.role !== 'host' && body.role !== 'viewer') {
    return json({error: 'bad_request'}, 400, origin);
  }

  const result = await verifyKey(env, body.key);
  if (result === 'misconfigured') return json({error: 'server_misconfigured'}, 500, origin);
  if (result === 'bad') {
    await room.recordFailure(ip);
    await new Promise(r => setTimeout(r, 400)); // slow down guessing
    return json({error: 'invalid_key'}, 401, origin);
  }

  await room.clearFailures(ip);
  const {token, expiresAt} = await mintToken(env, body.role);
  const iceServers = await getIceServers(env);
  return json({token, expiresAt, iceServers}, 200, origin);
}

async function handleWs(request: Request, env: Env, origin: string | null): Promise<Response> {
  if (request.headers.get('Upgrade') !== 'websocket') {
    return json({error: 'expected_websocket'}, 426, origin);
  }
  // The session token travels in the WebSocket subprotocol header, not in the URL.
  const offered = (request.headers.get('Sec-WebSocket-Protocol') ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (!offered.includes(PROTOCOL)) return json({error: 'bad_protocol'}, 400, origin);
  const token = offered.find(p => p !== PROTOCOL) ?? '';
  const tokenRole = await verifyToken(env, token);
  const wantRole = new URL(request.url).searchParams.get('role');
  if (!tokenRole || tokenRole !== wantRole) return json({error: 'unauthorized'}, 401, origin);

  return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const o = checkOrigin(env, request);
    if (!o.ok) return json({error: 'origin_not_allowed'}, 403, null);

    if (request.method === 'OPTIONS') {
      return new Response(null, {status: 204, headers: corsHeaders(o.origin)});
    }
    if (url.pathname === '/api/health') return json({ok: true}, 200, o.origin);
    if (url.pathname === '/api/auth' && request.method === 'POST') {
      return handleAuth(request, env, o.origin);
    }
    if (url.pathname === '/api/ws' && request.method === 'GET') {
      return handleWs(request, env, o.origin);
    }
    return json({error: 'not_found'}, 404, o.origin);
  },
} satisfies ExportedHandler<Env>;

/* ------------------------------------------------- Durable Object: the room */

interface Attachment {
  id: string;
  role: Role;
  replaced?: boolean;
  state?: {micMuted: boolean};
}

interface FailRecord {
  count: number;
  first: number;
  blockedUntil: number;
}

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /* ---- brute-force throttling (called via RPC from the Worker) ---- */

  async checkBlocked(ip: string): Promise<number> {
    const rec = await this.ctx.storage.get<FailRecord>(`f:${ip}`);
    const now = Date.now();
    return rec && rec.blockedUntil > now ? Math.ceil((rec.blockedUntil - now) / 1000) : 0;
  }

  async recordFailure(ip: string): Promise<void> {
    const now = Date.now();
    let rec = await this.ctx.storage.get<FailRecord>(`f:${ip}`);
    if (!rec || now - rec.first > FAIL_WINDOW_MS) rec = {count: 0, first: now, blockedUntil: 0};
    rec.count += 1;
    if (rec.count >= MAX_FAILS) {
      rec = {count: 0, first: now, blockedUntil: now + BLOCK_MS};
    }
    await this.ctx.storage.put(`f:${ip}`, rec);
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(now + 60 * 60 * 1000);
    }
  }

  async clearFailures(ip: string): Promise<void> {
    await this.ctx.storage.delete(`f:${ip}`);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const all = await this.ctx.storage.list<FailRecord>({prefix: 'f:'});
    let remaining = 0;
    for (const [k, rec] of all) {
      if (rec.blockedUntil < now && now - rec.first > FAIL_WINDOW_MS) {
        await this.ctx.storage.delete(k);
      } else {
        remaining++;
      }
    }
    if (remaining > 0) await this.ctx.storage.setAlarm(now + 60 * 60 * 1000);
  }

  /* ---- WebSocket signaling relay ---- */

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', {status: 426});
    }
    const role: Role = new URL(request.url).searchParams.get('role') === 'host' ? 'host' : 'viewer';
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const headers = {'Sec-WebSocket-Protocol': PROTOCOL};

    if (role === 'viewer' && this.ctx.getWebSockets('viewer').length >= MAX_VIEWERS) {
      this.ctx.acceptWebSocket(server, ['rejected']);
      server.send(JSON.stringify({type: 'error', code: 'room_full'}));
      server.close(4002, 'room full');
      return new Response(null, {status: 101, webSocket: client, headers});
    }

    if (role === 'host') {
      // Only one wearer at a time: a new host replaces the old one.
      for (const old of this.ctx.getWebSockets('host')) {
        const att = old.deserializeAttachment() as Attachment | null;
        if (att) old.serializeAttachment({...att, replaced: true});
        try {
          old.send(JSON.stringify({type: 'error', code: 'replaced'}));
          old.close(4001, 'replaced');
        } catch {
          /* already gone */
        }
      }
    }

    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    this.ctx.acceptWebSocket(server, [role, `id:${id}`]);
    server.serializeAttachment({id, role} satisfies Attachment);

    if (role === 'host') {
      const viewers = this.ctx
        .getWebSockets('viewer')
        .map(w => (w.deserializeAttachment() as Attachment | null)?.id)
        .filter((v): v is string => !!v);
      server.send(JSON.stringify({type: 'hello', id, role, viewers}));
      for (const v of this.ctx.getWebSockets('viewer')) {
        v.send(JSON.stringify({type: 'host-online'}));
      }
    } else {
      const host = this.ctx.getWebSockets('host')[0];
      const hostAtt = host?.deserializeAttachment() as Attachment | null | undefined;
      server.send(
        JSON.stringify({
          type: 'hello',
          id,
          role,
          hostOnline: !!host,
          hostState: hostAtt?.state ?? null,
        }),
      );
      host?.send(JSON.stringify({type: 'peer-joined', id}));
    }

    return new Response(null, {status: 101, webSocket: client, headers});
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_BYTES) return;
    const me = ws.deserializeAttachment() as Attachment | null;
    if (!me) return;
    let msg: {type?: string; to?: string; data?: unknown};
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }

    if (msg.type === 'signal' && msg.data !== undefined) {
      let target: WebSocket | undefined;
      if (me.role === 'host') {
        if (typeof msg.to === 'string' && ID_RE.test(msg.to)) {
          target = this.ctx.getWebSockets(`id:${msg.to}`)[0];
        }
      } else {
        target = this.ctx.getWebSockets('host')[0];
      }
      target?.send(JSON.stringify({type: 'signal', from: me.id, data: msg.data}));
    } else if (msg.type === 'state' && me.role === 'host') {
      const d = msg.data as {micMuted?: unknown} | undefined;
      const state = {micMuted: d?.micMuted === true};
      ws.serializeAttachment({...me, state} satisfies Attachment);
      for (const v of this.ctx.getWebSockets('viewer')) {
        v.send(JSON.stringify({type: 'host-state', state}));
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.departed(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.departed(ws);
  }

  private departed(ws: WebSocket): void {
    const me = ws.deserializeAttachment() as Attachment | null;
    try {
      ws.close(1000, 'bye');
    } catch {
      /* already closed */
    }
    if (!me) return;
    if (me.role === 'viewer') {
      this.ctx.getWebSockets('host')[0]?.send(JSON.stringify({type: 'peer-left', id: me.id}));
    } else if (!me.replaced) {
      for (const v of this.ctx.getWebSockets('viewer')) {
        v.send(JSON.stringify({type: 'host-offline'}));
      }
    }
  }
}
