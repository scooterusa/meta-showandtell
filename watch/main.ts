/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {isValidKey, readKeyFromUrl} from '../src/shared/key';
import {ViewerSession, type ViewerState} from './ViewerSession';
import './watch.css';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const joinEl = $<HTMLElement>('join');
const stageEl = $<HTMLElement>('stage');
const hintEl = $<HTMLElement>('join-hint');
const keyRow = $<HTMLElement>('key-row');
const keyInput = $<HTMLInputElement>('key-input');
const joinBtn = $<HTMLButtonElement>('join-btn');
const joinError = $<HTMLElement>('join-error');
const video = $<HTMLVideoElement>('video');
const statusEl = $<HTMLElement>('status');
const playBtn = $<HTMLButtonElement>('play-btn');
const hostMutedBadge = $<HTMLElement>('badge-host-muted');
const micBtn = $<HTMLButtonElement>('mic-btn');
const spkBtn = $<HTMLButtonElement>('spk-btn');
const fsBtn = $<HTMLButtonElement>('fs-btn');
const leaveBtn = $<HTMLButtonElement>('leave-btn');

const urlKey = readKeyFromUrl();

const STATUS_TEXT: Record<string, string> = {
  joining: 'Connecting…',
  waiting: 'Waiting for the wearer to start sharing…',
  negotiating: 'Setting up the video…',
  unstable: 'Connection is unstable. Trying to recover…',
};

function showJoin(error: string | null): void {
  joinEl.hidden = false;
  stageEl.hidden = true;
  joinBtn.disabled = false;
  if (urlKey) {
    hintEl.textContent = 'You have been invited to watch a live view and talk with the wearer.';
    keyRow.hidden = true;
  } else {
    hintEl.textContent = 'Enter the access key you were given, or open the full link you received.';
    keyRow.hidden = false;
  }
  joinError.hidden = !error;
  joinError.textContent = error ?? '';
}

function render(s: ViewerState): void {
  if (s.phase === 'idle') return showJoin(null);
  if (s.phase === 'error') return showJoin(s.error);
  joinEl.hidden = true;
  stageEl.hidden = false;

  const live = s.phase === 'live';
  statusEl.textContent = live ? '' : (STATUS_TEXT[s.phase] ?? '');
  stageEl.classList.toggle('is-live', live);

  micBtn.disabled = !s.micAvailable;
  micBtn.textContent = !s.micAvailable ? 'No mic' : s.micMuted ? 'Mic off' : 'Mic on';
  micBtn.setAttribute('aria-pressed', String(s.micAvailable && s.micMuted));
  hostMutedBadge.hidden = !(live && s.hostMuted);
}

const session = new ViewerSession(render, stream => {
  video.srcObject = stream;
  playBtn.hidden = true;
  if (stream) {
    void video.play().catch(() => {
      playBtn.hidden = false; // autoplay with sound was blocked
    });
  }
});

joinBtn.addEventListener('click', () => {
  const key = urlKey ?? keyInput.value.trim();
  if (!isValidKey(key)) {
    joinError.hidden = false;
    joinError.textContent = 'The key is 24 letters and numbers. Check for typos; capitals matter.';
    return;
  }
  joinError.hidden = true;
  joinBtn.disabled = true;
  void session.join(key);
});
keyInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') joinBtn.click();
});

playBtn.addEventListener('click', () => {
  void video.play().then(() => (playBtn.hidden = true));
});
micBtn.addEventListener('click', () => {
  session.toggleMic();
});
spkBtn.addEventListener('click', () => {
  video.muted = !video.muted;
  spkBtn.textContent = video.muted ? 'Sound off' : 'Sound on';
  spkBtn.setAttribute('aria-pressed', String(video.muted));
});
fsBtn.addEventListener('click', () => {
  const doc = document as Document & {webkitFullscreenElement?: Element};
  if (document.fullscreenElement || doc.webkitFullscreenElement) {
    void document.exitFullscreen?.();
  } else if (stageEl.requestFullscreen) {
    void stageEl.requestFullscreen();
  } else {
    // iOS Safari only fullscreens the video element itself.
    (video as HTMLVideoElement & {webkitEnterFullscreen?: () => void}).webkitEnterFullscreen?.();
  }
});
leaveBtn.addEventListener('click', () => session.leave());
window.addEventListener('pagehide', () => session.leave());

showJoin(null);
