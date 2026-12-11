#!/usr/bin/env node
/**
 * Offline renderer for Mini India 3D's vehicle audio.
 *
 *   node tools/audio/render.mjs
 *
 * Writes 16-bit mono WAV files plus a manifest into `public/audio/`, where the
 * runtime (`src/audio/AudioAssets.ts`) picks them up. Everything here is
 * deterministic: a fixed seed per asset means re-running produces byte-identical
 * files, so the audio can be regenerated in review without churn.
 *
 * Design notes
 * ------------
 * Loops (engine beds, tyre squeal, wind, nitro) are built so that they are
 * *exactly* one period long. Two rules make that true:
 *
 *   1. The engine buffer is an integer number of engine cycles, and every
 *      combustion pulse inside it is placed by construction relative to that
 *      cycle. Nothing is a free-running oscillator, so `pulses[N] === pulses[0]`.
 *   2. Every filter is applied with `circFilter`, which runs the biquad over the
 *      same buffer twice and keeps the second pass. After one pass the filter
 *      state has settled into the steady state for a periodic input, so the
 *      second pass output is periodic too — no seam, no click.
 *
 * Noise cannot be periodic by construction, so `seamlessNoise` crossfades the
 * first ~93 ms of the buffer out of material that sits just past the end. The
 * loop point then falls in the middle of a continuous stretch of noise.
 *
 * One-shots (crashes, horns, exhaust crackle) are ordinary time-domain layers:
 * impact transient, modal body ring, debris, sub thump, a little room.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(HERE, '../../public/audio');
const SRC_DIR = resolve(HERE, 'sources');

const SR = 22050;
const LOOP_SECONDS = 0.78;
const SEAM = 2048;

// ---------------------------------------------------------------------------
// Random
// ---------------------------------------------------------------------------

/** Deterministic PRNG, so a re-render never produces different audio. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Buffers and small helpers
// ---------------------------------------------------------------------------

const f64 = (n) => new Float64Array(n);

function rms(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / x.length);
}

function peak(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > p) p = a;
  }
  return p;
}

function scaleTo(x, target) {
  const p = peak(x);
  if (p > 1e-9) {
    const g = target / p;
    for (let i = 0; i < x.length; i++) x[i] *= g;
  }
  return x;
}

function scaleBy(x, g) {
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

function addInto(dst, src, g = 1) {
  for (let i = 0; i < dst.length; i++) dst[i] += src[i] * g;
  return dst;
}

/** Soft saturation. Memoryless, so a periodic input stays periodic. */
function saturate(x, drive) {
  const norm = 1 / Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) * norm;
  return x;
}

/** Fade the very start and end so a one-shot cannot click. */
function fadeEdges(x, inS = 0.0015, outS = 0.05) {
  const ni = Math.min(x.length, Math.round(inS * SR));
  const no = Math.min(x.length, Math.round(outS * SR));
  for (let i = 0; i < ni; i++) x[i] *= i / ni;
  for (let i = 0; i < no; i++) x[x.length - 1 - i] *= i / no;
  return x;
}

/** White noise whose buffer loops without a seam. */
function seamlessNoise(n, rng, fade = SEAM) {
  const ext = f64(n + fade);
  for (let i = 0; i < ext.length; i++) ext[i] = rng() * 2 - 1;
  const out = f64(n);
  for (let i = 0; i < n; i++) out[i] = ext[i];
  for (let i = 0; i < fade; i++) {
    // Weight runs 1 -> 0, so out[0] is the sample that naturally follows
    // out[n-1]: the loop point sits inside a continuous run of noise.
    const w = 0.5 + 0.5 * Math.cos((Math.PI * i) / fade);
    out[i] = ext[i] * (1 - w) + ext[n + i] * w;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Biquads (RBJ cookbook) and circular filtering
// ---------------------------------------------------------------------------

function bqLowpass(f, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f) / SR;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cw) / 2) / a0,
    b1: (1 - cw) / a0,
    b2: ((1 - cw) / 2) / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function bqHighpass(f, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f) / SR;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cw) / 2) / a0,
    b1: (-(1 + cw)) / a0,
    b2: ((1 + cw) / 2) / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** Constant-0 dB peak gain bandpass: unity at `f`, which is what a formant wants. */
function bqBandpass(f, q) {
  const w = (2 * Math.PI * f) / SR;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquad(x, c, out, state) {
  let z1 = state.z1;
  let z2 = state.z2;
  for (let i = 0; i < x.length; i++) {
    const y = c.b0 * x[i] + z1;
    z1 = c.b1 * x[i] - c.a1 * y + z2;
    z2 = c.b2 * x[i] - c.a2 * y;
    out[i] = y;
  }
  state.z1 = z1;
  state.z2 = z2;
}

/** Filter a periodic buffer. Two passes; the second is the periodic steady state. */
function circFilter(x, c) {
  const scratch = f64(x.length);
  const state = { z1: 0, z2: 0 };
  runBiquad(x, c, scratch, state);
  const out = f64(x.length);
  runBiquad(x, c, out, state);
  return out;
}

function circChain(x, coeffs) {
  let y = x;
  for (const c of coeffs) y = circFilter(y, c);
  return y;
}

/** Parallel resonant bank — the exhaust system's formants. */
function resonatorBank(x, modes) {
  const out = f64(x.length);
  for (const m of modes) {
    const y = circFilter(x, bqBandpass(m.f, m.q));
    const g = m.g;
    for (let i = 0; i < out.length; i++) out[i] += y[i] * g;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Room (Freeverb-style comb + allpass network)
// ---------------------------------------------------------------------------

function room(x, { size = 0.8, damp = 0.4, mix = 0.25 } = {}) {
  const combs = [1116, 1188, 1277, 1356].map((d) => Math.round((d * SR) / 44100));
  const allpasses = [556, 441].map((d) => Math.round((d * SR) / 44100));
  const wet = f64(x.length);

  for (const d of combs) {
    const buf = f64(d);
    let idx = 0;
    let filter = 0;
    for (let i = 0; i < x.length; i++) {
      const y = buf[idx];
      filter = y * (1 - damp) + filter * damp;
      buf[idx] = x[i] + filter * size;
      idx = idx + 1 === d ? 0 : idx + 1;
      wet[i] += y * 0.25;
    }
  }

  for (const d of allpasses) {
    const buf = f64(d);
    let idx = 0;
    for (let i = 0; i < x.length; i++) {
      const stored = buf[idx];
      const y = stored - wet[i];
      buf[idx] = wet[i] + stored * 0.5;
      idx = idx + 1 === d ? 0 : idx + 1;
      wet[i] = y;
    }
  }

  for (let i = 0; i < x.length; i++) x[i] = x[i] * (1 - mix) + wet[i] * mix;
  return x;
}

// ---------------------------------------------------------------------------
// WAV output
// ---------------------------------------------------------------------------

function writeWav(path, data) {
  const n = data.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, data[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  writeFileSync(path, buf);
}

/** Energy at one frequency — used to check the engine tone is actually there. */
function goertzel(x, f) {
  const w = (2 * Math.PI * f) / SR;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const s0 = x[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / x.length;
}

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

/**
 * Formants are the fixed resonances of the exhaust and intake plumbing. They do
 * not move with rpm, which is exactly what makes an engine recognisable: the
 * firing frequency slides underneath a stationary spectral shape.
 */
const ENGINES = {
  car: {
    cylinders: 8,
    fourStroke: true,
    idle: 900,
    redline: 8200,
    hp: 42,
    lp: 5400,
    intake: 0.34,
    mech: 0.1,
    drive: 2.6,
    formants: [
      { f: 180, q: 1.1, g: 0.75 },
      { f: 380, q: 1.9, g: 1.0 },
      { f: 760, q: 2.2, g: 0.85 },
      { f: 1500, q: 2.4, g: 0.6 },
      { f: 2600, q: 2.0, g: 0.42 },
      { f: 4200, q: 1.5, g: 0.24 },
    ],
  },
  bus: {
    cylinders: 6,
    fourStroke: true,
    idle: 600,
    redline: 2700,
    hp: 28,
    lp: 3100,
    intake: 0.2,
    mech: 0.15,
    drive: 2.2,
    formants: [
      { f: 75, q: 0.9, g: 0.9 },
      { f: 160, q: 1.3, g: 1.0 },
      { f: 330, q: 1.7, g: 0.7 },
      { f: 700, q: 1.6, g: 0.45 },
      { f: 1300, q: 1.3, g: 0.22 },
    ],
  },
  rick: {
    cylinders: 1,
    fourStroke: true,
    idle: 1100,
    redline: 5200,
    hp: 190,
    lp: 4300,
    intake: 0.5,
    mech: 0.22,
    drive: 3.2,
    formants: [
      { f: 320, q: 2.4, g: 1.0 },
      { f: 680, q: 2.9, g: 0.85 },
      { f: 1250, q: 2.9, g: 0.7 },
      { f: 2300, q: 2.5, g: 0.5 },
      { f: 3600, q: 2.1, g: 0.3 },
    ],
  },
};

/** Normalised rpm for each rendered bed. Bands are crossfaded at runtime. */
const BAND_CENTRES = [0, 0.3, 0.62, 0.92];

function engineRpm(spec, band) {
  return spec.idle + (spec.redline - spec.idle) * BAND_CENTRES[band];
}

/**
 * One engine bed. The buffer holds an exact integer number of engine cycles, so
 * the combustion pattern repeats perfectly and the loop is seamless.
 */
function renderEngineBed(spec, rpm, rng) {
  const firingHz = (rpm / 60) * (spec.cylinders / (spec.fourStroke ? 2 : 1));
  const cyclePeriod = 1 / firingHz;
  const cycles = Math.max(3, Math.round(LOOP_SECONDS / cyclePeriod));
  const n = Math.round(cycles * cyclePeriod * SR);
  const cycleSamples = n / cycles; // exact: cycles * cycleSamples === n
  const pulseSpacing = cycleSamples / spec.cylinders;

  // Combustion pulse train. Each cylinder gets its own slightly different
  // amplitude — a perfectly even engine sounds synthetic.
  //
  // Pulse length is the thing that decides whether the bed sounds like an engine
  // or like mush. Blowdown lasts a bit longer than the cylinder's share of the
  // cycle, so pulses in a multi-cylinder manifold overlap and sum into a nearly
  // continuous flow rippling at the firing frequency. A single-cylinder
  // rickshaw, though, has a genuinely empty exhaust between power strokes, so
  // the cap at 0.6 of a cycle keeps its putt-putt rhythm intact.
  const pulses = f64(n);
  const shapeLen = Math.max(
    4,
    Math.min(Math.round(pulseSpacing * 1.6), Math.round(cycleSamples * 0.6), Math.round(0.06 * SR)),
  );
  const shape = f64(shapeLen);
  for (let i = 0; i < shapeLen; i++) {
    const t = i / shapeLen;
    shape[i] = t < 0.12 ? t / 0.12 : Math.exp(-(t - 0.12) / 0.3);
  }
  const cylinderAmp = f64(spec.cylinders);
  for (let c = 0; c < spec.cylinders; c++) cylinderAmp[c] = 1 + (rng() - 0.5) * 0.18;

  for (let cyc = 0; cyc < cycles; cyc++) {
    for (let c = 0; c < spec.cylinders; c++) {
      const start = Math.floor(cyc * cycleSamples + c * pulseSpacing);
      const amp = cylinderAmp[c] * (0.9 + rng() * 0.2);
      for (let i = 0; i < shapeLen; i++) {
        pulses[(start + i) % n] += shape[i] * amp;
      }
    }
  }

  // Exhaust: pulse train through the formant bank, then saturated. Saturation is
  // what turns a smooth pulse train into the ragged, harmonic-rich exhaust note.
  let exhaust = resonatorBank(pulses, spec.formants);
  scaleTo(exhaust, 0.3);
  exhaust = saturate(exhaust, spec.drive);
  exhaust = circChain(exhaust, [bqLowpass(spec.lp, 0.7), bqHighpass(spec.hp, 0.7)]);

  // Intake: broadband noise gated by the same combustion events.
  const noise = seamlessNoise(n, rng);
  const gate = f64(n);
  const attack = 1 - Math.exp(-1 / (0.0015 * SR));
  const release = 1 - Math.exp(-1 / (0.004 * SR));
  let env = 0;
  for (let i = 0; i < n; i++) {
    const target = pulses[i];
    env += (target - env) * (target > env ? attack : release);
    gate[i] = env;
  }
  let intake = f64(n);
  for (let i = 0; i < n; i++) intake[i] = noise[i] * gate[i];
  intake = circChain(intake, [bqBandpass(900, 0.8), bqHighpass(400, 0.7)]);

  // Mechanical clatter: valve train and timing chain, high and quiet.
  const mech = circChain(pulses, [bqHighpass(3000, 0.7), bqLowpass(7000, 0.7)]);

  const mix = f64(n);
  addInto(mix, exhaust, 1);
  addInto(mix, intake, spec.intake * 0.5);
  addInto(mix, mech, spec.mech * 0.25);

  // Kill DC (overlapping pulses sum to a big offset at high rpm) and level out.
  let out = circFilter(mix, bqHighpass(26, 0.7));
  out = saturate(out, 1.4);
  scaleTo(out, 0.92);

  return { samples: out, nominalFiringHz: firingHz };
}

/**
 * Exhaust crackle: recorded once per class and fired by the runtime on a
 * lift-off or a gearshift, which is where a real exhaust barks.
 */
function renderOverrun(spec, rng) {
  const n = Math.round(1.0 * SR);
  const out = f64(n);

  // Low burble under everything.
  const burble = seamlessNoise(n, rng, Math.min(SEAM, n >> 3));
  const burbleF = circChain(burble, [bqLowpass(spec.hp * 2.6, 1.2), bqHighpass(spec.hp * 0.5, 0.8)]);
  addInto(out, burbleF, 0.5);

  // Pops: a cluster early on, then a scattering of strays.
  const pops = 9 + Math.floor(rng() * 6);
  for (let p = 0; p < pops; p++) {
    const t = p < pops * 0.6 ? rng() * 0.35 : 0.3 + rng() * 0.6;
    const start = Math.round(t * SR);
    const len = Math.round((0.02 + rng() * 0.04) * SR);
    const burst = f64(len);
    for (let i = 0; i < len; i++) burst[i] = (rng() * 2 - 1) * Math.exp(-i / (0.006 * SR));
    const shaped = circChain(burst, [bqBandpass(320 + rng() * 1600, 1.4), bqHighpass(220, 0.7)]);
    const g = 0.5 + rng() * 0.7;
    for (let i = 0; i < len && start + i < n; i++) out[start + i] += shaped[i] * g;
  }

  room(out, { size: 0.6, damp: 0.5, mix: 0.12 });
  fadeEdges(out, 0.001, 0.12);
  return scaleTo(saturate(out, 1.6), 0.9);
}

// ---------------------------------------------------------------------------
// Tyre squeal, wind, nitro
// ---------------------------------------------------------------------------

/**
 * Tyre squeal is stick-slip: the tread band locks and releases at a rate set by
 * slip speed, and the carcass rings at a few hundred hertz. So it is a pulse
 * train under a resonant band, not filtered noise.
 */
function renderSkid(rng) {
  const slipHz = 470;
  const cycles = Math.round(LOOP_SECONDS * slipHz);
  const n = Math.round((cycles / slipHz) * SR);
  const spacing = n / cycles;

  const pulses = f64(n);
  const shapeLen = Math.round(spacing * 0.7);
  for (let c = 0; c < cycles; c++) {
    const start = Math.floor(c * spacing);
    const jitter = 1 + (rng() - 0.5) * 0.05;
    for (let i = 0; i < shapeLen; i++) {
      const t = i / shapeLen;
      const v = Math.exp(-t * 4) * (1 + 0.4 * Math.sin(t * 9));
      pulses[(start + i) % n] += v * jitter;
    }
  }

  // Carcass resonances plus broadband scrub.
  let ring = resonatorBank(pulses, [
    { f: 470, q: 6, g: 1.0 },
    { f: 940, q: 7, g: 0.6 },
    { f: 1420, q: 8, g: 0.4 },
    { f: 2260, q: 6, g: 0.25 },
  ]);
  scaleTo(ring, 0.4);
  ring = saturate(ring, 2.2);

  const scrub = seamlessNoise(n, rng);
  const scrubF = circChain(scrub, [bqBandpass(2100, 0.9), bqHighpass(600, 0.7)]);

  let out = f64(n);
  addInto(out, ring, 1);
  addInto(out, scrubF, 0.45);

  // Slow graininess so a long slide does not sound like a static tone.
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] *= 0.82 + 0.18 * Math.sin(2 * Math.PI * 6.4 * t + 0.7) * Math.sin(2 * Math.PI * 2.7 * t);
  }

  out = circFilter(out, bqHighpass(320, 0.7));
  return scaleTo(saturate(out, 1.3), 0.88);
}

function renderWind(rng) {
  const n = 16384;
  const noise = seamlessNoise(n, rng);
  let out = circChain(noise, [bqLowpass(950, 0.8), bqHighpass(70, 0.7)]);
  const body = circFilter(noise, bqBandpass(230, 1.1));
  const whistle = circFilter(noise, bqBandpass(2250, 12));
  addInto(out, body, 0.9);
  addInto(out, whistle, 0.16);
  out = circFilter(out, bqLowpass(5200, 0.7));
  return scaleTo(saturate(out, 1.1), 0.85);
}

function renderNitro(rng) {
  const n = 16384;
  const noise = seamlessNoise(n, rng);
  let out = circChain(noise, [bqBandpass(1500, 0.7), bqHighpass(300, 0.7)]);
  const hiss = circFilter(noise, bqHighpass(4200, 0.7));
  const rumble = circFilter(noise, bqLowpass(120, 0.9));
  addInto(out, hiss, 0.55);
  addInto(out, rumble, 0.7);
  return scaleTo(saturate(out, 1.2), 0.85);
}

// ---------------------------------------------------------------------------
// Horns
// ---------------------------------------------------------------------------

const HORNS = {
  // Electric dual-tone: what a hatchback in India actually sounds like.
  car: { freqs: [440, 554], harmonics: 9, dur: 0.5, attack: 0.006, wobble: 22, drive: 3.0, bp: [320, 5200], phase: 'odd' },
  // Air horn on a bus or truck: much lower, growlier, and it hangs.
  bus: { freqs: [233, 311, 155], harmonics: 12, dur: 0.95, attack: 0.02, wobble: 15, drive: 2.4, bp: [110, 3400], phase: 'odd' },
  // Cheap auto-rickshaw buzzer: nasal, thin, short.
  rick: { freqs: [610, 726], harmonics: 11, dur: 0.3, attack: 0.004, wobble: 34, drive: 3.4, bp: [420, 6000], phase: 'odd' },
};

function renderHorn(spec, rng) {
  const n = Math.round(spec.dur * SR);
  const out = f64(n);
  const phases = spec.freqs.map(() => rng() * 6.283);

  for (let v = 0; v < spec.freqs.length; v++) {
    const f0 = spec.freqs[v];
    for (let h = 1; h <= spec.harmonics; h++) {
      if (spec.phase === 'odd' && h % 2 === 0 && h > 2) continue;
      const amp = Math.pow(1 / h, 0.85);
      const ph = phases[v] + h * 0.9;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * spec.wobble * t + v);
        out[i] += Math.sin(2 * Math.PI * f0 * h * vib * t + ph) * amp;
      }
    }
  }

  // Reed/relay attack transient and an amplitude wobble from the diaphragm.
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const attack = t < spec.attack ? t / spec.attack : 1;
    const release = Math.min(1, (spec.dur - t) / 0.05);
    const am = 0.9 + 0.1 * Math.sin(2 * Math.PI * spec.wobble * 0.5 * t);
    out[i] *= attack * Math.max(0, release) * am;
  }

  let y = circChain(out, [bqBandpass(Math.sqrt(spec.bp[0] * spec.bp[1]), 0.5)]);
  y = addInto(y, out, 1.0);
  y = constChain(y, [bqHighpass(spec.bp[0], 0.7), bqLowpass(spec.bp[1], 0.7)]);
  fadeEdges(y, 0.001, 0.04);
  // Level before saturating: driving a full-scale horn just squares it off.
  return scaleTo(saturate(scaleTo(y, 0.5), spec.drive), 0.92);
}

// ---------------------------------------------------------------------------
// Recorded sources
// ---------------------------------------------------------------------------
//
// Two of the runtime assets are real recordings rather than synthesis: the car
// horn (CC0) and the glass shatter (CC BY 4.0). See sources/CREDITS.md. They are
// decoded, cleaned and re-levelled here so `npm run audio` stays the single
// source of truth for public/audio/, and so a re-render cannot silently drop
// the recordings back to the synthesised versions.

const SOURCES = {
  horn: 'horn-car-cc0.wav',
  glass: 'glass-break-ccby.wav',
};

/** Minimal PCM WAV reader: 8/16/24/32-bit int, mono or stereo, downmixed. */
function readWav(path) {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path}: not a RIFF/WAVE file`);
  }
  let pos = 12;
  let fmt = null;
  let raw = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      raw = buf.subarray(body, Math.min(body + size, buf.length));
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !raw) throw new Error(`${path}: missing fmt or data chunk`);
  if (fmt.format !== 1) throw new Error(`${path}: only uncompressed PCM is supported`);

  const bytes = fmt.bits / 8;
  const frames = Math.floor(raw.length / (bytes * fmt.channels));
  const out = f64(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const off = (i * fmt.channels + c) * bytes;
      let v;
      if (fmt.bits === 16) v = raw.readInt16LE(off) / 32768;
      else if (fmt.bits === 24) v = (((raw[off] | (raw[off + 1] << 8) | (raw[off + 2] << 16)) << 8) >> 8) / 8388608;
      else if (fmt.bits === 32) v = raw.readInt32LE(off) / 2147483648;
      else if (fmt.bits === 8) v = (raw[off] - 128) / 128;
      else throw new Error(`${path}: unsupported bit depth ${fmt.bits}`);
      sum += v;
    }
    out[i] = sum / fmt.channels;
  }
  return { samples: out, sampleRate: fmt.sampleRate, seconds: frames / fmt.sampleRate };
}

/**
 * Sample-rate conversion with a windowed-sinc kernel. Linear interpolation is
 * audibly gritty on a bright source like breaking glass, where the energy sits
 * near the new Nyquist.
 */
function resample(x, from, to) {
  if (from === to) return x;
  const ratio = to / from;
  const outLen = Math.round(x.length * ratio);
  const out = f64(outLen);
  const taps = 16;
  const cutoff = Math.min(1, ratio);
  for (let i = 0; i < outLen; i++) {
    const centre = i / ratio;
    const i0 = Math.ceil(centre - taps / 2);
    let acc = 0;
    let norm = 0;
    for (let k = i0; k < i0 + taps; k++) {
      if (k < 0 || k >= x.length) continue;
      const t = centre - k;
      const s = Math.sin(Math.PI * cutoff * t) / (Math.PI * cutoff * t || 1);
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (k - i0 + 0.5)) / taps);
      acc += x[k] * s * w;
      norm += s * w;
    }
    out[i] = norm !== 0 ? acc / norm : 0;
  }
  return out;
}

/** Keep only the passages above a fraction of the recording's own peak level. */
function loudRegions(x, sampleRate, floorFraction = 0.12, minSeconds = 0.05) {
  const win = Math.max(1, Math.round(sampleRate * 0.01));
  const env = [];
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = 0; j < win; j++) s += x[i + j] * x[i + j];
    env.push(Math.sqrt(s / win));
  }
  const loud = Math.max(...env);
  const regions = [];
  let start = -1;
  for (let i = 0; i < env.length; i++) {
    const on = env[i] > loud * floorFraction;
    if (on && start < 0) start = i;
    if ((!on || i === env.length - 1) && start >= 0) {
      const a = (start * win) / sampleRate;
      const b = (Math.min(env.length, i + 1) * win) / sampleRate;
      if (b - a >= minSeconds) regions.push({ start: a, end: b, energy: loud });
      start = -1;
    }
  }
  return regions;
}

function slice(x, from, to) {
  const a = Math.max(0, Math.round(from * SR));
  const b = Math.min(x.length, Math.round(to * SR));
  return x.subarray(a, Math.max(a, b));
}

/**
 * Hold a note to `targetSeconds` by repeating its steady tail. A horn recorded
 * as a 0.26 s stab has to last as long as the player leans on the key, and a
 * real honk is very nearly periodic, so the loop closes cleanly under a
 * crossfade of one wobble period.
 */
function sustainTail(x, targetSeconds, fadeSeconds = 0.03) {
  const target = Math.round(targetSeconds * SR);
  if (x.length >= target) return x.slice(0, target);
  const fade = Math.min(Math.round(fadeSeconds * SR), Math.floor(x.length / 2));
  const body = x.length - fade; // how far each repeat advances
  const repeats = Math.ceil((target - x.length) / body) + 1;
  const out = f64(x.length + repeats * body);
  out.set(x, 0);
  let offset = x.length;
  for (let r = 0; r < repeats; r++) {
    // Crossfade the tail already written against the head of the next repeat,
    // so the join has no step in it.
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      const j = offset - fade + i;
      out[j] = out[j] * (1 - t) + x[i] * t;
    }
    out.set(x.subarray(fade), offset);
    offset += body;
    if (offset >= target) break;
  }
  return out.slice(0, target);
}

/** Read, clean and level a recorded one-shot. Falls back to `null` if absent. */
function loadRecorded(key, { gain = 1, minSeconds = 0.04 } = {}) {
  const path = join(SRC_DIR, SOURCES[key]);
  if (!existsSync(path)) {
    console.warn(`  ! sources/${SOURCES[key]} missing - falling back to synthesis for "${key}"`);
    return null;
  }
  const rec = readWav(path);
  const mono = resample(rec.samples, rec.sampleRate, SR);
  const regions = loudRegions(mono, SR, 0.12, minSeconds);
  if (!regions.length) throw new Error(`${path}: no usable loud passage found`);
  // Longest passage above the noise floor: the horn's second honk, the glass's
  // shatter rather than its tinkling tail.
  const main = regions.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
  return { mono, regions, main, seconds: mono.length / SR };
}

/** Drop the near-silent tail so a decaying one-shot does not pad the file. */
function trimTail(x, floor = 0.004) {
  let end = x.length;
  while (end > 0 && Math.abs(x[end - 1]) < floor) end--;
  return x.slice(0, Math.max(1, end + Math.round(0.02 * SR)));
}

/**
 * Build a horn from the recording. The source holds two short stabs; the longer
 * one becomes the note, held for `dur` and transposed per vehicle class.
 *
 * Transposing by resampling moves the formants with the pitch. That is the
 * wrong move for an engine, where fixed formants are what the ear recognises,
 * but it is the right one here: the recorded horn's reed buzz and attack
 * transient survive, which is the part additive synthesis never got right.
 */
function recordedHorn(rec, { semitones = 0, dur = 0.5 } = {}) {
  // resample(x, from, to) lands at rate `to`, so resampling to SR/pitch and
  // then playing at SR shifts the pitch by `pitch` — i.e. the target rate is
  // SR divided by the pitch multiplier, not multiplied by it.
  const pitch = Math.pow(2, semitones / 12);
  // A little pre-roll so the recorded attack is not clipped off.
  let seg = slice(rec.mono, rec.main.start - 0.008, rec.main.end + 0.03);
  if (pitch !== 1) seg = resample(seg, SR, SR / pitch);
  seg = sustainTail(seg, dur, 0.028);

  const y = f64(seg.length);
  y.set(seg);
  const inN = Math.round(0.002 * SR);
  const outN = Math.round(0.045 * SR);
  for (let i = 0; i < inN && i < y.length; i++) y[i] *= i / inN;
  for (let i = 0; i < outN && i < y.length; i++) y[y.length - 1 - i] *= i / outN;
  // The same gentle saturation the synthesised horn went through, so the level
  // and the edge sit where the rest of the mix expects them.
  return scaleTo(saturate(scaleTo(y, 0.55), 1.6), 0.92);
}

/** Build the glass layer from the recording: shatter plus its tinkling tail. */
function recordedGlass(rec) {
  const y = trimTail(slice(rec.mono, 0, rec.seconds));
  const inN = Math.round(0.0015 * SR);
  for (let i = 0; i < inN && i < y.length; i++) y[i] *= i / inN;
  return scaleTo(y, 0.95);
}

/** Non-circular chain, for one-shots. */
function constChain(x, coeffs) {
  let y = x;
  for (const c of coeffs) {
    const out = f64(x.length);
    runBiquad(y, c, out, { z1: 0, z2: 0 });
    y = out;
  }
  return y;
}

// ---------------------------------------------------------------------------
// Impacts
// ---------------------------------------------------------------------------

// Mode decay is given in seconds, not Q. A fixed Q makes high modes ring for
// milliseconds while low ones ring for a fifth of a second, which collapses the
// tail into a click; a struck panel rings for a comparable time across its range.
const MATERIALS = {
  metal: {
    dur: 1.15,
    modes: { count: 16, fMin: 210, fMax: 5400, tauMin: 0.09, tauMax: 0.42, maxQ: 420, tilt: 0.62 },
    sub: 0.4,
    crack: 1.0,
    debris: 0.5,
    crumple: 0.7,
    room: { size: 0.72, damp: 0.3, mix: 0.24 },
    drive: 1.8,
  },
  stone: {
    dur: 1.2,
    modes: { count: 11, fMin: 55, fMax: 620, tauMin: 0.06, tauMax: 0.28, maxQ: 90, tilt: 0.45 },
    sub: 1.0,
    crack: 0.6,
    debris: 0.8,
    crumple: 0.25,
    room: { size: 0.82, damp: 0.5, mix: 0.32 },
    drive: 1.6,
  },
  soft: {
    dur: 0.6,
    modes: { count: 5, fMin: 42, fMax: 190, tauMin: 0.03, tauMax: 0.09, maxQ: 30, tilt: 0.5 },
    sub: 0.6,
    crack: 0.1,
    debris: 0.08,
    crumple: 0,
    room: { size: 0.5, damp: 0.6, mix: 0.1 },
    drive: 1.3,
  },
};

/** A bank of decaying sinusoids — how a struck panel actually behaves. */
function modalBody(n, spec, rng) {
  const out = f64(n);
  for (let m = 0; m < spec.count; m++) {
    const f = spec.fMin + (spec.fMax - spec.fMin) * Math.pow(rng(), 0.7);
    const tauSec = spec.tauMin + (spec.tauMax - spec.tauMin) * rng();
    const q = Math.min(spec.maxQ, Math.PI * f * tauSec);
    const amp = Math.pow(spec.fMin / f, spec.tilt) * (0.7 + rng() * 0.6);
    const tau = ((q / (Math.PI * f)) * SR) || tauSec * SR;
    const phase = rng() * 6.283;
    const w = (2 * Math.PI * f) / SR;
    for (let i = 0; i < n; i++) {
      const e = Math.exp(-i / tau);
      if (e < 1e-4) break;
      out[i] += Math.sin(w * i + phase) * amp * e;
    }
  }
  return scaleTo(out, 0.5);
}

function renderCrash(kind, rng) {
  const spec = MATERIALS[kind];
  const n = Math.round(spec.dur * SR);
  const out = f64(n);

  // 1. Sub thump — the mass of the impact.
  {
    const tau = 0.0075 * SR;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const f = 140 * Math.exp(-t * 12) + 42;
      phase += (2 * Math.PI * f) / SR;
      out[i] += Math.sin(phase) * Math.exp(-i / tau) * spec.sub;
    }
  }

  // 2. Crack — the contact transient, a few milliseconds of bright noise.
  {
    const len = Math.round(0.025 * SR);
    const burst = f64(len);
    for (let i = 0; i < len; i++) burst[i] = (rng() * 2 - 1) * Math.exp(-i / (0.0035 * SR));
    const shaped = constChain(burst, [bqHighpass(2200, 0.7), bqLowpass(9500, 0.7)]);
    for (let i = 0; i < len; i++) out[i] += shaped[i] * spec.crack;
  }

  // 3. Modal body — the panel or the wall ringing.
  addInto(out, modalBody(n, spec.modes, rng), 1.0);

  // 4. Debris — fragments scattering, thinning out as they settle.
  if (spec.debris > 0) {
    const events = 14 + Math.floor(rng() * 16);
    for (let e = 0; e < events; e++) {
      const t = spec.dur * 0.75 * Math.pow(rng(), 1.7);
      const start = Math.round(t * SR);
      const len = Math.round((0.002 + rng() * 0.006) * SR);
      const burst = f64(len);
      for (let i = 0; i < len; i++) burst[i] = (rng() * 2 - 1) * Math.exp(-i / (0.0012 * SR));
      const shaped = constChain(burst, [bqBandpass(kind === 'stone' ? 900 : 3200, 1.2)]);
      const g = (0.3 + rng() * 0.7) * spec.debris;
      for (let i = 0; i < len && start + i < n; i++) out[start + i] += shaped[i] * g;
    }
  }

  // 5. Crumple — sheet metal folding, a bandpass sliding down in pitch.
  if (spec.crumple > 0) {
    const crunch = f64(n);
    for (let i = 0; i < n; i++) crunch[i] = rng() * 2 - 1;
    const block = 128;
    for (let s = 0; s < n; s += block) {
      const t = s / n;
      const f = 2600 * Math.pow(0.15, t);
      const c = bqBandpass(f, 3.5);
      const out2 = f64(block);
      runBiquad(crunch.subarray(s, Math.min(s + block, n)), c, out2, { z1: 0, z2: 0 });
      const g = 0.5 * Math.exp(-t * 3) * spec.crumple;
      for (let i = 0; i < out2.length && s + i < n; i++) out[s + i] += out2[i] * g;
    }
  }

  room(out, spec.room);
  fadeEdges(out, 0.0008, 0.09);
  return scaleTo(saturate(out, spec.drive), 0.95);
}

/** Glass: what a headlight or a windscreen does to a crash. */
function renderGlass(rng) {
  const n = Math.round(0.95 * SR);
  const out = f64(n);
  const shimmer = { count: 26, fMin: 1400, fMax: 9000, tauMin: 0.12, tauMax: 0.55, maxQ: 1400, tilt: 0.25 };
  addInto(out, modalBody(n, shimmer, rng), 1.0);
  const events = 40 + Math.floor(rng() * 30);
  for (let e = 0; e < events; e++) {
    const start = Math.round(0.6 * SR * Math.pow(rng(), 1.5));
    const len = Math.round(0.004 * SR);
    const burst = f64(len);
    for (let i = 0; i < len; i++) burst[i] = (rng() * 2 - 1) * Math.exp(-i / (0.0008 * SR));
    const shaped = constChain(burst, [bqHighpass(3500, 0.7)]);
    const g = 0.25 + rng() * 0.6;
    for (let i = 0; i < len && start + i < n; i++) out[start + i] += shaped[i] * g;
  }
  room(out, { size: 0.7, damp: 0.3, mix: 0.2 });
  fadeEdges(out, 0.0006, 0.06);
  return scaleTo(saturate(out, 1.5), 0.9);
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

const manifest = { version: 1, sampleRate: SR, files: {} };
const report = [];

function emit(key, file, samples, meta = {}) {
  writeWav(join(OUT_DIR, file), samples);
  manifest.files[key] = {
    file,
    duration: Number((samples.length / SR).toFixed(4)),
    // Loudness is baked in per asset so the runtime can level the rickshaw's
    // impulsive putt-putt against the car's continuous roar.
    rms: Number(rms(samples).toFixed(4)),
    ...meta,
  };
  report.push({
    key,
    file,
    seconds: samples.length / SR,
    kb: (samples.length * 2) / 1024,
    peak: peak(samples),
    rms: rms(samples),
    tail: rms(samples.subarray(samples.length >> 1)),
    tone: meta.firingHz ? goertzel(samples, meta.firingHz) : null,
    base: meta.firingHz ? goertzel(samples, meta.firingHz / 2) : null,
  });
}

mkdirSync(OUT_DIR, { recursive: true });

let seed = 0x51ed270b;
const rng = () => mulberry32(seed++);

for (const [name, spec] of Object.entries(ENGINES)) {
  for (let band = 0; band < BAND_CENTRES.length; band++) {
    const rpm = engineRpm(spec, band);
    const { samples, nominalFiringHz } = renderEngineBed(spec, rpm, rng());
    emit(`engine.${name}.${band}`, `eng-${name}-${band}.wav`, samples, {
      rpm: Math.round(rpm),
      firingHz: Number(nominalFiringHz.toFixed(2)),
      loop: true,
    });
  }
  emit(`overrun.${name}`, `overrun-${name}.wav`, renderOverrun(spec, rng()));
}

emit('skid.0', 'skid.wav', renderSkid(rng()), { loop: true, slipHz: 470 });
emit('wind.0', 'wind.wav', renderWind(rng()), { loop: true });
emit('nitro.0', 'nitro.wav', renderNitro(rng()), { loop: true });

// Recorded sources. Each `rng()` is drawn whether or not the recording is
// present, so a missing source cannot shift the random stream and change every
// other asset.
const recHorn = loadRecorded('horn');
const recGlass = loadRecorded('glass', { minSeconds: 0.02 });

// The recording is a car horn; bus and rickshaw horns are the same reed
// transposed, which is far closer to the real thing than additive synthesis.
const HORN_VOICES = {
  car: { semitones: 0, dur: 0.5 },
  bus: { semitones: -8, dur: 0.95 },
  rick: { semitones: 7, dur: 0.3 },
};

for (const [name, spec] of Object.entries(HORNS)) {
  const seed = rng();
  const recorded = recHorn ? recordedHorn(recHorn, HORN_VOICES[name]) : null;
  emit(
    `horn.${name}`,
    `horn-${name}.wav`,
    recorded ?? renderHorn(spec, seed),
    recorded ? { recorded: true, source: SOURCES.horn } : { recorded: false },
  );
}

for (const kind of ['metal', 'stone', 'soft']) {
  for (let i = 0; i < 3; i++) {
    emit(`crash.${kind}.${i}`, `crash-${kind}-${i}.wav`, renderCrash(kind, rng()));
  }
}
const glassSeed = rng();
const recordedGlassSamples = recGlass ? recordedGlass(recGlass) : null;
emit('glass.0', 'glass.wav', recordedGlassSamples ?? renderGlass(glassSeed), {
  recorded: Boolean(recordedGlassSamples),
  ...(recordedGlassSamples ? { source: SOURCES.glass } : {}),
});

writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Written from the build so the deployed copy cannot drift from what actually
// shipped, and so the CC BY 4.0 credit travels with the asset.
const credited = Object.entries(manifest.files).filter(([, f]) => f.recorded);
writeFileSync(
  join(OUT_DIR, 'CREDITS.txt'),
  [
    'Audio credits',
    '=============',
    '',
    ...credited.map(([key, f]) => `${key}  <-  sources/${f.source}`),
    '',
    'car horn:       15HPanska_Ruttner_Jan  -  CC0 1.0 (public domain)',
    '                https://commons.wikimedia.org/wiki/File:Car_Horn.wav',
    'glass shatter:  Gravity Sound  -  CC BY 4.0 (attribution required)',
    '                https://commons.wikimedia.org/wiki/File:Glass_breaking_3_(Gravity_Sound).wav',
    '',
    'All other audio in this folder is generated from scratch by',
    'tools/audio/render.mjs and carries no third-party rights.',
    '',
  ].join('\n'),
);

// ---------------------------------------------------------------------------
// Report — enough to tell whether the render is sane without listening to it.
// ---------------------------------------------------------------------------

let totalKb = 0;
console.log('key                  file                     sec     kB    peak    rms   tail   tone@f0   tone@f0/2');
for (const r of report) {
  totalKb += r.kb;
  const tone = r.tone === null ? '' : r.tone.toFixed(5).padStart(10);
  const base = r.base === null ? '' : r.base.toFixed(5).padStart(11);
  console.log(
    `${r.key.padEnd(20)} ${r.file.padEnd(24)} ${r.seconds.toFixed(2).padStart(5)} ` +
      `${r.kb.toFixed(0).padStart(5)} ${r.peak.toFixed(3).padStart(7)} ${r.rms.toFixed(3).padStart(6)}` +
      ` ${r.tail.toFixed(3).padStart(5)}${tone}${base}`,
  );
}
console.log(`\n${report.length} files, ${(totalKb / 1024).toFixed(2)} MB total, 16-bit mono @ ${SR} Hz`);
console.log(`written to ${OUT_DIR}`);
