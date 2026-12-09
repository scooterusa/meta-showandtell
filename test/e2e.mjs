// End-to-end test: real Worker + built app + two Chromium pages with fake camera/mic.
// Usage: KEY=<key> APP=http://127.0.0.1:4173/meta-showandtell/ CHROME=<path> node test/e2e.mjs
import {chromium} from 'playwright';

const KEY = process.env.KEY;
const APP = process.env.APP ?? 'http://127.0.0.1:4173/meta-showandtell/';
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

const trackPcs = () => {
  const Orig = window.RTCPeerConnection;
  window.__pcs = [];
  window.RTCPeerConnection = function (...a) {
    const pc = new Orig(...a);
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = Orig.prototype;
};
const mediaStats = () =>
  Promise.all(window.__pcs.map(pc => pc.getStats())).then(all => {
    const out = {audioIn: 0, videoFrames: 0, audioOut: 0, videoOut: 0};
    for (const rep of all) rep.forEach(s => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') out.audioIn += s.packetsReceived ?? 0;
      if (s.type === 'inbound-rtp' && s.kind === 'video') out.videoFrames += s.framesDecoded ?? 0;
      if (s.type === 'outbound-rtp' && s.kind === 'audio') out.audioOut += s.packetsSent ?? 0;
      if (s.type === 'outbound-rtp' && s.kind === 'video') out.videoOut += s.packetsSent ?? 0;
    });
    return out;
  });

const hostCtx = await browser.newContext();
const viewerCtx = await browser.newContext();
await hostCtx.addInitScript(trackPcs);
await viewerCtx.addInitScript(trackPcs);
const host = await hostCtx.newPage();
const viewer = await viewerCtx.newPage();
const errors = [];
for (const [n, p] of [['host', host], ['viewer', viewer]]) {
  p.on('pageerror', e => errors.push(`${n}: ${e.message}`));
}

try {
  // --- wearer page without a key is locked
  await host.goto(APP);
  await host.getByText('Access key needed').waitFor({timeout: 10000});
  check('host page locked without key', await host.getByRole('button', {name: 'Start sharing'}).isDisabled());

  // --- wearer with wrong-case key is rejected by the Worker
  const wrong = KEY.toLowerCase() === KEY ? KEY.toUpperCase() : KEY.toLowerCase();
  await host.goto(`${APP}?key=${wrong}`);
  await host.getByRole('button', {name: 'Start sharing'}).click();
  await host.getByText("Couldn't start sharing").waitFor({timeout: 10000});
  check('wrong key refused on glasses page', await host.getByText('not accepted').isVisible());

  // --- real start
  await host.goto(`${APP}?key=${KEY}`);
  await host.getByText('Ready to share').waitFor({timeout: 10000});
  await host.getByRole('button', {name: 'Start sharing'}).click();
  await host.getByText('Live, nobody watching yet').waitFor({timeout: 15000});
  check('host goes live', true);

  // --- viewer with wrong key
  await viewer.goto(`${APP}watch/`);
  await viewer.locator('#key-input').fill(wrong);
  await viewer.locator('#join-btn').click();
  await viewer.locator('#join-error').waitFor({state: 'visible', timeout: 10000});
  check('viewer wrong key refused', /not accepted/.test(await viewer.locator('#join-error').innerText()));

  // --- viewer with key in URL
  await viewer.goto(`${APP}watch/?key=${KEY}`);
  check('viewer key field hidden when key is in link', await viewer.locator('#key-row').isHidden());
  await viewer.locator('#join-btn').click();
  await viewer.waitForFunction(() => document.getElementById('stage').classList.contains('is-live'), null, {timeout: 20000});
  check('viewer reaches live state', true);
  await host.getByText('Live with 1 viewer').waitFor({timeout: 10000});
  check('host sees 1 viewer', true);

  await viewer.waitForFunction(() => {
    const v = document.getElementById('video');
    return v.videoWidth > 0 && v.readyState >= 2;
  }, null, {timeout: 15000});
  const dims = await viewer.evaluate(() => {
    const v = document.getElementById('video');
    return `${v.videoWidth}x${v.videoHeight}`;
  });
  check('viewer receives video frames', true, dims);

  await new Promise(r => setTimeout(r, 2500));
  const vs = await viewer.evaluate(mediaStats);
  const hs = await host.evaluate(mediaStats);
  check('viewer decoding video', vs.videoFrames > 5, `frames=${vs.videoFrames}`);
  check('viewer hears wearer (audio in)', vs.audioIn > 20, `packets=${vs.audioIn}`);
  check('wearer hears viewer (audio in)', hs.audioIn > 20, `packets=${hs.audioIn}`);
  check('viewer mic is sending', vs.audioOut > 20, `packets=${vs.audioOut}`);

  // --- mute indicator
  await host.getByRole('button', {name: 'Mute'}).click();
  await viewer.locator('#badge-host-muted').waitFor({state: 'visible', timeout: 5000});
  check('viewer sees wearer muted', true);
  await host.getByRole('button', {name: 'Unmute'}).click();
  await viewer.locator('#badge-host-muted').waitFor({state: 'hidden', timeout: 5000});
  check('viewer sees wearer unmuted', true);

  // --- viewer mic toggle
  await viewer.locator('#mic-btn').click();
  check('viewer mic button toggles', (await viewer.locator('#mic-btn').innerText()) === 'Mic off');

  // --- viewer leaves
  await viewer.locator('#leave-btn').click();
  await host.getByText('Live, nobody watching yet').waitFor({timeout: 10000});
  check('host returns to waiting after viewer leaves', true);

  // --- late viewer rejoins
  await viewer.locator('#join-btn').click();
  await host.getByText('Live with 1 viewer').waitFor({timeout: 20000});
  check('viewer can rejoin', true);

  // --- stop
  await host.getByRole('button', {name: 'Stop sharing'}).click();
  await host.getByText('Ready to share').waitFor({timeout: 10000});
  await viewer.locator('#status').getByText(/Waiting for the wearer/).waitFor({timeout: 10000});
  check('stopping returns host to idle and viewer to waiting', true);
} catch (e) {
  check('scenario completed', false, e.message.split('\n')[0]);
  await host.screenshot({path: '/tmp/e2e-host.png'}).catch(() => {});
  await viewer.screenshot({path: '/tmp/e2e-viewer.png'}).catch(() => {});
}
check('no uncaught page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
