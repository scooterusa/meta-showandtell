// Smoke test for the auth + signaling Worker. Run with `wrangler dev` active:
//   BASE=http://127.0.0.1:8787 KEY=<your key> node test/smoke.mjs
const BASE = process.env.BASE ?? 'http://127.0.0.1:8787';
const KEY = process.env.KEY;
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:5173';
const WS_BASE = BASE.replace(/^http/, 'ws');
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failures++;
};
const post = (body, origin = ORIGIN) =>
  fetch(`${BASE}/api/auth`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...(origin ? {Origin: origin} : {})},
    body: JSON.stringify(body),
  });

function open(role, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/api/ws?role=${role}`, ['showandtell.v1', token]);
    const inbox = [];
    const waiters = [];
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      const w = waiters.findIndex(x => x.pred(m));
      if (w >= 0) waiters.splice(w, 1)[0].res(m);
      else inbox.push(m);
    };
    ws.next = (pred, ms = 3000) =>
      new Promise((res, rej) => {
        const i = inbox.findIndex(pred);
        if (i >= 0) return res(inbox.splice(i, 1)[0]);
        const w = {pred, res: m => (clearTimeout(t), res(m))};
        const t = setTimeout(() => {
          const i2 = waiters.indexOf(w);
          if (i2 >= 0) waiters.splice(i2, 1);
          rej(new Error('timeout'));
        }, ms);
        waiters.push(w);
      });
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('ws error'));
  });
}

// 1. health + origin policy
check('health ok', (await fetch(`${BASE}/api/health`)).status === 200);
check('disallowed origin rejected', (await post({key: KEY, role: 'host'}, 'https://evil.example')).status === 403);

// 2. format + wrong key
check('short key rejected', (await post({key: 'abc', role: 'host'})).status === 401);
check('wrong case key rejected', (await post({key: KEY.toLowerCase() === KEY ? KEY.toUpperCase() : KEY.toLowerCase(), role: 'host'})).status === 401);
check('bad role rejected', (await post({key: KEY, role: 'admin'})).status === 400);

// 3. correct key
const okRes = await post({key: KEY, role: 'host'});
const host = await okRes.json();
check('correct key accepted', okRes.status === 200 && !!host.token);
check('ice servers returned', Array.isArray(host.iceServers) && host.iceServers.length > 0);
const viewerAuth = await (await post({key: KEY, role: 'viewer'})).json();

// 4. websocket without / with wrong token / wrong role
await new Promise(res => {
  const ws = new WebSocket(`${WS_BASE}/api/ws?role=host`, ['showandtell.v1', 'garbage.token']);
  ws.onopen = () => { check('bad token rejected', false); ws.close(); res(); };
  ws.onerror = () => { check('bad token rejected', true); res(); };
});
await new Promise(res => {
  const ws = new WebSocket(`${WS_BASE}/api/ws?role=host`, ['showandtell.v1', viewerAuth.token]);
  ws.onopen = () => { check('viewer token cannot act as host', false); ws.close(); res(); };
  ws.onerror = () => { check('viewer token cannot act as host', true); res(); };
});

// 5. signaling flow
const v1 = await open('viewer', viewerAuth.token);
const v1hello = await v1.next(m => m.type === 'hello');
check('viewer sees host offline', v1hello.hostOnline === false);
const h = await open('host', host.token);
const hh = await h.next(m => m.type === 'hello');
check('host sees waiting viewer', hh.viewers.includes(v1hello.id));
check('viewer told host online', !!(await v1.next(m => m.type === 'host-online')));
h.send(JSON.stringify({type: 'signal', to: v1hello.id, data: {sdp: {type: 'offer', sdp: 'x'}}}));
const rel = await v1.next(m => m.type === 'signal');
check('offer relayed host->viewer', rel.from === hh.id && rel.data.sdp.type === 'offer');
v1.send(JSON.stringify({type: 'signal', to: 'ignored', data: {sdp: {type: 'answer', sdp: 'y'}}}));
const rel2 = await h.next(m => m.type === 'signal');
check('answer relayed viewer->host', rel2.from === v1hello.id && rel2.data.sdp.type === 'answer');
h.send(JSON.stringify({type: 'state', data: {micMuted: true}}));
check('host state broadcast', (await v1.next(m => m.type === 'host-state')).state.micMuted === true);
const v2 = await open('viewer', viewerAuth.token);
const v2hello = await v2.next(m => m.type === 'hello');
check('late viewer receives host state', v2hello.hostState?.micMuted === true && v2hello.hostOnline === true);
check('host told of new peer', (await h.next(m => m.type === 'peer-joined')).id === v2hello.id);
v2.close();
check('host told peer left', (await h.next(m => m.type === 'peer-left')).id === v2hello.id);

// 6. host replacement does not signal offline
const h2tok = await (await post({key: KEY, role: 'host'})).json();
const h2 = await open('host', h2tok.token);
await h2.next(m => m.type === 'hello');
check('old host told it was replaced', (await h.next(m => m.type === 'error')).code === 'replaced');
let spurious = false;
try { await v1.next(m => m.type === 'host-offline', 700); spurious = true; } catch {}
check('viewers not told host offline on replace', !spurious);
h2.close();
check('viewers told host offline on real exit', !!(await v1.next(m => m.type === 'host-offline')));

// 7. throttle (do last): 5 wrong keys then blocked, even for right key
for (let i = 0; i < 5; i++) await post({key: 'A'.repeat(24), role: 'host'});
const blocked = await post({key: KEY, role: 'host'});
check('brute force throttled (429)', blocked.status === 429, `retryAfter=${(await blocked.json()).retryAfter}`);

v1.close();
console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
