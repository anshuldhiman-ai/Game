export type CrashMaterial = 'metal' | 'stone' | 'soft';

export class SoundManager {
  private ctx: AudioContext | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private osc3: OscillatorNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private noiseGain: GainNode | null = null;
  private skidSource: AudioBufferSourceNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private lastHornAt = 0;
  private noiseBuffer: AudioBuffer | null = null;
  private rainSource: AudioBufferSourceNode | null = null;
  private rainGain: GainNode | null = null;

  private ensureContext(): AudioContext | null {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.noiseBuffer && this.ctx) {
      const sr = this.ctx.sampleRate;
      const buf = this.ctx.createBuffer(1, sr, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < sr; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public updateEngine(
    vehicle: 'rickshaw' | 'car' | 'bus' | null,
    speedMps: number,
    isBoosting = false,
    lateralSpeed = 0,
    isGrounded = true,
  ): void {
    if (!vehicle) {
      if (this.engineGain && this.ctx) {
        this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      if (this.noiseGain && this.ctx) {
        this.noiseGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      if (this.skidGain && this.ctx) {
        this.skidGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.06);
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.osc1 || !this.osc2 || !this.osc3 || !this.engineGain || !this.engineFilter) {
      this.engineFilter = ctx.createBiquadFilter();
      this.engineFilter.type = 'lowpass';
      this.engineFilter.Q.value = 2.4;
      this.engineFilter.frequency.value = 240;

      this.engineGain = ctx.createGain();
      this.engineGain.gain.value = 0;

      this.osc1 = ctx.createOscillator();
      this.osc1.type = 'triangle';
      const g1 = ctx.createGain();
      g1.gain.value = 0.65;
      this.osc1.connect(g1);
      g1.connect(this.engineFilter);

      this.osc2 = ctx.createOscillator();
      this.osc2.type = 'sawtooth';
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      this.osc2.connect(g2);
      g2.connect(this.engineFilter);

      this.osc3 = ctx.createOscillator();
      this.osc3.type = 'sawtooth';
      const g3 = ctx.createGain();
      g3.gain.value = 0.14;
      this.osc3.connect(g3);
      g3.connect(this.engineFilter);

      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(ctx.destination);

      this.osc1.start();
      this.osc2.start();
      this.osc3.start();

      // Exhaust & tire-road air rumble
      if (this.noiseBuffer) {
        this.noiseSource = ctx.createBufferSource();
        this.noiseSource.buffer = this.noiseBuffer;
        this.noiseSource.loop = true;
        const rumbleFilter = ctx.createBiquadFilter();
        rumbleFilter.type = 'bandpass';
        rumbleFilter.frequency.value = 140;
        rumbleFilter.Q.value = 1.2;
        this.noiseGain = ctx.createGain();
        this.noiseGain.gain.value = 0;
        this.noiseSource.connect(rumbleFilter);
        rumbleFilter.connect(this.noiseGain);
        this.noiseGain.connect(ctx.destination);
        this.noiseSource.start();

        // Real tire drift screech layer
        this.skidSource = ctx.createBufferSource();
        this.skidSource.buffer = this.noiseBuffer;
        this.skidSource.loop = true;
        this.skidFilter = ctx.createBiquadFilter();
        this.skidFilter.type = 'bandpass';
        this.skidFilter.frequency.value = 1850;
        this.skidFilter.Q.value = 4.2;
        this.skidGain = ctx.createGain();
        this.skidGain.gain.value = 0;
        this.skidSource.connect(this.skidFilter);
        this.skidFilter.connect(this.skidGain);
        this.skidGain.connect(ctx.destination);
        this.skidSource.start();
      }
    }

    // Simulated 5-speed automatic transmission RPM curve
    const absSpeed = Math.abs(speedMps);
    const gearSpan = vehicle === 'bus' ? 6.0 : vehicle === 'rickshaw' ? 5.2 : 8.5;
    const gearProgress = (absSpeed % gearSpan) / gearSpan;
    const rpmNorm = Math.min(1, 0.22 + gearProgress * 0.65 + (absSpeed / 44) * 0.35);

    const idleHz = vehicle === 'bus' ? 32 : vehicle === 'rickshaw' ? 46 : 42;
    const maxHz = vehicle === 'bus' ? 92 : vehicle === 'rickshaw' ? 128 : 155;
    const baseHz = (idleHz + (maxHz - idleHz) * rpmNorm) * (isBoosting ? 1.22 : 1.0);

    this.osc1.frequency.setTargetAtTime(baseHz, ctx.currentTime, 0.05);
    this.osc2.frequency.setTargetAtTime(baseHz * 2.0, ctx.currentTime, 0.05);
    this.osc3.frequency.setTargetAtTime(baseHz * 3.01, ctx.currentTime, 0.05);

    const cutoff = 180 + rpmNorm * 620 + (isBoosting ? 240 : 0);
    this.engineFilter.frequency.setTargetAtTime(cutoff, ctx.currentTime, 0.06);

    const targetGain = Math.min(0.085, 0.018 + rpmNorm * 0.045 + (isBoosting ? 0.015 : 0));
    this.engineGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.07);

    if (this.noiseGain) {
      const rumbleVol = Math.min(0.11, 0.014 + absSpeed * 0.0018 + (isBoosting ? 0.035 : 0));
      this.noiseGain.gain.setTargetAtTime(rumbleVol, ctx.currentTime, 0.08);
    }

    if (this.skidGain && this.skidFilter) {
      const slip = isGrounded ? Math.abs(lateralSpeed) : 0;
      const skidIntensity = slip > 2.8 ? Math.min(1, (slip - 2.8) / 8.5) : 0;
      this.skidFilter.frequency.setTargetAtTime(1650 + skidIntensity * 650, ctx.currentTime, 0.06);
      this.skidGain.gain.setTargetAtTime(skidIntensity * 0.095, ctx.currentTime, 0.05);
    }
  }

  public playHorn(vehicle: 'rickshaw' | 'car' | 'bus' | null): void {
    const now = performance.now();
    if (now - this.lastHornAt < 220) return;
    this.lastHornAt = now;

    const ctx = this.ensureContext();
    if (!ctx) return;

    const freqs =
      vehicle === 'bus' ? [185, 233] : vehicle === 'car' ? [415, 523] : [580, 720];
    const duration = vehicle === 'bus' ? 0.45 : 0.22;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.085, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    gain.connect(ctx.destination);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = vehicle === 'bus' ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      osc.connect(gain);
      osc.start();
      osc.stop(ctx.currentTime + duration + 0.02);
    }
  }

  public playCrash(intensity: number, material: CrashMaterial = 'stone'): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const vol = Math.min(0.24, Math.max(0.05, intensity * 0.2));

    // Low body thud
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    const startHz = material === 'metal' ? 160 : material === 'stone' ? 95 : 85;
    thudOsc.frequency.setValueAtTime(startHz, ctx.currentTime);
    thudOsc.frequency.exponentialRampToValueAtTime(28, ctx.currentTime + 0.22);

    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(vol, ctx.currentTime);
    thudGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    thudOsc.connect(thudGain);
    thudGain.connect(ctx.destination);
    thudOsc.start();
    thudOsc.stop(ctx.currentTime + 0.26);

    // Debris / metallic crunch noise burst
    if (this.noiseBuffer) {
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
      nGain.connect(ctx.destination);
      src.start();
      src.stop(ctx.currentTime + 0.3);
    }

    // Metallic clang overtone for vehicle/pole hits
    if (material === 'metal') {
      const clang = ctx.createOscillator();
      clang.type = 'triangle';
      clang.frequency.setValueAtTime(480 + Math.random() * 140, ctx.currentTime);
      clang.frequency.exponentialRampToValueAtTime(210, ctx.currentTime + 0.18);
      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(vol * 0.4, ctx.currentTime);
      cGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
      clang.connect(cGain);
      cGain.connect(ctx.destination);
      clang.start();
      clang.stop(ctx.currentTime + 0.22);
    }
  }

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
      this.rainGain.connect(ctx.destination);
      this.rainSource.start();
    }

    const now = ctx.currentTime;
    this.rainGain.gain.setTargetAtTime(active ? 0.085 : 0, now, 0.25);
  }

  public dispose(): void {
    try {
      this.osc1?.stop();
      this.osc2?.stop();
      this.osc3?.stop();
      this.noiseSource?.stop();
      this.skidSource?.stop();
      this.rainSource?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
  }
}
