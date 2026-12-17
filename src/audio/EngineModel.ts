/**
 * A small drivetrain model, used only to drive the engine sound.
 *
 * The physics layer deliberately does not simulate a gearbox, so the audio used
 * to fake one by taking `speed % gearSpan`. That gives an rpm sawtooth, but it
 * cannot react to the throttle: lift off and the engine kept screaming.
 *
 * Here rpm is derived from road speed and the selected gear, an upshift drops
 * it, a downshift raises it, and a launch flare lets the engine rev while the
 * car is still stationary. That is what makes the exhaust note read as an
 * engine rather than a tone generator — hearing the revs fall between gears and
 * rise again under load is most of the effect.
 */

export type EngineProfile = 'rickshaw' | 'car' | 'bus' | 'f1';

export interface EngineSpec {
  /** rpm per m/s in each gear, indexed by gear. Set so top gear reaches redline at top speed. */
  rpmPerMps: number[];
  idle: number;
  redline: number;
  /** Extra rpm available at a standstill on full throttle, as a fraction of the rev range. */
  launchFlare: number;
}

export const ENGINE_SPECS: Record<EngineProfile, EngineSpec> = {
  // ~200 km/h, six gears.
  car: { idle: 900, redline: 8200, launchFlare: 0.72, rpmPerMps: [600, 414, 310, 238, 186, 149] },
  // ~80 km/h, four gears.
  bus: { idle: 600, redline: 2700, launchFlare: 0.5, rpmPerMps: [442, 270, 172, 123] },
  // ~50 km/h, four gears, and it has to scream to make any power at all.
  rickshaw: { idle: 1100, redline: 5200, launchFlare: 0.8, rpmPerMps: [1237, 742, 495, 371] },
  // ~345 km/h Formula 1 V6/V10 hybrid: 8 paddle-shift gears screaming to 15,200 RPM.
  f1: { idle: 3800, redline: 15200, launchFlare: 0.78, rpmPerMps: [620, 440, 340, 275, 228, 192, 166, 148] },
};

const UPSHIFT_AT = 0.94;
const DOWNSHIFT_AT = 0.3;

export class EngineModel {
  public profile: EngineProfile | null = null;
  public rpm = 0;
  /** Index into `spec.rpmPerMps`. */
  public gear = 0;
  /** Seconds of torque cut remaining after a shift. */
  public shiftCut = 0;
  /** True for the single frame a shift happened, so the exhaust can bark. */
  public justShifted = false;
  /** Normalised rpm, 0 at idle and 1 at the redline. */
  public rpmNorm = 0;

  private wobblePhase = 0;

  /** Follow the given vehicle. Resets the drivetrain when the class changes. */
  public update(
    dt: number,
    profile: EngineProfile,
    speedMps: number,
    throttle: number,
    boosting: boolean,
  ): void {
    const spec = ENGINE_SPECS[profile];
    if (this.profile !== profile) {
      this.profile = profile;
      this.rpm = spec.idle;
      this.gear = 0;
      this.shiftCut = 0;
    }

    this.justShifted = false;
    if (this.shiftCut > 0) this.shiftCut = Math.max(0, this.shiftCut - dt);

    const absSpeed = Math.abs(speedMps);

    // A little combustion unevenness so a steady cruise is not perfectly flat.
    this.wobblePhase += dt * (7 + this.rpmNorm * 23);

    const geared = spec.idle + absSpeed * spec.rpmPerMps[this.gear];
    const flareWindow = 1 - Math.min(1, absSpeed / 3.5);
    const flare = throttle * spec.launchFlare * flareWindow * (spec.redline - spec.idle);
    const target = Math.min(spec.redline * 1.02, geared + flare + Math.sin(this.wobblePhase) * 12);

    // Revs rise faster than they fall, as in a real engine.
    const tau = target > this.rpm ? 0.1 : 0.17;
    this.rpm += (target - this.rpm) * (1 - Math.exp(-dt / tau));
    this.rpm = Math.max(spec.idle * 0.9, this.rpm);

    if (this.shiftCut === 0) {
      const last = spec.rpmPerMps.length - 1;
      if (this.rpm > spec.redline * UPSHIFT_AT && this.gear < last) {
        this.gear++;
        this.shiftCut = 0.14;
        this.justShifted = true;
      } else if (this.rpm < spec.redline * DOWNSHIFT_AT && this.gear > 0) {
        this.gear--;
        this.shiftCut = 0.1;
      }
    }

    // A shift momentarily unloads the engine, so the note drops in pitch even
    // before the new gear's rpm settles.
    const shiftDrop = this.shiftCut > 0 ? this.shiftCut * 900 : 0;
    // Slightly above 1 at the very top so the highest bed keeps playing when
    // boost pushes the revs past the redline.
    const ceiling = boosting ? 1.06 : 1.02;
    this.rpmNorm = clamp((this.rpm - shiftDrop - spec.idle) / (spec.redline - spec.idle), 0, ceiling);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
