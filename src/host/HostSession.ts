/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {ApiError} from '../shared/api';
import {HOST_AUDIO, HOST_VIDEO, MAX_VIDEO_BITRATE} from '../shared/config';
import {SignalingClient, type LinkState, type ServerMessage} from '../shared/signaling';

export type Phase = 'idle' | 'starting' | 'live' | 'error';

export interface HostState {
  phase: Phase;
  link: LinkState;
  viewers: number;
  micMuted: boolean;
  /** False when the mic could not be opened (video still streams). */
  micAvailable: boolean;
  error: string | null;
}

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  audioEl: HTMLAudioElement;
  pending: RTCIceCandidateInit[];
  connected: boolean;
}

const INITIAL: HostState = {
  phase: 'idle',
  link: 'closed',
  viewers: 0,
  micMuted: false,
  micAvailable: true,
  error: null,
};

/** Owns the camera/mic stream and one WebRTC connection per remote viewer. */
export class HostSession {
  private state: HostState = INITIAL;
  private listeners = new Set<() => void>();
  private stream: MediaStream | null = null;
  private signaling: SignalingClient | null = null;
  private peers = new Map<string, Peer>();
  private iceServers: RTCIceServer[] = [];
  private wakeLock: WakeLockSentinel | null = null;

  getState = (): HostState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<HostState>): void {
    this.state = {...this.state, ...patch};
    this.listeners.forEach(l => l());
  }

  async start(key: string): Promise<void> {
    if (this.state.phase === 'starting' || this.state.phase === 'live') return;
    this.set({...INITIAL, phase: 'starting', link: 'connecting'});
    try {
      this.signaling = new SignalingClient({
        role: 'host',
        key,
        onAuth: auth => {
          this.iceServers = auth.iceServers;
        },
        onLink: (link, detail) => this.onLink(link, detail),
        onMessage: msg => void this.onMessage(msg),
      });
      // Authenticate first so a wrong key fails before any camera prompt.
      await this.signaling.start();
      await this.openMedia();
      this.set({phase: 'live'});
      void this.acquireWakeLock();
      this.sendState();
    } catch (e) {
      this.teardown();
      this.set({...INITIAL, phase: 'error', error: this.describe(e)});
    }
  }

  stop(): void {
    this.teardown();
    this.set({...INITIAL});
  }

  /** Start sharing when idle, otherwise stop. */
  toggleSharing(key: string | null): void {
    if (this.state.phase === 'starting' || this.state.phase === 'live') this.stop();
    else if (key === null) {
      this.set({
        ...INITIAL,
        phase: 'error',
        error: 'Open this app from the full link that ends with your 24-character key.',
      });
    } else void this.start(key);
  }

  toggleMic(): void {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    this.set({micMuted: !track.enabled});
    this.sendState();
  }

  /* ------------------------------------------------------------ internals */

  private describe(e: unknown): string {
    if (e instanceof ApiError) return e.message;
    if (e instanceof DOMException) {
      if (e.name === 'NotAllowedError') return 'Camera access was blocked.';
      if (e.name === 'NotFoundError') return 'No camera was found.';
      if (e.name === 'NotReadableError') return 'The camera is in use by something else.';
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      return 'This browser does not offer camera access to web apps.';
    }
    return 'Could not start sharing.';
  }

  private async openMedia(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no getUserMedia');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: HOST_VIDEO,
        audio: HOST_AUDIO,
      });
    } catch (e) {
      // Retry video-only so a missing or blocked mic does not stop the stream.
      if (e instanceof DOMException && e.name !== 'NotAllowedError' && e.name !== 'NotFoundError') {
        throw e;
      }
      this.stream = await navigator.mediaDevices.getUserMedia({video: HOST_VIDEO, audio: false});
      this.set({micAvailable: false});
    }
    // If the camera stops (unplugged, revoked, OS takeover), end the session cleanly.
    this.stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      this.teardown();
      this.set({...INITIAL, phase: 'error', error: 'The camera stopped.'});
    });
  }

  private onLink(link: LinkState, detail?: string): void {
    if (this.state.phase === 'idle') return;
    this.set({link});
    if (link === 'closed' && detail && this.state.phase !== 'error') {
      this.teardown();
      this.set({...INITIAL, phase: 'error', error: detail});
    }
    if (link === 'reconnecting') this.closeAllPeers();
  }

  private async onMessage(msg: ServerMessage): Promise<void> {
    switch (msg.type) {
      case 'hello': {
        this.closeAllPeers();
        const viewers = (msg.viewers as string[] | undefined) ?? [];
        for (const id of viewers) await this.createPeer(id);
        this.sendState();
        break;
      }
      case 'peer-joined':
        await this.createPeer(String(msg.id));
        break;
      case 'peer-left':
        this.closePeer(String(msg.id));
        break;
      case 'signal':
        await this.onSignal(String(msg.from), msg.data as SignalData);
        break;
      case 'error':
        if (msg.code === 'replaced') {
          this.teardown();
          this.set({
            ...INITIAL,
            phase: 'error',
            error: 'Sharing was started on another device.',
          });
        }
        break;
    }
  }

  private sendState(): void {
    this.signaling?.send({type: 'state', data: {micMuted: this.state.micMuted}});
  }

  private async createPeer(id: string): Promise<void> {
    if (!this.stream || this.peers.has(id)) return;
    const pc = new RTCPeerConnection({iceServers: this.iceServers});
    const audioEl = new Audio();
    audioEl.autoplay = true;
    const peer: Peer = {id, pc, audioEl, pending: [], connected: false};
    this.peers.set(id, peer);

    const [video] = this.stream.getVideoTracks();
    const [audio] = this.stream.getAudioTracks();
    const vTx = pc.addTransceiver(video, {direction: 'sendonly', streams: [this.stream]});
    if (audio) pc.addTrack(audio, this.stream); // sendrecv: the viewer can talk back
    else pc.addTransceiver('audio', {direction: 'recvonly'});

    pc.ontrack = ev => {
      if (ev.track.kind !== 'audio') return;
      audioEl.srcObject = new MediaStream([ev.track]);
      void audioEl.play().catch(() => {});
    };
    pc.onicecandidate = ev => {
      if (ev.candidate) {
        this.signaling?.send({type: 'signal', to: id, data: {candidate: ev.candidate.toJSON()}});
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        peer.connected = true;
        this.refreshViewerCount();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(id);
      } else {
        this.refreshViewerCount();
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.signaling?.send({
        type: 'signal',
        to: id,
        data: {sdp: pc.localDescription?.toJSON()},
      });
      const params = vTx.sender.getParameters();
      params.encodings = params.encodings?.length ? params.encodings : [{}];
      params.encodings[0].maxBitrate = MAX_VIDEO_BITRATE;
      await vTx.sender.setParameters(params).catch(() => {});
    } catch {
      this.closePeer(id);
    }
  }

  private async onSignal(from: string, data: SignalData): Promise<void> {
    const peer = this.peers.get(from);
    if (!peer) return;
    try {
      if (data.sdp) {
        await peer.pc.setRemoteDescription(data.sdp);
        for (const c of peer.pending.splice(0)) await peer.pc.addIceCandidate(c);
      } else if (data.candidate) {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
        else peer.pending.push(data.candidate);
      }
    } catch {
      /* a bad candidate should not end the call */
    }
  }

  private closePeer(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    peer.audioEl.srcObject = null;
    this.refreshViewerCount();
  }

  private closeAllPeers(): void {
    for (const id of [...this.peers.keys()]) this.closePeer(id);
  }

  private refreshViewerCount(): void {
    const n = [...this.peers.values()].filter(p => p.pc.connectionState === 'connected').length;
    if (n !== this.state.viewers) this.set({viewers: n});
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      this.wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {
      /* optional */
    }
  }

  private teardown(): void {
    this.closeAllPeers();
    this.signaling?.stop();
    this.signaling = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }
}

interface SignalData {
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export const hostSession = new HostSession();
