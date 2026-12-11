/**
 * Loads the recorded vehicle audio from `public/audio`.
 *
 * The files themselves are produced by `tools/audio/render.mjs` and described by
 * `public/audio/manifest.json`. They ship with the game, so a normal build works
 * with no extra step; running the renderer again is only needed when changing
 * the sound design. Any file can also be replaced by a real recording of the
 * same name without touching code.
 *
 * Loading is lazy and non-blocking: `load()` is called from the first user
 * gesture (browsers require one before audio may start) and returns immediately
 * with a promise nobody has to await. `SoundManager` falls back to its
 * oscillators for whichever keys have not arrived yet, so the game is never
 * silent and never stutters waiting for audio.
 */

export interface AudioAssetInfo {
  file: string;
  duration: number;
  /** RMS of the file, used to level one asset against another. */
  rms: number;
  loop?: boolean;
  /** Engine beds only: the rpm the bed was rendered at. */
  rpm?: number;
  /** Engine beds only: the combustion rate at that rpm. */
  firingHz?: number;
  /** Tyre squeal only: the stick-slip rate the loop was rendered at. */
  slipHz?: number;
}

export interface AudioManifest {
  version: number;
  sampleRate: number;
  files: Record<string, AudioAssetInfo>;
}

export const AUDIO_BASE = `${import.meta.env.BASE_URL}audio`;

/** Decodes in flight at once. Enough to hide latency, few enough to keep memory sane. */
const CONCURRENCY = 6;

export class AudioAssets {
  private buffers = new Map<string, AudioBuffer>();
  private infos = new Map<string, AudioAssetInfo>();
  private pending: Promise<void> | null = null;
  private expected = 0;

  /** Keys that could not be fetched or decoded. */
  public readonly failures: string[] = [];

  public get loadedCount(): number {
    return this.buffers.size;
  }

  public get expectedCount(): number {
    return this.expected;
  }

  public get ready(): boolean {
    return this.expected > 0 && this.buffers.size === this.expected;
  }

  public buffer(key: string): AudioBuffer | undefined {
    return this.buffers.get(key);
  }

  public info(key: string): AudioAssetInfo | undefined {
    return this.infos.get(key);
  }

  public has(key: string): boolean {
    return this.buffers.has(key);
  }

  /** Idempotent, so callers can fire it every frame without checking. */
  public load(ctx: BaseAudioContext): Promise<void> {
    if (!this.pending) this.pending = this.run(ctx);
    return this.pending;
  }

  private async run(ctx: BaseAudioContext): Promise<void> {
    let entries: [string, AudioAssetInfo][];
    try {
      const res = await fetch(`${AUDIO_BASE}/manifest.json`);
      if (!res.ok) throw new Error(`manifest.json -> HTTP ${res.status}`);
      const manifest = (await res.json()) as AudioManifest;
      entries = Object.entries(manifest.files ?? {});
      if (entries.length === 0) throw new Error('manifest lists no files');
    } catch (err) {
      console.warn('[audio] sample set unavailable; using synthesised fallback', err);
      return;
    }

    this.expected = entries.length;
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < entries.length) {
        const [key, info] = entries[cursor++];
        try {
          const res = await fetch(`${AUDIO_BASE}/${info.file}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
          this.buffers.set(key, buffer);
          this.infos.set(key, info);
        } catch (err) {
          this.failures.push(key);
          console.warn(`[audio] ${key} failed to load; using synthesised fallback`, err);
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  }
}
