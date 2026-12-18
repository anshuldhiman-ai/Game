export type UdpSignalPayload =
  | { type: 'offer'; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; candidate: RTCIceCandidateInit };

export interface UdpSignalEnvelope {
  from: string;
  to: string;
  signal: UdpSignalPayload;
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
  ],
  iceCandidatePoolSize: 4,
};

interface UdpPeer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  makingOffer: boolean;
  ignoreOffer: boolean;
  polite: boolean;
  reconnectTimer?: number;
}

/**
 * Unreliable, unordered WebRTC RTCDataChannel transport (`ordered: false`,
 * `maxRetransmits: 0`) for UDP-style low-latency state sync in the browser.
 * Eliminates TCP/WebSocket head-of-line blocking and routes directly P2P.
 */
export class UdpDataSync {
  private peers = new Map<string, UdpPeer>();
  private earlyIce = new Map<string, RTCIceCandidateInit[]>();

  constructor(
    private readonly localId: string,
    private readonly sendSignal: (to: string, signal: UdpSignalPayload) => void,
    private readonly onMessage: (rawJson: string) => void,
  ) {}

  public get openCount(): number {
    let n = 0;
    for (const p of this.peers.values()) {
      if (p.dc && p.dc.readyState === 'open') n++;
    }
    return n;
  }

  public syncPeers(activeRemoteIds: string[]): void {
    const activeSet = new Set(activeRemoteIds);
    for (const id of Array.from(this.peers.keys())) {
      if (!activeSet.has(id)) this.closePeer(id);
    }
    for (const id of activeRemoteIds) {
      if (id === this.localId) continue;
      if (!this.peers.has(id)) {
        this.ensurePeer(id, this.localId > id);
      }
    }
  }

  /**
   * Sends a state packet to all peers with an open UDP DataChannel.
   * Returns `true` only if EVERY known active peer received it over UDP
   * (otherwise caller should also fall back to Supabase WebSocket).
   */
  public sendState(serialized: string, expectedRemoteCount: number): boolean {
    if (this.peers.size === 0) return false;
    let sent = 0;
    for (const p of this.peers.values()) {
      if (p.dc && p.dc.readyState === 'open') {
        // Avoid piling up if a peer's buffer is saturated
        if (p.dc.bufferedAmount < 16384) {
          try {
            p.dc.send(serialized);
            sent++;
          } catch {
            // Channel closing; fallback will handle this tick
          }
        }
      }
    }
    return expectedRemoteCount > 0 && sent >= expectedRemoteCount;
  }

  public async handleSignal(env: UdpSignalEnvelope): Promise<void> {
    if (env.from === this.localId || env.to !== this.localId) return;
    const peer = this.ensurePeer(env.from, false);
    const { pc } = peer;
    const sig = env.signal;

    try {
      if (sig.type === 'offer' || sig.type === 'answer') {
        const desc = new RTCSessionDescription(sig.sdp);
        const offerCollision =
          desc.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;

        if (offerCollision) {
          await Promise.all([
            pc.setLocalDescription({ type: 'rollback' }),
            pc.setRemoteDescription(desc),
          ]);
        } else {
          await pc.setRemoteDescription(desc);
        }

        const queued = peer.pendingIce.splice(0);
        for (const c of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        if (desc.type === 'offer') {
          await pc.setLocalDescription();
          if (pc.localDescription) {
            this.sendSignal(env.from, { type: 'answer', sdp: pc.localDescription.toJSON() });
          }
        }
      } else if (sig.type === 'ice') {
        try {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(sig.candidate));
          } else {
            peer.pendingIce.push(sig.candidate);
          }
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch {
      // Fall back to Supabase WebSocket silently if WebRTC negotiation fails
    }
  }

  private ensurePeer(remoteId: string, initiate: boolean): UdpPeer {
    const existing = this.peers.get(remoteId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const entry: UdpPeer = {
      pc,
      dc: null,
      pendingIce: this.earlyIce.get(remoteId) ?? [],
      makingOffer: false,
      ignoreOffer: false,
      polite: this.localId < remoteId,
    };
    this.earlyIce.delete(remoteId);
    this.peers.set(remoteId, entry);

    const bindChannel = (dc: RTCDataChannel) => {
      entry.dc = dc;
      dc.onmessage = (ev) => {
        if (typeof ev.data === 'string') this.onMessage(ev.data);
      };
      dc.onopen = () => {
        console.info(`[net] UDP DataChannel active with ${remoteId.slice(0, 6)}`);
      };
      dc.onclose = () => {
        if (entry.dc === dc) entry.dc = null;
      };
    };

    pc.ondatachannel = (ev) => {
      bindChannel(ev.channel);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendSignal(remoteId, { type: 'ice', candidate: ev.candidate.toJSON() });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.sendSignal(remoteId, { type: 'offer', sdp: pc.localDescription.toJSON() });
        }
      } catch {
        // Ignore transient negotiation errors
      } finally {
        entry.makingOffer = false;
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(remoteId);
      }
    };

    if (initiate) {
      // Unreliable + unordered = true UDP behavior (no retransmission stalls)
      const dc = pc.createDataChannel('udp-state', {
        ordered: false,
        maxRetransmits: 0,
      });
      bindChannel(dc);
    }

    return entry;
  }

  public closePeer(remoteId: string): void {
    const p = this.peers.get(remoteId);
    if (!p) return;
    if (p.reconnectTimer !== undefined) window.clearTimeout(p.reconnectTimer);
    try {
      p.dc?.close();
    } catch {}
    try {
      p.pc.close();
    } catch {}
    this.peers.delete(remoteId);
  }

  public dispose(): void {
    for (const id of Array.from(this.peers.keys())) {
      this.closePeer(id);
    }
    this.earlyIce.clear();
  }
}
