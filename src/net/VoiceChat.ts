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
    { urls: 'stun:stun.relay.metered.ca:80' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
    {
      urls: 'turn:openrelay.metered.ca:443',
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
    {
      urls: 'turn:openrelay.metered.ca:443?transport=tcp',
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
  ],
  iceCandidatePoolSize: 4,
};

interface PeerEntry {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  pendingIce: RTCIceCandidateInit[];
  disconnectTimer?: number;
  makingOffer: boolean;
  ignoreOffer: boolean;
  polite: boolean;
  webAudioSource?: MediaStreamAudioSourceNode;
  webAudioGain?: GainNode;
}

/**
 * Peer-to-peer WebRTC live voice chat using MDN Perfect Negotiation
 * over Supabase Realtime broadcast, with STUN + TURN relay and
 * automatic <audio> + WebAudio fallback playback.
 */
export class VoiceChat {
  private rawStream: MediaStream | null = null;
  private localStream: MediaStream | null = null;
  private micCtx: AudioContext | null = null;
  private micGainNode: GainNode | null = null;
  private remoteCtx: AudioContext | null = null;
  private micGainValue = 1.0;
  private remoteVolume = 1.0;
  private peers = new Map<string, PeerEntry>();
  private earlyIce = new Map<string, RTCIceCandidateInit[]>();
  private autoplayBlocked = false;
  private retryAutoplayHandler: (() => void) | null = null;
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
    this.ensureAutoplayRetry();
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
        if (!this.micCtx) this.micCtx = new AudioCtx();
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
      const sender = this.getAudioSender(entry.pc);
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
      if (entry.webAudioGain && this.remoteCtx) {
        entry.webAudioGain.gain.setTargetAtTime(this.remoteVolume, this.remoteCtx.currentTime, 0.02);
      }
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

    // Unlock remote playback immediately inside the user click gesture
    this.unlockRemoteAudio();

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
        this.rawStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
      for (const track of this.rawStream.getTracks()) {
        track.enabled = true;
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

      // Announce readiness & attach mic track to all current peers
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
    // Keep RTCPeerConnections alive in receive-only mode so you still hear friends!
    for (const entry of this.peers.values()) {
      const sender = this.getAudioSender(entry.pc);
      if (sender) {
        void sender.replaceTrack(null).catch(() => {});
      }
    }
    this.onStateChange(false, 'Mic OFF (V)');
  }

  public removePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    if (entry.disconnectTimer !== undefined) {
      window.clearTimeout(entry.disconnectTimer);
    }
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.close();
    entry.audio.pause();
    entry.audio.srcObject = null;
    entry.audio.remove();
    entry.webAudioSource?.disconnect();
    entry.webAudioGain?.disconnect();
    this.peers.delete(peerId);
    if (this.enabled) {
      this.updateLiveLabel();
    }
  }

  public syncActivePeers(activePeerIds: string[]): void {
    const activeSet = new Set(activePeerIds);
    for (const peerId of Array.from(this.peers.keys())) {
      if (!activeSet.has(peerId)) {
        this.removePeer(peerId);
      }
    }
    if (this.enabled) {
      this.updateLiveLabel();
    }
  }

  private getAudioSender(pc: RTCPeerConnection): RTCRtpSender | undefined {
    const transceivers = pc.getTransceivers();
    for (const t of transceivers) {
      if (t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio') {
        return t.sender;
      }
    }
    return pc.getSenders().find((s) => s.track?.kind === 'audio');
  }

  private getOrCreatePeer(peerId: string): PeerEntry {
    const existing = this.peers.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.muted = false;
    audio.volume = this.remoteVolume;
    audio.setAttribute('playsinline', 'true');
    document.body.appendChild(audio);

    const entry: PeerEntry = {
      pc,
      audio,
      pendingIce: [],
      makingOffer: false,
      ignoreOffer: false,
      polite: this.localId < peerId,
    };
    this.peers.set(peerId, entry);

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

    const playRemoteStream = (stream: MediaStream) => {
      if (audio.srcObject !== stream) {
        audio.srcObject = stream;
      }
      audio.muted = false;
      audio.volume = this.remoteVolume;
      void audio.play().catch(() => {
        this.autoplayBlocked = true;
        this.attachWebAudioOutput(entry, stream);
        this.updateLiveLabel();
      });
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      playRemoteStream(stream);
      e.track.onunmute = () => playRemoteStream(stream);
      e.track.onended = () => {
        audio.pause();
        audio.srcObject = null;
      };
    };

    const handleState = () => {
      if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        if (entry.disconnectTimer !== undefined) {
          window.clearTimeout(entry.disconnectTimer);
          entry.disconnectTimer = undefined;
        }
        const recvTrack = pc.getReceivers().find((r) => r.track?.kind === 'audio')?.track;
        if (recvTrack) {
          if (!audio.srcObject) {
            playRemoteStream(new MediaStream([recvTrack]));
          } else if (audio.paused) {
            void audio.play().catch(() => {
              this.autoplayBlocked = true;
            });
          }
        }
      } else if (pc.connectionState === 'disconnected' && entry.disconnectTimer === undefined) {
        entry.disconnectTimer = window.setTimeout(() => {
          if (pc.connectionState !== 'connected') {
            this.removePeer(peerId);
          }
        }, 4000);
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.removePeer(peerId);
      }
      if (this.enabled) this.updateLiveLabel();
    };

    pc.onconnectionstatechange = handleState;
    pc.oniceconnectionstatechange = handleState;

    return entry;
  }

  private attachWebAudioOutput(entry: PeerEntry, stream: MediaStream): void {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        entry.audio.muted = false;
        entry.audio.volume = this.remoteVolume;
        return;
      }
      if (!this.remoteCtx) this.remoteCtx = new AudioCtx();
      if (this.remoteCtx.state === 'suspended') {
        void this.remoteCtx.resume().catch(() => {});
        this.autoplayBlocked = this.remoteCtx.state === 'suspended';
      } else {
        this.autoplayBlocked = false;
      }
      if (entry.webAudioSource) {
        entry.webAudioSource.disconnect();
        entry.webAudioSource = undefined;
      }
      if (entry.webAudioGain) {
        entry.webAudioGain.disconnect();
        entry.webAudioGain = undefined;
      }
      const src = this.remoteCtx.createMediaStreamSource(stream);
      const gain = this.remoteCtx.createGain();
      gain.gain.value = this.remoteVolume;
      src.connect(gain);
      gain.connect(this.remoteCtx.destination);
      entry.webAudioSource = src;
      entry.webAudioGain = gain;
    } catch {
      entry.audio.muted = false;
      entry.audio.volume = this.remoteVolume;
    }
  }

  private unlockRemoteAudio(): void {
    this.autoplayBlocked = false;
    if (this.remoteCtx?.state === 'suspended') {
      void this.remoteCtx.resume().catch(() => {
        this.autoplayBlocked = true;
      });
    }
    for (const entry of this.peers.values()) {
      entry.audio.muted = false;
      entry.audio.volume = this.remoteVolume;
      if (entry.audio.srcObject && entry.audio.paused) {
        void entry.audio.play().catch(() => {
          this.autoplayBlocked = true;
        });
      }
    }
  }

  public debugState(): Record<string, unknown> {
    return {
      enabled: this.enabled,
      localId: this.localId,
      localTracks: this.localStream?.getAudioTracks().map((t) => ({
        label: t.label,
        enabled: t.enabled,
        muted: t.muted,
        readyState: t.readyState,
      })) ?? [],
      remoteCtxState: this.remoteCtx?.state ?? 'none',
      remoteVolume: this.remoteVolume,
      peers: Array.from(this.peers.entries()).map(([id, e]) => ({
        id,
        connectionState: e.pc.connectionState,
        iceConnectionState: e.pc.iceConnectionState,
        signalingState: e.pc.signalingState,
        senders: e.pc.getSenders().map((s) => s.track?.readyState ?? 'null'),
        receivers: e.pc.getReceivers().map((r) => ({
          kind: r.track?.kind,
          muted: r.track?.muted,
          readyState: r.track?.readyState,
        })),
        webAudioConnected: Boolean(e.webAudioSource),
      })),
    };
  }

  private updateLiveLabel(): void {
    if (!this.enabled) return;
    if (this.autoplayBlocked) {
      this.onStateChange(true, 'Tap to Hear Friend');
      return;
    }
    let connected = 0;
    let connecting = 0;
    for (const entry of this.peers.values()) {
      if (entry.pc.connectionState === 'connected' || entry.pc.iceConnectionState === 'connected') {
        connected++;
      } else if (entry.pc.connectionState === 'connecting' || entry.pc.iceConnectionState === 'checking') {
        connecting++;
      }
    }
    const label =
      connected > 0
        ? `Voice LIVE • ${connected}`
        : connecting > 0
          ? 'Voice Connecting...'
          : 'Voice LIVE (V)';
    this.onStateChange(true, label);
  }

  private ensureAutoplayRetry(): void {
    if (this.retryAutoplayHandler) return;
    this.retryAutoplayHandler = () => {
      this.unlockRemoteAudio();
      if (this.enabled) this.updateLiveLabel();
    };
    window.addEventListener('pointerdown', this.retryAutoplayHandler, { passive: true });
    window.addEventListener('keydown', this.retryAutoplayHandler, { passive: true });
  }

  public onPeerJoined(peerId: string): void {
    if (!this.enabled || peerId === this.localId) return;
    void this.attachLocalStreamAndOffer(peerId);
  }

  private async attachLocalStreamAndOffer(peerId: string): Promise<void> {
    const entry = this.getOrCreatePeer(peerId);
    const { pc } = entry;

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        const existingTransceiver = pc
          .getTransceivers()
          .find((t) => t.receiver?.track?.kind === track.kind || t.sender?.track?.kind === track.kind);
        if (existingTransceiver) {
          existingTransceiver.direction = 'sendrecv';
          await existingTransceiver.sender.replaceTrack(track);
          existingTransceiver.sender.setStreams?.(this.localStream);
        } else {
          pc.addTrack(track, this.localStream);
        }
      }
    }

    if (entry.makingOffer || pc.signalingState !== 'stable') return;
    try {
      entry.makingOffer = true;
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      this.sendSignal(peerId, { type: 'offer', sdp: pc.localDescription! });
    } catch {
      // Ignore transient negotiation race
    } finally {
      entry.makingOffer = false;
    }
  }

  public async handleSignal(env: VoiceSignalEnvelope): Promise<void> {
    if (!env || typeof env.from !== 'string' || !env.from || env.from === this.localId) return;
    if (env.to && env.to !== this.localId) return;
    if (!env.signal || typeof env.signal !== 'object') return;
    if (!this.getPeerIds().includes(env.from)) return;

    const { from, signal } = env;

    if (signal.type === 'ready') {
      const existing = this.peers.get(from);
      if (this.enabled && !existing && this.localId < from) {
        await this.attachLocalStreamAndOffer(from);
      }
      return;
    }

    if (signal.type === 'offer') {
      if (!signal.sdp || signal.sdp.type !== 'offer' || typeof signal.sdp.sdp !== 'string' || signal.sdp.sdp.length > 65536) {
        return;
      }
      const entry = this.getOrCreatePeer(from);
      const { pc } = entry;
      const offerCollision = entry.makingOffer || pc.signalingState !== 'stable';
      entry.ignoreOffer = !entry.polite && offerCollision;
      if (entry.ignoreOffer) return;

      try {
        if (offerCollision) {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));

        if (this.enabled && this.localStream) {
          for (const track of this.localStream.getTracks()) {
            const existingTransceiver = pc
              .getTransceivers()
              .find((t) => t.receiver?.track?.kind === track.kind || t.sender?.track?.kind === track.kind);
            if (existingTransceiver) {
              existingTransceiver.direction = 'sendrecv';
              await existingTransceiver.sender.replaceTrack(track);
              existingTransceiver.sender.setStreams?.(this.localStream);
            } else {
              pc.addTrack(track, this.localStream);
            }
          }
        }

        const early = this.earlyIce.get(from);
        if (early && early.length > 0) {
          entry.pendingIce.push(...early);
          this.earlyIce.delete(from);
        }
        await this.flushPendingIce(from);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendSignal(from, { type: 'answer', sdp: pc.localDescription! });

        // Ensure remote receiver track is bound & playing even on renegotiation (recvonly -> sendrecv)
        const recvTrack = pc.getReceivers().find((r) => r.track?.kind === 'audio')?.track;
        if (recvTrack && !recvTrack.muted) {
          entry.audio.srcObject = new MediaStream([recvTrack]);
          entry.audio.muted = false;
          entry.audio.volume = this.remoteVolume;
          void entry.audio.play().catch(() => {
            this.autoplayBlocked = true;
          });
        }
      } catch {
        // Ignore transient SDP race
      }
      return;
    }

    if (signal.type === 'answer') {
      if (!signal.sdp || signal.sdp.type !== 'answer' || typeof signal.sdp.sdp !== 'string' || signal.sdp.sdp.length > 65536) {
        return;
      }
      const entry = this.peers.get(from);
      if (!entry) return;
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        await this.flushPendingIce(from);
      } catch {
        // Ignore stale answer
      }
      return;
    }

    if (signal.type === 'ice') {
      if (!signal.candidate || typeof signal.candidate.candidate !== 'string' || signal.candidate.candidate.length > 2048) {
        return;
      }
      const entry = this.peers.get(from);
      if (!entry) return;
      if (!entry.pc.remoteDescription) {
        if (entry.pendingIce.length < 100) {
          entry.pendingIce.push(signal.candidate);
        }
        return;
      }
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      } catch {
        if (!entry.ignoreOffer) {
          // Ignore stale ICE candidates
        }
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
    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId);
    }
    if (this.remoteCtx) {
      void this.remoteCtx.close().catch(() => {});
      this.remoteCtx = null;
    }
    if (this.retryAutoplayHandler) {
      window.removeEventListener('pointerdown', this.retryAutoplayHandler);
      window.removeEventListener('keydown', this.retryAutoplayHandler);
      this.retryAutoplayHandler = null;
    }
  }
}
