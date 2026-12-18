import { AudioAssets, AUDIO_BASE } from './AudioAssets';
import { EngineModel, type EngineProfile } from './EngineModel';

export type CrashMaterial = 'metal' | 'stone' | 'soft';

/**
 * Optional spatialisation for world-positioned one-shots (remote players,
 * soundboard playback at a spot). `gain` scales loudness by camera distance
 * in the caller; `pan` is −1 (left) … +1 (right).
 */
export interface AtOpts {
  gain?: number;
  pan?: number;
}

/** Soundboard meme/voice clips shipped in `public/audio/sb`. */
export interface SoundboardClip {
  id: string;
  label: string;
  file: string;
}

export const SOUNDBOARD_CLIPS: readonly SoundboardClip[] = [
  { id: 'faah', label: 'FAAAH', file: 'faaah.mp3' },
  { id: 'gop', label: 'GOP GOP', file: 'gopgopgop.mp3' },
  { id: 'kyure', label: 'KYU RE', file: 'kyu-re-madharchod.mp3' },
  { id: 'modi', label: 'MODI JI', file: 'modi-ji-bhojyam.mp3' },
  { id: 'vaste1', label: 'VASTE GANA', file: 'vaste-gana-hoiyeinnn.mp3' },
  { id: 'vaste2', label: 'VASTE CHACHA', file: 'vastegana-huyee-chacha.mp3' },
];

/** Everything the engine sound needs from the vehicle, once per frame. */
export interface EngineAudioInput {
  profile: EngineProfile;
  dt: number;
  speedMps: number;
  /** 0..1 accelerator. */
  throttle: number;
  boosting: boolean;
  /** Sideways speed of the tyres' contact patch, for the squeal. */
  lateralSpeed: number;
  grounded: boolean;
  /** Pitch multiplier (e.g. 0.72 for heavy bulldozer diesel). */
  pitchScale?: number;
}

/** Band centres of the rendered engine beds; mirrors BAND_CENTRES in the renderer. */
const BAND_CENTRES = [0, 0.3, 0.62, 0.92];
/** Reference RMS the beds are levelled to, so classes sit at similar loudness. */
const REFERENCE_RMS = 0.45;

interface EngineLayer {
  source: AudioBufferSourceNode;
  gain: GainNode;
  rpm: number;
  /** Loudness trim derived from the bed's RMS. */
  trim: number;
}

/**
 * All game audio.
 *
 * Every sound is a real recorded buffer loaded from `public/audio` (see
 * `tools/audio/render.mjs`). The engine is four looped beds per vehicle class,
 * crossfaded by rpm and pitch-shifted to sit between them; impact, horn, tyre
 * squeal, wind and exhaust crackle are one-shots or loops off the same set.
 *
 * If the sample set is missing, each voice falls back to the oscillator
 * synthesis this class used to be built from, so the game degrades rather than
 * going silent.
 */
export class SoundManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private engineTone: BiquadFilterNode | null = null;
  private engineSum: GainNode | null = null;

  private assets = new AudioAssets();
  private model = new EngineModel();

  private engineLayers: EngineLayer[] = [];
  private builtProfile: EngineProfile | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private realGunshotBuffer: AudioBuffer | null = null;
  private weaponShotBuffers = new Map<string, AudioBuffer>();
  private weaponShotLoads = new Map<string, Promise<void>>();

  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private osc3: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;

  private rumbleSource: AudioBufferSourceNode | null = null;
  private rumbleGain: GainNode | null = null;
  private skidSource: AudioBufferSourceNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private windGain: GainNode | null = null;
  private nitroSource: AudioBufferSourceNode | null = null;
  private nitroGain: GainNode | null = null;

  private rainSource: AudioBufferSourceNode | null = null;
  private rainGain: GainNode | null = null;

  private airOsc: OscillatorNode | null = null;
  private airSubOsc: OscillatorNode | null = null;
  private airFilter: BiquadFilterNode | null = null;
  private airGain: GainNode | null = null;
  private heliRealSource: AudioBufferSourceNode | null = null;
  private heliRealFilter: BiquadFilterNode | null = null;
  private heliRealGain: GainNode | null = null;
  private heliRealLoading = false;
  private heliRealLoaded = false;

  private jetRealSource: AudioBufferSourceNode | null = null;
  private jetRealFilter: BiquadFilterNode | null = null;
  private jetRealGain: GainNode | null = null;
  private jetRealLoading = false;
  private jetRealLoaded = false;

  private lastHornAt = -1;
  private lastCrashAt = -1;
  private lastOverrunAt = -1;
  private prevThrottle = 0;
  private crashVariant = 0;
  private synthSilenced = false;
  private masterVolume = 0.9;

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  // -------------------------------------------------------------------------
  // Graph setup
  // -------------------------------------------------------------------------

  private ensureContext(): AudioContext | null {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      const ctx = new AudioCtx();

      // A compressor on the master keeps a motorway pile-up, a horn and a
      // monsoon from clipping the moment they land together.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 14;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;

      this.master = ctx.createGain();
      this.master.gain.value = this.masterVolume;
      this.master.connect(comp);
      comp.connect(ctx.destination);

      this.sfxBus = ctx.createGain();
      this.sfxBus.gain.value = 1;
      this.sfxBus.connect(this.master);

      this.engineSum = ctx.createGain();
      this.engineTone = ctx.createBiquadFilter();
      this.engineTone.type = 'lowpass';
      this.engineTone.Q.value = 0.7;
      this.engineTone.frequency.value = 1400;
      this.engineBus = ctx.createGain();
      this.engineBus.gain.value = 0;
      this.engineSum.connect(this.engineTone);
      this.engineTone.connect(this.engineBus);
      this.engineBus.connect(this.master);

      this.ctx = ctx;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.noiseBuffer) this.noiseBuffer = makeNoiseBuffer(this.ctx);
    return this.ctx;
  }

  public unlock(): void {
    const ctx = this.ensureContext();
    if (ctx) {
      void this.assets.load(ctx);
      void this.preloadSoundboard(ctx);
    }
  }

  // -------------------------------------------------------------------------
  // Soundboard (user-picked clips, live-synced across the room)
  // -------------------------------------------------------------------------

  private sbBuffers = new Map<string, AudioBuffer>();
  private sbLoading = new Map<string, Promise<AudioBuffer | null>>();
  private sbActive = new Map<string, AudioBufferSourceNode>();
  private sbVolume = 1;

  /** Soundboard gain (0..1) — same style of control as the voice mixer. */
  public setSbVolume(v: number): void {
    this.sbVolume = Math.max(0, Math.min(1, v));
  }

  public getSbVolume(): number {
    return this.sbVolume;
  }

  /** Warm every clip in the background; failures leave a lazy retry on play. */
  private async preloadSoundboard(ctx: BaseAudioContext): Promise<void> {
    await Promise.all(SOUNDBOARD_CLIPS.map((c) => this.loadClip(ctx, c.id, c.file)));
  }

  private loadClip(ctx: BaseAudioContext, id: string, file: string): Promise<AudioBuffer | null> {
    const existing = this.sbBuffers.get(id);
    if (existing) return Promise.resolve(existing);
    const pending = this.sbLoading.get(id);
    if (pending) return pending;
    const promise = fetch(`${AUDIO_BASE}/sb/${file}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audio) => {
        this.sbBuffers.set(id, audio);
        this.sbLoading.delete(id);
        return audio;
      })
      .catch((err) => {
        this.sbLoading.delete(id);
        console.warn(`[audio] soundboard clip ${id} failed to load`, err);
        return null;
      });
    this.sbLoading.set(id, promise);
    return promise;
  }

  private clipInfo(id: string): SoundboardClip | undefined {
    return SOUNDBOARD_CLIPS.find((c) => c.id === id);
  }

  /**
   * Play a soundboard clip (retriggering the same id restarts it).
   * `opts.pan`/`opts.gain` place it in the stereo field for remote playback.
   */
  public async playClip(id: string, opts?: AtOpts): Promise<void> {
    const info = this.clipInfo(id);
    if (!info) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const buffer = await this.loadClip(ctx, id, info.file);
    if (!buffer) return;
    const gain = (opts?.gain ?? 1) * this.sbVolume;
    const dest = this.out({ gain, pan: opts?.pan });
    if (!dest) return;
    this.stopClip(id);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(dest);
    src.onended = () => {
      if (this.sbActive.get(id) === src) this.sbActive.delete(id);
    };
    src.start();
    this.sbActive.set(id, src);
  }

  /** Cut a playing clip immediately (soundboard stop button / remote stop). */
  public stopClip(id: string): void {
    const src = this.sbActive.get(id);
    if (!src) return;
    this.sbActive.delete(id);
    try {
      src.stop();
    } catch {
      // Already stopped
    }
  }

  public isClipPlaying(id: string): boolean {
    return this.sbActive.has(id);
  }

  /**
   * Destination for a one-shot: the shared sfx bus, or a per-call gain/pan
   * chain when the sound is placed at a world position.
   */
  private out(opts?: AtOpts): AudioNode | null {
    const bus = this.sfxBus;
    if (!bus || !this.ctx) return null;
    const gain = opts?.gain;
    const pan = opts?.pan;
    if ((gain === undefined || gain === 1) && (pan === undefined || pan === 0)) return bus;
    const g = this.ctx.createGain();
    g.gain.value = Math.max(0, Math.min(4, gain ?? 1));
    if (pan !== undefined && pan !== 0) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      p.connect(bus);
    } else {
      g.connect(bus);
    }
    return g;
  }

  // -------------------------------------------------------------------------
  // Engine
  // -------------------------------------------------------------------------

  public updateEngine(input: EngineAudioInput | null): void {
    if (!input) {
      // Already silent: skip so a player on foot does not queue automation
      // events sixty times a second for the rest of the session.
      const wasActive = this.model.profile !== null || this.builtProfile !== null;
      this.model.profile = null;
      if (!wasActive) return;
      this.rampDown();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.assets.load(ctx);

    const { profile, dt, speedMps, throttle, boosting, lateralSpeed, grounded, pitchScale = 1 } = input;
    this.model.update(dt, profile, speedMps, throttle, boosting);
    const { rpm, rpmNorm } = this.model;

    // Closed throttle, or a shift, unloads the engine: quieter and duller.
    const load = throttle * (this.model.shiftCut > 0 ? 0.15 : 1);
    const now = ctx.currentTime;

    if (this.buildEngineLayers(ctx, profile)) {
      this.applyEngineLayers(now, rpm * pitchScale, rpmNorm, boosting);
      this.silenceSynthEngine(now);
    } else {
      this.updateSynthEngine(ctx, profile, now, rpm * pitchScale, rpmNorm, throttle, boosting, speedMps);
    }

    if (this.engineBus && this.engineTone) {
      // Loudness follows engine SPEED first and throttle second. Keying it off
      // throttle alone made a parked car idling at 900 rpm exactly as loud as
      // one flat out at 7000 (measured: -19.6 vs -15.4 dBFS, a 4 dB spread),
      // which is why the engine sounded like it was driving while standing
      // still. Real spread is roughly 16-20 dB, so:
      //   idle 900 rpm, no throttle -> 0.42 * 0.32 * 0.45 = 0.060
      //   coasting at 7000 rpm      -> 0.42 * 0.90 * 0.45 = 0.170
      //   full throttle at redline  -> 0.42 * 1.00 * 1.00 = 0.420
      const presence = 0.34 + 0.66 * Math.min(1, rpmNorm);
      const busMult = profile === 'bus' ? 1.24 : 1.0;
      const level = 0.56 * busMult * presence * (0.48 + 0.52 * load) * (boosting ? 1.18 : 1);
      this.engineBus.gain.setTargetAtTime(level, now, 0.07);
      const baseCut = 520 + 2200 * (0.35 + 0.65 * load) * (0.45 + 0.55 * Math.min(1, rpmNorm));
      const cutoff = profile === 'bus' ? baseCut * 0.8 : baseCut;
      this.engineTone.frequency.setTargetAtTime(cutoff, now, 0.06);
    }

    // Exhaust crackle ("patakhey") on lift-off, gearshift, or Supra-style boost bursts
    const lifted = this.prevThrottle > 0.5 && throttle < 0.1;
    if ((this.model.justShifted || (lifted && rpmNorm > 0.35) || (boosting && Math.random() < 0.08)) && now - this.lastOverrunAt > 0.22) {
      this.playOverrun(ctx, profile, 0.5 + rpmNorm * 0.5);
      if (profile === 'car') {
        this.playPatakhey(0.65 + rpmNorm * 0.35);
      }
      this.lastOverrunAt = now;
    }
    this.prevThrottle = throttle;

    this.updateSkid(ctx, now, grounded ? Math.abs(lateralSpeed) : 0, speedMps);
    this.updateWind(ctx, now, Math.abs(speedMps), boosting);
    this.updateNitro(ctx, now, boosting);
  }

  private buildEngineLayers(ctx: AudioContext, profile: EngineProfile): boolean {
    if (profile === 'f1') return false;
    if (this.builtProfile === profile && this.engineLayers.length > 0) return true;

    const keys = BAND_CENTRES.map((_, band) => `engine.${profile}.${band}`);
    if (!keys.every((k) => this.assets.has(k))) return false;

    this.teardownEngineLayers();
    this.engineLayers = keys.map((key) => {
      const info = this.assets.info(key);
      const source = ctx.createBufferSource();
      source.buffer = this.assets.buffer(key) ?? null;
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(this.engineSum as GainNode);
      source.start();
      const rms = info?.rms ?? REFERENCE_RMS;
      return {
        source,
        gain,
        rpm: info?.rpm ?? 1000,
        // Partial correction: the rickshaw's impulsive putt-putt reads quieter
        // than its RMS suggests, so it should not be lifted all the way.
        trim: Math.min(2.6, Math.max(0.7, Math.pow(REFERENCE_RMS / rms, 0.7))),
      };
    });
    this.builtProfile = profile;
    return true;
  }

  private applyEngineLayers(now: number, rpm: number, rpmNorm: number, boosting: boolean): void {
    // Crossfade the two beds either side of the current rpm, equal-power so the
    // level stays flat through the fade.
    let lo = 0;
    while (lo < BAND_CENTRES.length - 2 && rpmNorm > BAND_CENTRES[lo + 1]) lo++;
    const span = BAND_CENTRES[lo + 1] - BAND_CENTRES[lo];
    const t = Math.min(1, Math.max(0, (rpmNorm - BAND_CENTRES[lo]) / span));
    const fade = [0, 0, 0, 0];
    fade[lo] = Math.cos((t * Math.PI) / 2);
    fade[lo + 1] = Math.sin((t * Math.PI) / 2);
    if (rpmNorm >= BAND_CENTRES[BAND_CENTRES.length - 1]) {
      fade.fill(0);
      fade[BAND_CENTRES.length - 1] = 1;
    }

    for (let i = 0; i < this.engineLayers.length; i++) {
      const layer = this.engineLayers[i];
      const level = fade[i] * layer.trim * (boosting ? 1.08 : 1);
      layer.gain.gain.setTargetAtTime(level, now, 0.05);
      // Pitch follows rpm exactly between beds; the beds only exist to keep the
      // formants from sliding too far, which is what pitch-shifting alone does.
      const rate = Math.min(2.2, Math.max(0.45, rpm / layer.rpm));
      layer.source.playbackRate.setTargetAtTime(rate, now, 0.05);
    }
  }

  private teardownEngineLayers(): void {
    for (const layer of this.engineLayers) {
      try {
        layer.source.stop();
      } catch {
        // Already stopped.
      }
      layer.source.disconnect();
      layer.gain.disconnect();
    }
    this.engineLayers = [];
  }

  private rampDown(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.engineBus?.gain.setTargetAtTime(0, now, 0.08);
    this.engineGain?.gain.setTargetAtTime(0, now, 0.08);
    this.rumbleGain?.gain.setTargetAtTime(0, now, 0.08);
    this.skidGain?.gain.setTargetAtTime(0, now, 0.06);
    this.windGain?.gain.setTargetAtTime(0, now, 0.1);
    this.nitroGain?.gain.setTargetAtTime(0, now, 0.06);
    this.teardownEngineLayers();
    this.builtProfile = null;
  }

  // -------------------------------------------------------------------------
  // Tyres, wind, boost
  // -------------------------------------------------------------------------

  private updateSkid(ctx: AudioContext, now: number, slip: number, speedMps: number): void {
    const intensity = slip > 2.8 ? Math.min(1, (slip - 2.8) / 8.5) : 0;

    if (this.assets.has('skid.0')) {
      if (!this.skidSource) {
        // The recorded loop already carries the carcass resonances, so the
        // filter only tilts it between a light scrub and a hard howl.
        this.skidGain = this.startLoop(ctx, 'skid.0', (source, gain) => {
          this.skidFilter = ctx.createBiquadFilter();
          this.skidFilter.type = 'bandpass';
          this.skidFilter.frequency.value = 1600;
          this.skidFilter.Q.value = 0.8;
          source.connect(this.skidFilter);
          this.skidFilter.connect(gain);
          this.skidSource = source;
        });
      }
      this.skidFilter?.frequency.setTargetAtTime(1300 + intensity * 1900, now, 0.06);
      this.skidGain?.gain.setTargetAtTime(intensity * 0.34, now, 0.05);
      this.skidSource?.playbackRate.setTargetAtTime(
        Math.min(2.1, Math.max(0.55, 0.55 + Math.abs(speedMps) / 22)),
        now,
        0.08,
      );
      return;
    }

    // Fallback: filtered noise stands in for the squeal.
    if (!this.noiseBuffer) return;
    if (!this.skidSource) {
      this.skidSource = ctx.createBufferSource();
      this.skidSource.buffer = this.noiseBuffer;
      this.skidSource.loop = true;
      this.skidFilter = ctx.createBiquadFilter();
      this.skidFilter.type = 'bandpass';
      this.skidFilter.Q.value = 4.2;
      this.skidGain = ctx.createGain();
      this.skidGain.gain.value = 0;
      this.skidSource.connect(this.skidFilter);
      this.skidFilter.connect(this.skidGain);
      this.skidGain.connect(this.sfxBus as GainNode);
      this.skidSource.start();
    }
    this.skidFilter?.frequency.setTargetAtTime(1650 + intensity * 650, now, 0.06);
    this.skidGain?.gain.setTargetAtTime(intensity * 0.095, now, 0.05);
  }

  private updateWind(ctx: AudioContext, now: number, speedMps: number, boosting: boolean): void {
    if (!this.assets.has('wind.0')) {
      this.windGain?.gain.setTargetAtTime(0, now, 0.2);
      return;
    }
    if (!this.windSource) {
      this.windGain = this.startLoop(ctx, 'wind.0', (source, gain) => {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 2600;
        source.connect(filter);
        filter.connect(gain);
        this.windSource = source;
      });
    }
    const amount = Math.min(1, Math.max(0, (speedMps - 14) / 34)) * (boosting ? 1.2 : 1);
    this.windGain?.gain.setTargetAtTime(Math.min(0.11, amount * 0.11), now, 0.15);
    this.windSource?.playbackRate.setTargetAtTime(0.75 + speedMps / 60, now, 0.2);
  }

  private updateNitro(ctx: AudioContext, now: number, boosting: boolean): void {
    if (!this.assets.has('nitro.0')) {
      this.nitroGain?.gain.setTargetAtTime(0, now, 0.1);
      return;
    }
    if (!this.nitroSource) {
      this.nitroGain = this.startLoop(ctx, 'nitro.0', (source, gain) => {
        source.connect(gain);
        this.nitroSource = source;
      });
    }
    this.nitroGain?.gain.setTargetAtTime(boosting ? 0.26 : 0, now, 0.12);
  }

  /** Start a looping sample through the effects bus. Returns its gain, or null. */
  private startLoop(
    ctx: AudioContext,
    key: string,
    wire: (source: AudioBufferSourceNode, gain: GainNode) => void,
  ): GainNode | null {
    const buffer = this.assets.buffer(key);
    if (!buffer) return null;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    wire(source, gain);
    gain.connect(this.sfxBus as GainNode);
    source.start();
    return gain;
  }

  // -------------------------------------------------------------------------
  // Horn, impacts, overrun
  // -------------------------------------------------------------------------

  public playHorn(vehicle: EngineProfile | null): void {
    if (!vehicle) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = performance.now();
    if (now - this.lastHornAt < 220) return;
    this.lastHornAt = now;

    if (this.assets.has(`horn.${vehicle}`)) {
      this.playSample(ctx, `horn.${vehicle}`, 1, 0.9, 1);
      return;
    }
    this.playSynthHorn(ctx, vehicle);
  }

  public playGunshot(opts?: AtOpts & { weapon?: 'm416' | 'mp5' | 'awm' | 'pan' }): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const weaponId = opts?.weapon ?? 'm416';
    void this.loadRealGunshot(ctx, weaponId);
    const dest = this.out(opts);
    if (!dest) return;
    const t = ctx.currentTime;

    const chosenBuf = this.weaponShotBuffers.get(weaponId) ?? this.realGunshotBuffer;
    if (chosenBuf) {
      const src = ctx.createBufferSource();
      src.buffer = chosenBuf;
      const gain = ctx.createGain();
      gain.gain.value = weaponId === 'awm' ? 0.95 : 0.82;
      src.connect(gain);
      gain.connect(dest);
      src.start(t);
      return;
    }

    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1900, t);
      filter.frequency.exponentialRampToValueAtTime(520, t + 0.11);
      filter.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.55, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      src.connect(filter);
      filter.connect(g);
      g.connect(dest);
      src.start(t);
      src.stop(t + 0.13);
    }

    const thump = ctx.createOscillator();
    thump.type = 'sawtooth';
    thump.frequency.setValueAtTime(175, t);
    thump.frequency.exponentialRampToValueAtTime(48, t + 0.08);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.42, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    thump.connect(tg);
    tg.connect(dest);
    thump.start(t);
    thump.stop(t + 0.1);
  }

  private async loadRealGunshot(ctx: AudioContext, weaponId = 'm416'): Promise<void> {
    if (this.weaponShotBuffers.has(weaponId)) return;
    const existing = this.weaponShotLoads.get(weaponId);
    if (existing) return existing;
    const urlMap: Record<string, string> = {
      m416: 'audio/weapons/military_sfx_mini_free/assault_rifles/ar/ar_single_near_01.wav',
      mp5: 'audio/weapons/military_sfx_mini_free/machine_guns/mg/mg_single_near_01.wav',
      awm: 'audio/weapons/military_sfx_mini_free/sniper_rifles/sr/sr_single_near_03.wav',
      pan: 'audio/weapons/military_sfx_mini_free/pistols/pi_hand/pi_hand_single_near_01.wav',
    };
    const rel = urlMap[weaponId] ?? urlMap.m416;
    const p = fetch(`${import.meta.env.BASE_URL}${rel}`)
      .then((res) => {
        if (!res.ok) throw new Error(`gunshot asset HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        this.weaponShotBuffers.set(weaponId, buffer);
        if (weaponId === 'm416') this.realGunshotBuffer = buffer;
      })
      .catch((error) => {
        console.warn('[audio] external rifle shot unavailable; using fallback', error);
      });
    this.weaponShotLoads.set(weaponId, p);
    return p;
  }

  public playPatakhey(strength = 1): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const pops = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < pops; i++) {
      const delay = i * (0.045 + Math.random() * 0.055);
      const t = ctx.currentTime + delay;
      if (this.noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1250 + Math.random() * 900, t);
        bp.Q.value = 1.4;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.38 * strength, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        src.connect(bp);
        bp.connect(g);
        g.connect(this.sfxBus as GainNode);
        src.start(t);
        src.stop(t + 0.09);
      }
      const boom = ctx.createOscillator();
      boom.type = 'triangle';
      boom.frequency.setValueAtTime(130 + Math.random() * 45, t);
      boom.frequency.exponentialRampToValueAtTime(38, t + 0.07);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.32 * strength, t);
      bg.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
      boom.connect(bg);
      bg.connect(this.sfxBus as GainNode);
      boom.start(t);
      boom.stop(t + 0.08);
    }
  }

  public playSlap(opts?: AtOpts): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const dest = this.out(opts);
    if (!dest) return;

    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 2100;
      filter.Q.value = 1.6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.32, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
      src.connect(filter);
      filter.connect(g);
      g.connect(dest);
      src.start();
      src.stop(ctx.currentTime + 0.12);
    }

    const pop = ctx.createOscillator();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(220, ctx.currentTime);
    pop.frequency.exponentialRampToValueAtTime(75, ctx.currentTime + 0.08);
    const pGain = ctx.createGain();
    pGain.gain.setValueAtTime(0.24, ctx.currentTime);
    pGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09);
    pop.connect(pGain);
    pGain.connect(dest);
    pop.start();
    pop.stop(ctx.currentTime + 0.1);
  }

  public playCrash(intensity: number, material: CrashMaterial = 'stone'): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = performance.now();
    if (now - this.lastCrashAt < 110) return;
    this.lastCrashAt = now;

    const strength = Math.min(1, Math.max(0.15, intensity));
    const level = 0.32 + strength * 0.68;
    const key = `crash.${material}.${this.crashVariant % 3}`;
    this.crashVariant++;

    if (this.assets.has(key)) {
      // Slight pitch scatter so a run of impacts never sounds like one sample.
      this.playSample(ctx, key, 0.93 + Math.random() * 0.14, level, 1);
      // Glass only ever rides along with a hard hit on metal.
      if (material === 'metal' && strength > 0.55 && Math.random() < 0.4 && this.assets.has('glass.0')) {
        this.playSample(ctx, 'glass.0', 0.95 + Math.random() * 0.12, level * 0.5, 1);
      }
      return;
    }
    this.playSynthCrash(ctx, strength, material);
  }

  private playOverrun(ctx: AudioContext, profile: EngineProfile, strength: number): void {
    if (this.assets.has(`overrun.${profile}`)) {
      this.playSample(ctx, `overrun.${profile}`, 0.94 + Math.random() * 0.16, 0.1 + strength * 0.32, 1);
      return;
    }
    this.playSynthCrash(ctx, strength * 0.4, 'metal');
  }

  /** Fire a one-shot buffer through the effects bus. */
  private playSample(
    ctx: AudioContext,
    key: string,
    rate: number,
    level: number,
    attack: number,
  ): void {
    const buffer = this.assets.buffer(key);
    if (!buffer) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    // A short ramp rather than a step, so per-sample attenuation cannot click.
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(level, ctx.currentTime + attack);
    source.connect(gain);
    gain.connect(this.sfxBus as GainNode);
    source.start();
  }

  // -------------------------------------------------------------------------
  // Synthesised fallback voices
  // -------------------------------------------------------------------------

  /** Only needs doing once, when the sample-backed engine takes over. */
  private silenceSynthEngine(now: number): void {
    if (this.synthSilenced) return;
    if (!this.engineGain && !this.rumbleGain) {
      this.synthSilenced = true;
      return;
    }
    this.engineGain?.gain.setTargetAtTime(0, now, 0.1);
    this.rumbleGain?.gain.setTargetAtTime(0, now, 0.1);
    this.synthSilenced = true;
  }

  private updateSynthEngine(
    ctx: AudioContext,
    profile: EngineProfile,
    now: number,
    rpm: number,
    rpmNorm: number,
    throttle: number,
    boosting: boolean,
    speedMps: number,
  ): void {
    if (!this.osc1 || !this.osc2 || !this.osc3 || !this.engineGain || !this.engineFilter) {
      this.engineFilter = ctx.createBiquadFilter();
      this.engineFilter.type = 'lowpass';
      this.engineFilter.Q.value = 0.85;
      this.engineFilter.frequency.value = 160;

      this.engineGain = ctx.createGain();
      this.engineGain.gain.value = 0;

      // Sub-bass cylinder thump
      this.osc1 = ctx.createOscillator();
      this.osc1.type = 'sine';
      const g1 = ctx.createGain();
      g1.gain.value = 0.72;
      this.osc1.connect(g1);
      g1.connect(this.engineFilter);

      // Warm fundamental body
      this.osc2 = ctx.createOscillator();
      this.osc2.type = 'triangle';
      const g2 = ctx.createGain();
      g2.gain.value = 0.48;
      this.osc2.connect(g2);
      g2.connect(this.engineFilter);

      // Subtle filtered intake/exhaust harmonic
      this.osc3 = ctx.createOscillator();
      this.osc3.type = 'sawtooth';
      const g3 = ctx.createGain();
      g3.gain.value = 0.11;
      this.osc3.connect(g3);
      g3.connect(this.engineFilter);

      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.engineBus as GainNode);

      this.osc1.start();
      this.osc2.start();
      this.osc3.start();

      if (this.noiseBuffer) {
        this.rumbleSource = ctx.createBufferSource();
        this.rumbleSource.buffer = this.noiseBuffer;
        this.rumbleSource.loop = true;
        const rumbleFilter = ctx.createBiquadFilter();
        rumbleFilter.type = 'bandpass';
        rumbleFilter.frequency.value = 88;
        rumbleFilter.Q.value = 1.1;
        this.rumbleGain = ctx.createGain();
        this.rumbleGain.gain.value = 0;
        this.rumbleSource.connect(rumbleFilter);
        rumbleFilter.connect(this.rumbleGain);
        this.rumbleGain.connect(this.engineBus as GainNode);
        this.rumbleSource.start();
      }
    }

    if (profile === 'f1') {
      // High-revving Formula 1 V6/V10 scream + turbo MGU-H whine, strictly driven by RPM & speed
      const f1Base = Math.max(95, (rpm / 60) * 3.0 * (boosting ? 1.12 : 1));
      this.osc1.frequency.setTargetAtTime(f1Base * 0.5, now, 0.03);
      this.osc2.frequency.setTargetAtTime(f1Base, now, 0.03);
      this.osc3.frequency.setTargetAtTime(f1Base * 2.0 + Math.abs(speedMps) * 6.5, now, 0.03);
      this.engineFilter?.frequency.setTargetAtTime(680 + rpmNorm * 3200 + throttle * 900, now, 0.04);
      this.engineGain.gain.setTargetAtTime(0.08 + rpmNorm * 0.14 + throttle * 0.06, now, 0.04);
      this.rumbleGain?.gain.setTargetAtTime(
        Math.min(0.16, 0.02 + throttle * 0.05 + Math.abs(speedMps) * 0.0022),
        now,
        0.05,
      );
      return;
    }

    // Warm 4-stroke firing frequency (deep V6/V8 purr without harsh high buzz)
    const cylinders = profile === 'car' ? 6 : profile === 'bus' ? 6 : 2;
    const baseHz = Math.max(24, (rpm / 60) * (cylinders / 2) * 0.55 * (boosting ? 1.08 : 1));

    this.osc1.frequency.setTargetAtTime(baseHz * 0.5, now, 0.05);
    this.osc2.frequency.setTargetAtTime(baseHz, now, 0.05);
    this.osc3.frequency.setTargetAtTime(baseHz * 1.5, now, 0.05);
    this.engineFilter?.frequency.setTargetAtTime(140 + rpmNorm * 340 + throttle * 110, now, 0.06);
    this.engineGain.gain.setTargetAtTime(0.06 + rpmNorm * 0.065 + throttle * 0.035, now, 0.07);
    this.rumbleGain?.gain.setTargetAtTime(
      Math.min(0.14, 0.025 + throttle * 0.045 + Math.abs(speedMps) * 0.002 + (boosting ? 0.035 : 0)),
      now,
      0.08,
    );
  }

  private playSynthHorn(ctx: AudioContext, vehicle: EngineProfile): void {
    const freqs =
      vehicle === 'bus' ? [185, 233] : vehicle === 'f1' ? [680, 910] : vehicle === 'car' ? [415, 523] : [580, 720];
    const duration = vehicle === 'bus' ? 0.6 : 0.26;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.085, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    gain.connect(this.sfxBus as GainNode);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = vehicle === 'bus' ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      osc.connect(gain);
      osc.start();
      osc.stop(ctx.currentTime + duration + 0.02);
    }
  }

  private playSynthCrash(ctx: AudioContext, intensity: number, material: CrashMaterial): void {
    const vol = Math.min(0.24, Math.max(0.05, intensity * 0.2));

    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    const startHz = material === 'metal' ? 160 : material === 'stone' ? 95 : 85;
    thudOsc.frequency.setValueAtTime(startHz, ctx.currentTime);
    thudOsc.frequency.exponentialRampToValueAtTime(28, ctx.currentTime + 0.22);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(vol, ctx.currentTime);
    thudGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    thudOsc.connect(thudGain);
    thudGain.connect(this.sfxBus as GainNode);
    thudOsc.start();
    thudOsc.stop(ctx.currentTime + 0.26);

    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = material === 'metal' ? 'bandpass' : 'lowpass';
    filter.frequency.value = material === 'metal' ? 1400 : material === 'stone' ? 420 : 220;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(vol * 0.75, ctx.currentTime);
    nGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.sfxBus as GainNode);
    src.start();
    src.stop(ctx.currentTime + 0.3);
  }

  // -------------------------------------------------------------------------
  // Weather and lifecycle
  // -------------------------------------------------------------------------

  public setMonsoonRain(active: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    if (!this.rainGain) {
      this.rainSource = ctx.createBufferSource();
      this.rainSource.buffer = this.noiseBuffer;
      this.rainSource.loop = true;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1150;
      bandpass.Q.value = 0.6;

      this.rainGain = ctx.createGain();
      this.rainGain.gain.value = 0;

      this.rainSource.connect(bandpass);
      bandpass.connect(this.rainGain);
      this.rainGain.connect(this.sfxBus as GainNode);
      this.rainSource.start();
    }

    this.rainGain.gain.setTargetAtTime(active ? 0.085 : 0, ctx.currentTime, 0.25);
  }

  /** Diagnostics for the debug hook and for verifying a build in a browser. */
  private ensureRealHelicopterAudio(ctx: AudioContext): void {
    if (this.heliRealLoaded || this.heliRealLoading) return;
    this.heliRealLoading = true;
    fetch('/audio/real-helicopter.mp3')
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('heli audio missing'))))
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        if (!this.ctx || this.ctx !== ctx) return;
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.loop = true;
        if (decoded.duration > 2.0) {
          src.loopStart = decoded.duration * 0.22;
          src.loopEnd = decoded.duration * 0.78;
        }
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 320;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus as GainNode);
        src.start(0, src.loopStart || 0);
        this.heliRealSource = src;
        this.heliRealFilter = filter;
        this.heliRealGain = gain;
        this.heliRealLoaded = true;
      })
      .catch(() => {
        this.heliRealLoading = false;
      });
  }

  private ensureRealJetAudio(ctx: AudioContext): void {
    if (this.jetRealLoaded || this.jetRealLoading) return;
    this.jetRealLoading = true;
    fetch('/audio/real-jet.mp3')
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('jet audio missing'))))
      .then((buf) => ctx.decodeAudioData(buf))
      .then((decoded) => {
        if (!this.ctx || this.ctx !== ctx) return;
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.loop = true;
        if (decoded.duration > 2.0) {
          src.loopStart = decoded.duration * 0.22;
          src.loopEnd = decoded.duration * 0.78;
        }
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 450;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus as GainNode);
        src.start(0, src.loopStart || 0);
        this.jetRealSource = src;
        this.jetRealFilter = filter;
        this.jetRealGain = gain;
        this.jetRealLoaded = true;
      })
      .catch(() => {
        this.jetRealLoading = false;
      });
  }

  public updateAircraftSound(
    kind: 'plane' | 'helicopter' | null,
    speedMps: number,
    throttle: number,
    boosting: boolean,
    rotorSpeed: number,
  ): void {
    if (!kind) {
      if (this.airGain && this.ctx) {
        this.airGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      if (this.heliRealGain && this.ctx) {
        this.heliRealGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      if (this.jetRealGain && this.ctx) {
        this.jetRealGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (kind === 'helicopter') {
      if (this.jetRealGain) this.jetRealGain.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
      this.ensureRealHelicopterAudio(ctx);
      if (this.heliRealLoaded && this.heliRealGain && this.heliRealSource) {
        const t = ctx.currentTime;
        const speedNorm = Math.min(1, Math.abs(speedMps) / 65);
        const rate = 0.42 + rotorSpeed * 0.62 + speedNorm * 0.18 + throttle * 0.08 + (boosting ? 0.12 : 0);
        const cutoff = 260 + rotorSpeed * 1650 + speedNorm * 1200 + throttle * 550 + (boosting ? 900 : 0);
        const targetGain = rotorSpeed < 0.02 ? 0 : 0.04 + rotorSpeed * 0.48 + speedNorm * 0.14 + throttle * 0.12;
        this.heliRealSource.playbackRate.setTargetAtTime(rate, t, 0.07);
        this.heliRealFilter?.frequency.setTargetAtTime(cutoff, t, 0.08);
        this.heliRealGain.gain.setTargetAtTime(targetGain, t, 0.07);
        if (this.airGain) {
          this.airGain.gain.setTargetAtTime(0, t, 0.04);
        }
        return;
      }
    } else if (kind === 'plane') {
      if (this.heliRealGain) this.heliRealGain.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
      this.ensureRealJetAudio(ctx);
      if (this.jetRealLoaded && this.jetRealGain && this.jetRealSource) {
        const t = ctx.currentTime;
        const speedNorm = Math.min(1, Math.abs(speedMps) / 110);
        const rate = 0.55 + rotorSpeed * 0.52 + speedNorm * 0.35 + throttle * 0.1 + (boosting ? 0.18 : 0);
        const cutoff = 380 + rotorSpeed * 1800 + speedNorm * 2200 + throttle * 750 + (boosting ? 1400 : 0);
        const targetGain = rotorSpeed < 0.02 ? 0 : 0.05 + rotorSpeed * 0.38 + speedNorm * 0.22 + throttle * 0.14;
        this.jetRealSource.playbackRate.setTargetAtTime(rate, t, 0.07);
        this.jetRealFilter?.frequency.setTargetAtTime(cutoff, t, 0.08);
        this.jetRealGain.gain.setTargetAtTime(targetGain, t, 0.07);
        if (this.airGain) {
          this.airGain.gain.setTargetAtTime(0, t, 0.04);
        }
        return;
      }
    }

    if (!this.airGain) {
      this.airGain = ctx.createGain();
      this.airGain.gain.value = 0;
      this.airFilter = ctx.createBiquadFilter();
      this.airFilter.type = 'lowpass';
      this.airFilter.frequency.value = 600;

      this.airOsc = ctx.createOscillator();
      this.airOsc.type = 'sawtooth';
      this.airOsc.frequency.value = 110;

      this.airSubOsc = ctx.createOscillator();
      this.airSubOsc.type = 'triangle';
      this.airSubOsc.frequency.value = 28;

      this.airOsc.connect(this.airFilter);
      this.airSubOsc.connect(this.airFilter);
      this.airFilter.connect(this.airGain);
      this.airGain.connect(this.sfxBus as GainNode);

      this.airOsc.start();
      this.airSubOsc.start();
    }

    const t = ctx.currentTime;
    const speedNorm = Math.min(1, Math.abs(speedMps) / 90);
    if (kind === 'plane') {
      const freq = 140 + speedNorm * 220 + throttle * 65 + (boosting ? 95 : 0);
      this.airOsc?.frequency.setTargetAtTime(freq, t, 0.05);
      this.airSubOsc?.frequency.setTargetAtTime(freq * 0.5, t, 0.05);
      this.airFilter?.frequency.setTargetAtTime(900 + speedNorm * 1400 + (boosting ? 800 : 0), t, 0.05);
      this.airGain.gain.setTargetAtTime(0.11 + throttle * 0.08 + speedNorm * 0.08, t, 0.06);
    } else {
      // Helicopter blade-slap pulse + turbine hum
      const bladeHz = 11 + rotorSpeed * 14 + throttle * 3;
      this.airSubOsc?.frequency.setTargetAtTime(bladeHz, t, 0.04);
      this.airOsc?.frequency.setTargetAtTime(95 + rotorSpeed * 130, t, 0.05);
      this.airFilter?.frequency.setTargetAtTime(420 + rotorSpeed * 520, t, 0.05);
      this.airGain.gain.setTargetAtTime(0.04 + rotorSpeed * 0.16, t, 0.06);
    }
  }

  public debugState(): Record<string, unknown> {
    return {
      base: AUDIO_BASE,
      contextState: this.ctx?.state ?? 'none',
      samplesLoaded: this.assets.loadedCount,
      samplesExpected: this.assets.expectedCount,
      failures: [...this.assets.failures],
      engineProfile: this.builtProfile,
      engineSampleBacked: this.engineLayers.length > 0,
      bands: this.engineLayers.map((l) => ({
        rpm: l.rpm,
        gain: Number(l.gain.gain.value.toFixed(3)),
        rate: Number(l.source.playbackRate.value.toFixed(3)),
      })),
      rpm: Math.round(this.model.rpm),
      rpmNorm: Number(this.model.rpmNorm.toFixed(3)),
      gear: this.model.gear + 1,
      shiftCut: Number(this.model.shiftCut.toFixed(3)),
      engineBusGain: this.engineBus ? Number(this.engineBus.gain.value.toFixed(3)) : null,
    };
  }

  public dispose(): void {
    try {
      this.teardownEngineLayers();
      this.osc1?.stop();
      this.osc2?.stop();
      this.osc3?.stop();
      this.rumbleSource?.stop();
      this.skidSource?.stop();
      this.windSource?.stop();
      this.nitroSource?.stop();
      this.rainSource?.stop();
      this.airOsc?.stop();
      this.airSubOsc?.stop();
      this.heliRealSource?.stop();
      this.jetRealSource?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors.
    }
    this.ctx = null;
  }
}

function makeNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, sr, sr);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < sr; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}
