export type VoiceSignalPayload =
  | { type: 'ready' }
  | { type: 'offer'; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; candidate: RTCIceCandidateInit };

export interface VoiceSignalEnvelope {
  from: string;
  to?: string;
  signal: VoiceSignalPayload;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

/**
 * Peer-to-peer WebRTC live voice chat signaled over the active Supabase
 * Realtime broadcast channel. Works out of the box with zero extra servers.
 */
export class VoiceChat {
  private rawStream: MediaStream | null = null;
  private localStream: MediaStream | null = null;
  private micCtx: AudioContext | null = null;
  private micGainNode: GainNode | null = null;
  private micGainValue = 1.0;
  private remoteVolume = 1.0;
  private peers = new Map<string, { pc: RTCPeerConnection; audio: HTMLAudioElement }>();
  private enabled = false;
  private localId: string;
  private sendSignal: (toPeerId: string | undefined, signal: VoiceSignalPayload) => void;
  private getPeerIds: () => string[];
  private onStateChange: (enabled: boolean, label: string) => void;

  constructor(
    localId: string,
    sendSignal: (toPeerId: string | undefined, signal: VoiceSignalPayload) => void,
    getPeerIds: () => string[],
    onStateChange: (enabled: boolean, label: string) => void,
  ) {
    this.localId = localId;
    this.sendSignal = sendSignal;
    this.getPeerIds = getPeerIds;
    this.onStateChange = onStateChange;
  }

  public get isEnabled(): boolean {
    return this.enabled;
  }

  public setMicGain(gain: number): void {
    this.micGainValue = Math.max(0, Math.min(2, gain));
    if (this.micGainNode && this.micCtx) {
      this.micGainNode.gain.setTargetAtTime(this.micGainValue, this.micCtx.currentTime, 0.02);
    }
  }

  public getMicGain(): number {
    return this.micGainValue;
  }

  public setRemoteVolume(vol: number): void {
    this.remoteVolume = Math.max(0, Math.min(1, vol));
    for (const entry of this.peers.values()) {
      entry.audio.volume = this.remoteVolume;
    }
  }

  public getRemoteVolume(): number {
    return this.remoteVolume;
  }

  public async toggle(): Promise<void> {
    if (this.enabled) {
      this.disable();
      return;
    }
    await this.enable();
  }

  public async enable(): Promise<void> {
    if (this.enabled) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.onStateChange(false, 'Mic Unsupported');
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext | null = null;
    if (AudioCtx) {
      try {
        ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
      } catch {
        ctx = null;
      }
    }

    try {
      this.rawStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      if (ctx) {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        if (ctx.state === 'running') {
          const src = ctx.createMediaStreamSource(this.rawStream);
          const gain = ctx.createGain();
          gain.gain.value = this.micGainValue;
          const dest = ctx.createMediaStreamDestination();
          src.connect(gain);
          gain.connect(dest);
          this.micCtx = ctx;
          this.micGainNode = gain;
          this.localStream = dest.stream;
        } else {
          void ctx.close().catch(() => {});
          this.localStream = this.rawStream;
        }
      } else {
        this.localStream = this.rawStream;
      }

      this.enabled = true;
      this.onStateChange(true, 'Voice LIVE (V)');

      // Announce readiness & initiate offers to all current peers so even
      // listen-only peers (mic OFF) receive our voice stream immediately.
      this.sendSignal(undefined, { type: 'ready' });
      for (const peerId of this.getPeerIds()) {
        await this.attachLocalStreamAndOffer(peerId);
      }
    } catch {
      if (ctx) void ctx.close().catch(() => {});
      this.enabled = false;
      this.onStateChange(false, 'Mic Blocked');
    }
  }

  public disable(): void {
    this.enabled = false;
    if (this.rawStream) {
      for (const track of this.rawStream.getTracks()) {
        track.stop();
      }
      this.rawStream = null;
    }
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    if (this.micCtx) {
      void this.micCtx.close().catch(() => {});
      this.micCtx = null;
      this.micGainNode = null;
    }
    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId);
    }
    this.onStateChange(false, 'Mic OFF (V)');
  }

  public removePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    entry.pc.close();
    entry.audio.pause();
    entry.audio.srcObject = null;
    entry.audio.remove();
    this.peers.delete(peerId);
  }

  private getOrCreatePeer(peerId: string): RTCPeerConnection {
    const existing = this.peers.get(peerId);
    if (existing) return existing.pc;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.muted = false;
    audio.volume = this.remoteVolume;
    audio.setAttribute('playsinline', 'true');
    document.body.appendChild(audio);

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal(peerId, { type: 'ice', candidate: e.candidate.toJSON() });
      }
    };

    pc.ontrack = (e) => {
      if (e.streams[0]) {
        audio.srcObject = e.streams[0];
        void audio.play().catch(() => {
          // Autoplay allowed after user interaction
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.removePeer(peerId);
      }
    };

    this.peers.set(peerId, { pc, audio });
    return pc;
  }

  private async attachLocalStreamAndOffer(peerId: string): Promise<void> {
    const pc = this.getOrCreatePeer(peerId);
    if (this.localStream) {
      const senders = pc.getSenders();
      for (const track of this.localStream.getTracks()) {
        const existingSender = senders.find((s) => s.track?.kind === track.kind);
        if (existingSender) {
          await existingSender.replaceTrack(track);
        } else {
          pc.addTrack(track, this.localStream);
        }
      }
    }
    if (pc.signalingState === 'stable') {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal(peerId, { type: 'offer', sdp: offer });
    }
  }

  public async handleSignal(env: VoiceSignalEnvelope): Promise<void> {
    if (env.from === this.localId) return;
    if (env.to && env.to !== this.localId) return;

    const { from, signal } = env;
    if (signal.type === 'ready') {
      if (this.enabled && this.localId < from) {
        await this.attachLocalStreamAndOffer(from);
      }
      return;
    }

    if (signal.type === 'offer') {
      const pc = this.getOrCreatePeer(from);
      if (pc.signalingState !== 'stable') {
        if (this.localId > from) return; // Impolite peer ignores glare offer
        await pc.setLocalDescription({ type: 'rollback' });
      }
      if (this.enabled && this.localStream) {
        const senders = pc.getSenders();
        for (const track of this.localStream.getTracks()) {
          if (!senders.some((s) => s.track?.kind === track.kind)) {
            pc.addTrack(track, this.localStream);
          }
        }
      }
      await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sendSignal(from, { type: 'answer', sdp: answer });
      return;
    }

    if (signal.type === 'answer') {
      const entry = this.peers.get(from);
      if (!entry) return;
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      return;
    }

    if (signal.type === 'ice') {
      const entry = this.peers.get(from);
      if (!entry) return;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      } catch {
        // Ignore stale ICE candidates
      }
    }
  }

  public dispose(): void {
    this.disable();
  }
}
