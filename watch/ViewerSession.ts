/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {ApiError} from '../src/shared/api';
import {SignalingClient, type LinkState, type ServerMessage} from '../src/shared/signaling';

export type ViewerPhase =
  | 'idle'
  | 'joining'
  | 'waiting' // connected to the relay, wearer not streaming (yet)
  | 'negotiating'
  | 'live'
  | 'unstable'
  | 'error';

export interface ViewerState {
  phase: ViewerPhase;
  error: string | null;
  micAvailable: boolean;
  micMuted: boolean;
  hostMuted: boolean;
}

interface SignalData {
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export class ViewerSession {
  state: ViewerState = {
    phase: 'idle',
    error: null,
    micAvailable: false,
    micMuted: false,
    hostMuted: false,
  };

  private signaling: SignalingClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private mic: MediaStream | null = null;
  private iceServers: RTCIceServer[] = [];
  private pending: RTCIceCandidateInit[] = [];
  private unstableTimer: number | undefined;
  private hostOnline = false;
  private key = '';

  constructor(
    private onChange: (s: ViewerState) => void,
    private onStream: (stream: MediaStream | null) => void,
  ) {}

  private set(patch: Partial<ViewerState>): void {
    this.state = {...this.state, ...patch};
    this.onChange(this.state);
  }

  /** Must be called from a click so the browser allows the mic prompt and audio playback. */
  async join(key: string): Promise<void> {
    if (this.state.phase !== 'idle' && this.state.phase !== 'error') return;
    this.key = key;
    this.set({phase: 'joining', error: null});

    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true},
      });
      this.set({micAvailable: true, micMuted: false});
    } catch {
      this.mic = null; // listen-only
      this.set({micAvailable: false});
    }

    try {
      await this.connect();
    } catch (e) {
      this.cleanup();
      this.set({phase: 'error', error: e instanceof ApiError ? e.message : 'Could not connect.'});
    }
  }

  leave(): void {
    this.cleanup();
    this.set({phase: 'idle', error: null, hostMuted: false});
  }

  toggleMic(): void {
    const track = this.mic?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    this.set({micMuted: !track.enabled});
  }

  /* ------------------------------------------------------------ internals */

  private async connect(): Promise<void> {
    this.signaling = new SignalingClient({
      role: 'viewer',
      key: this.key,
      onAuth: a => {
        this.iceServers = a.iceServers;
      },
      onLink: (l, detail) => this.onLink(l, detail),
      onMessage: m => void this.onMessage(m),
    });
    await this.signaling.start();
  }

  private onLink(link: LinkState, detail?: string): void {
    if (this.state.phase === 'idle') return;
    if (link === 'reconnecting') {
      this.closePc();
      this.set({phase: 'joining'});
    }
    if (link === 'closed' && detail && this.state.phase !== 'error') {
      this.cleanup();
      this.set({phase: 'error', error: detail});
    }
  }

  private async onMessage(msg: ServerMessage): Promise<void> {
    switch (msg.type) {
      case 'hello':
        this.hostOnline = msg.hostOnline === true;
        this.set({
          phase: 'waiting',
          hostMuted: (msg.hostState as {micMuted?: boolean} | null)?.micMuted === true,
        });
        break;
      case 'host-online':
        this.hostOnline = true;
        this.set({phase: 'negotiating'});
        break;
      case 'host-offline':
        this.hostOnline = false;
        this.closePc();
        this.set({phase: 'waiting'});
        break;
      case 'host-state':
        this.set({hostMuted: (msg.state as {micMuted?: boolean}).micMuted === true});
        break;
      case 'signal':
        await this.onSignal(msg.data as SignalData);
        break;
      case 'error':
        if (msg.code === 'room_full') {
          this.cleanup();
          this.set({phase: 'error', error: 'Too many people are already watching.'});
        }
        break;
    }
  }

  private async onSignal(data: SignalData): Promise<void> {
    try {
      if (data.sdp?.type === 'offer') {
        await this.answer(data.sdp);
      } else if (data.candidate) {
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(data.candidate);
        else this.pending.push(data.candidate);
      }
    } catch {
      /* ignore a single bad message */
    }
  }

  private async answer(offer: RTCSessionDescriptionInit): Promise<void> {
    this.closePc();
    this.set({phase: 'negotiating'});
    const pc = new RTCPeerConnection({iceServers: this.iceServers});
    this.pc = pc;
    const remote = new MediaStream();

    pc.ontrack = ev => {
      remote.addTrack(ev.track);
      this.onStream(remote);
    };
    pc.onicecandidate = ev => {
      if (ev.candidate) {
        this.signaling?.send({type: 'signal', to: 'host', data: {candidate: ev.candidate.toJSON()}});
      }
    };
    pc.onconnectionstatechange = () => {
      window.clearTimeout(this.unstableTimer);
      switch (pc.connectionState) {
        case 'connected':
          this.set({phase: 'live'});
          break;
        case 'disconnected':
          this.set({phase: 'unstable'});
          // Give ICE a few seconds to recover before rejoining from scratch.
          this.unstableTimer = window.setTimeout(() => void this.rejoin(), 8000);
          break;
        case 'failed':
          void this.rejoin();
          break;
      }
    };

    await pc.setRemoteDescription(offer);
    for (const c of this.pending.splice(0)) await pc.addIceCandidate(c);

    const audioTx = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
    const micTrack = this.mic?.getAudioTracks()[0];
    if (audioTx) {
      if (micTrack) {
        await audioTx.sender.replaceTrack(micTrack);
        audioTx.direction = 'sendrecv';
      } else {
        audioTx.direction = 'recvonly';
      }
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.signaling?.send({type: 'signal', to: 'host', data: {sdp: pc.localDescription?.toJSON()}});
  }

  /** Start over with a new relay session so the wearer sends a fresh offer. */
  private async rejoin(): Promise<void> {
    if (this.state.phase === 'idle' || this.state.phase === 'error') return;
    this.closePc();
    this.signaling?.stop();
    this.set({phase: 'joining'});
    try {
      await this.connect();
    } catch (e) {
      this.cleanup();
      this.set({phase: 'error', error: e instanceof ApiError ? e.message : 'Lost the connection.'});
    }
  }

  private closePc(): void {
    window.clearTimeout(this.unstableTimer);
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.pending = [];
    this.onStream(null);
  }

  private cleanup(): void {
    this.closePc();
    this.signaling?.stop();
    this.signaling = null;
    this.mic?.getTracks().forEach(t => t.stop());
    this.mic = null;
    this.hostOnline = false;
  }
}
