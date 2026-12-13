/**
 * Extracts an 11-character YouTube video ID from any watch, share, shorts, or embed URL.
 */
export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface YTPlayerInstance {
  loadVideoById(videoId: string): void;
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  setVolume(volume: number): void;
  setPlaybackQuality?(suggestedQuality: string): void;
  getPlayerState(): number;
  destroy(): void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: string | HTMLElement,
        opts: {
          height: string;
          width: string;
          videoId?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
            onError?: () => void;
          };
        },
      ) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export class YouTubePlayer {
  private player: YTPlayerInstance | null = null;
  private ready = false;
  private pendingId: string | null = null;
  private volumePct = 85;
  private loadingApi = false;
  private onStatus: (text: string) => void;
  private containerId: string;

  constructor(containerId: string, onStatus: (text: string) => void) {
    this.containerId = containerId;
    this.onStatus = onStatus;
  }

  public setVolume(pct: number): void {
    this.volumePct = Math.max(0, Math.min(100, Math.round(pct)));
    if (this.player && this.ready) {
      this.player.setVolume(this.volumePct);
    }
  }

  public playUrl(rawUrl: string): boolean {
    const id = extractYouTubeId(rawUrl);
    if (!id) {
      this.onStatus('Invalid YouTube link');
      return false;
    }
    this.pendingId = id;
    this.onStatus('Loading audio...');
    this.ensureApi();
    if (this.player && this.ready) {
      this.player.loadVideoById(id);
      this.player.setVolume(this.volumePct);
      this.player.setPlaybackQuality?.('small');
      this.player.playVideo();
      this.pendingId = null;
    }
    return true;
  }

  public togglePlayPause(): void {
    if (!this.player || !this.ready) return;
    const state = this.player.getPlayerState();
    // 1 = playing
    if (state === 1) {
      this.player.pauseVideo();
      this.onStatus('Paused');
    } else {
      this.player.playVideo();
      this.onStatus('Playing HQ');
    }
  }

  public stop(): void {
    this.pendingId = null;
    if (this.player && this.ready) {
      this.player.stopVideo();
    }
    this.onStatus('Stopped');
  }

  private ensureApi(): void {
    if (window.YT?.Player) {
      this.createPlayer();
      return;
    }
    if (this.loadingApi) return;
    this.loadingApi = true;

    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      this.createPlayer();
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    document.head.appendChild(script);
  }

  private createPlayer(): void {
    if (this.player || !window.YT?.Player) return;
    this.player = new window.YT.Player(this.containerId, {
      height: '1',
      width: '1',
      videoId: this.pendingId ?? undefined,
      playerVars: {
        autoplay: 1,
        controls: 0,
        playsinline: 1,
        modestbranding: 1,
        rel: 0,
        iv_load_policy: 3,
        fs: 0,
        disablekb: 1,
        vq: 'small',
      },
      events: {
        onReady: () => {
          this.ready = true;
          this.player?.setVolume(this.volumePct);
          this.player?.setPlaybackQuality?.('small');
          if (this.pendingId) {
            const id = this.pendingId;
            this.pendingId = null;
            this.player?.loadVideoById(id);
            this.player?.playVideo();
          }
        },
        onStateChange: (e) => {
          if (e.data === 1) {
            this.player?.setPlaybackQuality?.('small');
            this.onStatus('Playing Audio');
          } else if (e.data === 2) this.onStatus('Paused');
          else if (e.data === 0) this.onStatus('Ended');
          else if (e.data === 3) this.onStatus('Buffering...');
        },
        onError: () => {
          this.onStatus('Video unavailable / blocked embed');
        },
      },
    });
  }

  public dispose(): void {
    try {
      this.player?.destroy();
    } catch {
      // Ignore
    }
    this.player = null;
    this.ready = false;
  }
}
