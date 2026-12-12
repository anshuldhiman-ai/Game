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
  private peers = new Map<
    string,
    { pc: RTCPeerConnection; audio: HTMLAudioElement; pendingIce: RTCIceCandidateInit[] }
  >();
  private autoplayBlocked = false;
  private retryAutoplayBound = false;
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
    if (this.enabled && this.rawStream) {
      void this.rebuildProcessedStreamIfNeeded();
    }
  }

  private async rebuildProcessedStreamIfNeeded(): Promise<void> {
    if (!this.rawStream) return;
    if (Math.abs(this.micGainValue - 1.0) < 0.02) {
      this.localStream = this.rawStream;
    } else {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!this.micCtx) {
          this.micCtx = new AudioCtx();
        }
        if (this.micCtx.state === 'suspended') {
          await this.micCtx.resume().catch(() => {});
        }
        if (this.micCtx.state === 'running') {
          if (!this.micGainNode) {
            const src = this.micCtx.createMediaStreamSource(this.rawStream);
            const gain = this.micCtx.createGain();
            const dest = this.micCtx.createMediaStreamDestination();
            src.connect(gain);
            gain.connect(dest);
            this.micGainNode = gain;
            this.localStream = dest.stream;
          }
          this.micGainNode.gain.setTargetAtTime(this.micGainValue, this.micCtx.currentTime, 0.02);
        } else {
          this.localStream = this.rawStream;
        }
      }
    }

    const track = this.localStream?.getAudioTracks()[0];
    if (!track) return;
    for (const entry of this.peers.values()) {
      const sender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
      if (sender) {
        await sender.replaceTrack(track).catch(() => {});
      }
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

    // Request getUserMedia IMMEDIATELY inside the user gesture before any async
    // AudioContext resume so browsers never drop user-activation permission.
    let ctx: AudioContext | null = null;
    try {
      try {
        this.rawStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch (innerErr) {
        const name = (innerErr as { name?: string })?.name;
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          throw innerErr;
        }
        // Fallback to plain audio:true if constrained audio fails on this device
        this.rawStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Math.abs(this.micGainValue - 1.0) >= 0.02 && AudioCtx) {
        ctx = new AudioCtx();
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
      this.updateLiveLabel();

      // Announce readiness & initiate offers to all current peers so even
      // listen-only peers (mic OFF) receive our voice stream immediately.
      this.sendSignal(undefined, { type: 'ready' });
      for (const peerId of this.getPeerIds()) {
        await this.attachLocalStreamAndOffer(peerId);
      }
    } catch (err) {
      if (ctx) void ctx.close().catch(() => {});
      this.enabled = false;
      const name = (err as { name?: string })?.name;
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this.onStateChange(false, 'No Mic Found');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        this.onStateChange(false, 'Mic Busy');
      } else {
        this.onStateChange(false, 'Allow Mic in Browser');
      }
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
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      if (audio.srcObject !== stream) {
        audio.srcObject = stream;
      }
      audio.muted = false;
      audio.volume = this.remoteVolume;
      void audio.play().catch(() => {
        this.autoplayBlocked = true;
        this.ensureAutoplayRetry();
      });
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.removePeer(peerId);
      }
      if (this.enabled) this.updateLiveLabel();
    };

    this.peers.set(peerId, { pc, audio, pendingIce: [] });
    return pc;
  }

  private updateLiveLabel(): void {
    if (!this.enabled) return;
    let connected = 0;
    for (const entry of this.peers.values()) {
      if (entry.pc.connectionState === 'connected') connected++;
    }
    this.onStateChange(true, connected > 0 ? `Voice LIVE • ${connected}` : 'Voice LIVE (V)');
  }

  private ensureAutoplayRetry(): void {
    if (this.retryAutoplayBound) return;
    this.retryAutoplayBound = true;
    const retry = () => {
      if (!this.autoplayBlocked) return;
      this.autoplayBlocked = false;
      for (const entry of this.peers.values()) {
        void entry.audio.play().catch(() => {
          this.autoplayBlocked = true;
        });
      }
    };
    window.addEventListener('pointerdown', retry, { passive: true });
    window.addEventListener('keydown', retry, { passive: true });
  }

  public onPeerJoined(peerId: string): void {
    if (!this.enabled || peerId === this.localId) return;
    void this.attachLocalStreamAndOffer(peerId);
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
      await this.flushPendingIce(from);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sendSignal(from, { type: 'answer', sdp: answer });
      return;
    }

    if (signal.type === 'answer') {
      const entry = this.peers.get(from);
      if (!entry) return;
      await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      await this.flushPendingIce(from);
      return;
    }

    if (signal.type === 'ice') {
      const entry = this.peers.get(from);
      if (!entry) return;
      if (!entry.pc.remoteDescription) {
        entry.pendingIce.push(signal.candidate);
        return;
      }
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      } catch {
        // Ignore stale ICE candidates
      }
    }
  }

  private async flushPendingIce(peerId: string): Promise<void> {
    const entry = this.peers.get(peerId);
    if (!entry || !entry.pc.remoteDescription) return;
    while (entry.pendingIce.length > 0) {
      const cand = entry.pendingIce.shift()!;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale ICE candidates
      }
    }
  }

  public dispose(): void {
    this.disable();
  }
}
