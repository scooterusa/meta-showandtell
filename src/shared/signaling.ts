/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {ApiError, authenticate, wsUrl, type AuthResult, type Role} from './api';

export type LinkState = 'connecting' | 'online' | 'reconnecting' | 'closed';

export interface ServerMessage {
  type: string;
  [k: string]: unknown;
}

export interface SignalingOptions {
  role: Role;
  key: string;
  onMessage: (msg: ServerMessage) => void;
  onLink: (state: LinkState, detail?: string) => void;
  /** Called after every fresh authentication (ICE servers can change). */
  onAuth?: (auth: AuthResult) => void;
}

/**
 * Reconnecting WebSocket to the Worker's signaling room. Authenticates with the
 * key, then talks only with the short-lived token.
 */
export class SignalingClient {
  private ws: WebSocket | null = null;
  private auth: AuthResult | null = null;
  private stopped = true;
  private attempt = 0;
  private pingTimer: number | undefined;
  private retryTimer: number | undefined;

  constructor(private opts: SignalingOptions) {}

  get iceServers(): RTCIceServer[] {
    return this.auth?.iceServers ?? [];
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.opts.onLink('connecting');
    // First authentication is awaited so callers can show a wrong-key error directly.
    this.auth = await authenticate(this.opts.key, this.opts.role);
    this.opts.onAuth?.(this.auth);
    this.open();
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      try {
        ws.close(1000, 'stop');
      } catch {
        /* ignore */
      }
    }
    this.opts.onLink('closed');
  }

  send(obj: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private open(): void {
    if (this.stopped || !this.auth) return;
    const ws = new WebSocket(wsUrl(this.opts.role), ['showandtell.v1', this.auth.token]);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.opts.onLink('online');
      window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, 25_000);
    };
    ws.onmessage = ev => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.type === 'error' && (msg.code === 'replaced' || msg.code === 'room_full')) {
          // Fatal: do not reconnect.
          this.stopped = true;
        }
        this.opts.onMessage(msg);
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      window.clearInterval(this.pingTimer);
      if (this.stopped) {
        this.opts.onLink('closed');
        return;
      }
      this.opts.onLink('reconnecting');
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleReconnect(): void {
    const delay = Math.min(10_000, 800 * 2 ** this.attempt) + Math.random() * 400;
    this.attempt++;
    this.retryTimer = window.setTimeout(async () => {
      if (this.stopped) return;
      try {
        // Refresh the token when it is close to expiring.
        if (!this.auth || this.auth.expiresAt - Date.now() / 1000 < 120) {
          this.auth = await authenticate(this.opts.key, this.opts.role);
          this.opts.onAuth?.(this.auth);
        }
        this.open();
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'invalid_key' || e.code === 'not_configured')) {
          this.stopped = true;
          this.opts.onLink('closed', e.message);
          return;
        }
        this.opts.onLink('reconnecting');
        this.scheduleReconnect();
      }
    }, delay);
  }
}
