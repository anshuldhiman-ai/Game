import * as THREE from 'three';

/**
 * A drifting cumulus layer for the sky.
 *
 * A flat plane of cloud noise is the cheap way to do this, but seen from the
 * ground its horizon is a hard line at infinity. So the geometry is an inverted
 * dome instead, and the texture is projected onto it planarly from above: the
 * dome then behaves exactly like a cloud deck at a fixed altitude, curving down
 * to meet the horizon, with no texture seam anywhere (the only seam a planar
 * projection has is under the camera, and the dome is open there).
 *
 * The texture is generated rather than loaded. It is periodic value-noise so it
 * tiles seamlessly as it scrolls, which an off-the-shelf cloud photo would not.
 *
 * Drawn with `fog: false`: at 240 m the exponential fog would otherwise swallow
 * the layer completely at night, and the clouds are the one thing that should
 * still read against a dark sky.
 */

const TEXTURE_SIZE = 512;
/** Periodic lattice, so the noise wraps exactly at the texture edge. */
const LATTICE = 8;

/** An overcast monsoon deck: darker, flatter and heavier than fair weather. */
const STORM_COLOR = new THREE.Color(0x53585f);
const STORM_SHADOW = new THREE.Color(0x2b2f36);

/**
 * How many texture repeats span the sky, dimensionless.
 *
 * The vertex shader projects along the view ray onto a plane at unit altitude,
 * so `vCloudUv` is the ratio `dir.xz / dir.y` — a pure number, about 0 at the
 * zenith, 1.0 at 45 degrees elevation and 5.2 at the floored horizon. It is NOT
 * a distance in metres, so scaling it by 1/metres is meaningless: at 1/170 the
 * whole visible sky collapses into a 1.6% crop of the texture (at 20 degrees
 * elevation the uv is 0.016, roughly 8 texels of a 512px map stretched across
 * the entire screen) and every cloud averages out to a flat wash. Treating it
 * as repeats is what gives usable cumulus: 1.2 at 45 degrees, 2.1 at 30, 6 at
 * the horizon.
 */
const CLOUD_REPEATS = 1.15;

/**
 * Deterministic value hash on a wrapped integer lattice.
 *
 * Every multiply goes through Math.imul. Plain `*` on these constants exceeds
 * 2^53 and silently loses the low bits, which collapses the hash into a narrow
 * band: measured over a 160x160 grid the fBm then spans 0.00-0.43 and never
 * reaches a 0.5 coverage threshold, so the layer draws absolutely nothing.
 * With Math.imul the same fBm spans 0.00-0.75 with a median of 0.48.
 */
function hash2(ix: number, iy: number): number {
  const x = ((ix % LATTICE) + LATTICE) % LATTICE;
  const y = ((iy % LATTICE) + LATTICE) % LATTICE;
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const a = hash2(x0, y0);
  const b = hash2(x0 + 1, y0);
  const c = hash2(x0, y0 + 1);
  const d = hash2(x0 + 1, y0 + 1);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/**
 * Domain-warped fBm. Warping the sample position by another octave is what
 * turns billowy round blobs into the sheared, wispy shapes real cumulus have;
 * plain fBm reads as grey fog.
 */
function cloudDensity(u: number, v: number): number {
  const wx = valueNoise(u * 3, v * 3) - 0.5;
  const wy = valueNoise(u * 3 + 5.2, v * 3 + 1.3) - 0.5;
  const su = u + wx * 0.18;
  const sv = v + wy * 0.18;

  let sum = 0;
  let amp = 1;
  let freq = LATTICE / 2;
  let norm = 0;
  for (let o = 0; o < 6; o++) {
    sum += valueNoise(su * freq, sv * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function buildTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CloudLayer: 2D canvas context unavailable');
  const img = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);

  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const d = cloudDensity(x / TEXTURE_SIZE, y / TEXTURE_SIZE);
      // Store density in red and a cheap "height" shaping in green, so the
      // shader can light the tops of the puffs differently from the bases.
      const i = (y * TEXTURE_SIZE + x) * 4;
      img.data[i] = Math.round(d * 255);
      img.data[i + 1] = Math.round(THREE.MathUtils.clamp((d - 0.5) * 2 + 0.5, 0, 1) * 255);
      img.data[i + 2] = 0;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  return tex;
}

const VERTEX = /* glsl */ `
  varying vec2 vCloudUv;
  varying vec3 vWorldDir;
  void main() {
    // Project along the view ray onto a plane at unit altitude, which is what a
    // flat cloud deck at some height really looks like: puffs are small
    // overhead and pile up towards the horizon. The denominator is floored so
    // the projection cannot run to infinity at the horizon and smear every
    // cloud into an unreadable vertical streak.
    vec3 dir = normalize(position);
    vCloudUv = dir.xz / max(dir.y, 0.18);
    vWorldDir = dir;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uTime;
  uniform vec2 uWind;
  uniform float uScale;
  uniform float uCoverage;
  uniform float uSoftness;
  uniform float uOpacity;
  uniform vec3 uColor;
  uniform vec3 uShadowColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;

  varying vec2 vCloudUv;
  varying vec3 vWorldDir;

  void main() {
    vec2 uv = vCloudUv * uScale + uWind * uTime;
    vec4 tex = texture2D(uMap, uv);
    float density = tex.r;

    float alpha = smoothstep(uCoverage, uCoverage + uSoftness, density);
    if (alpha <= 0.004) discard;

    // Shading follows how far into a puff the pixel is, so the rim reads as the
    // grey base of the cloud and the core as its sunlit top. This is what makes
    // cumulus visible at all: a pale sky behind a white cloud has almost no
    // contrast, so the silhouette has to come from the underside being darker
    // than the sky, not from the top being brighter.
    //
    // depth is deliberately built from how far density rises ABOVE the
    // coverage cut-off, not from the same range as alpha. Sharing a range
    // means the shading only starts once the pixel is already opaque, so the
    // visible body of every cloud sits at the bright end of the ramp and the
    // dark base is never drawn: measured, the deck then reads as flat white
    // against a flat sky. Thickness from the threshold puts the grey underside
    // exactly where the cloud becomes visible.
    float depth = smoothstep(0.0, uSoftness * 2.6, max(density - uCoverage, 0.0));
    float sunFacing = dot(normalize(vWorldDir), normalize(uSunDir)) * 0.5 + 0.5;

    vec3 lit = mix(uShadowColor, uColor, depth);
    // Silver lining, kept tight: a broad highlight just blows the whole deck to
    // flat white under the midday sun and the shape disappears again.
    lit += uSunColor * pow(sunFacing, 6.0) * depth * 0.45;
    lit += uSunColor * pow(sunFacing, 16.0) * 0.22;

    // Fade out below the horizon so the deck meets the fog rather than
    // ending on a visible edge.
    float horizonFade = smoothstep(-0.02, 0.16, vWorldDir.y);
    gl_FragColor = vec4(lit, alpha * uOpacity * horizonFade);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface CloudLook {
  /** Density cut-off: higher leaves fewer, smaller clouds. */
  coverage: number;
  /** How far the edge of a cloud is feathered. */
  softness: number;
  /** Overall strength of the layer. */
  opacity: number;
  /** Body colour. */
  color: number;
  /** Colour of the underside of a puff. */
  shadowColor: number;
  /** Colour of the sunlit edge. */
  sunColor: number;
  /** Wind offset applied per second, in texture units. */
  wind: [number, number];
}

export const CLOUD_LOOKS: Record<'morning' | 'noon' | 'sunset' | 'night', CloudLook> = {
  morning: {
    coverage: 0.56,
    softness: 0.18,
    opacity: 0.62,
    color: 0xf7ecdd,
    shadowColor: 0x8d97a9,
    sunColor: 0xffd9a8,
    wind: [0.029, 0.008],
  },
  noon: {
    coverage: 0.54,
    softness: 0.16,
    opacity: 0.66,
    color: 0xf4f8ff,
    shadowColor: 0x77839a,
    sunColor: 0xffffff,
    wind: [0.034, 0.010],
  },
  sunset: {
    coverage: 0.58,
    softness: 0.2,
    opacity: 0.7,
    color: 0xffc08a,
    shadowColor: 0x6b4a58,
    sunColor: 0xff9b4d,
    wind: [0.031, 0.009],
  },
  night: {
    coverage: 0.55,
    softness: 0.2,
    opacity: 0.5,
    color: 0x2a3550,
    shadowColor: 0x121a2b,
    sunColor: 0x8fb4e8,
    wind: [0.022, 0.006],
  },
};

export class CloudLayer {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly look: CloudLook;
  private elapsed = 0;
  private stormy = 0;

  constructor(radius = 238) {
    const geometry = new THREE.SphereGeometry(radius, 48, 20, 0, Math.PI * 2, 0, Math.PI * 0.52);
    // Open the bottom so the deck does not close under the player's feet.
    const texture = buildTexture();

    this.look = { ...CLOUD_LOOKS.noon };
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        uTime: { value: 0 },
        uWind: { value: new THREE.Vector2(...this.look.wind) },
        uScale: { value: CLOUD_REPEATS },
        uCoverage: { value: this.look.coverage },
        uSoftness: { value: this.look.softness },
        uOpacity: { value: this.look.opacity },
        uColor: { value: new THREE.Color(this.look.color) },
        uShadowColor: { value: new THREE.Color(this.look.shadowColor) },
        uSunColor: { value: new THREE.Color(this.look.sunColor) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      // Clouds are at 240 m. Exponential fog would erase them entirely at night.
      fog: false,
      toneMapped: true,
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    // After the sky (which is opaque and drawn in the opaque pass), before
    // anything else transparent.
    this.mesh.renderOrder = 1;
    this.mesh.name = 'cloud-layer';
  }

  /** Blend towards a storm deck. 0 = fair weather, 1 = monsoon overcast. */
  public setStormy(amount: number): void {
    this.stormy = THREE.MathUtils.clamp(amount, 0, 1);
  }

  /**
   * Apply a time-of-day palette. `sunDir` is the same vector the Sky shader and
   * the directional light use, so the lit side of a cloud is the side the sun
   * is actually on.
   */
  public setLook(name: keyof typeof CLOUD_LOOKS, sunDir: THREE.Vector3): void {
    Object.assign(this.look, CLOUD_LOOKS[name]);
    const u = this.material.uniforms;
    u.uColor.value.setHex(this.look.color).lerp(STORM_COLOR, this.stormy);
    u.uShadowColor.value.setHex(this.look.shadowColor).lerp(STORM_SHADOW, this.stormy);
    u.uSunColor.value.setHex(this.look.sunColor);
    u.uSunDir.value.copy(sunDir).normalize();
    u.uCoverage.value = THREE.MathUtils.lerp(this.look.coverage, 0.3, this.stormy);
    u.uOpacity.value = THREE.MathUtils.lerp(this.look.opacity, 0.8, this.stormy);
    u.uSoftness.value = this.look.softness;
    u.uWind.value.set(
      THREE.MathUtils.lerp(this.look.wind[0], this.look.wind[0] * 2.4, this.stormy),
      THREE.MathUtils.lerp(this.look.wind[1], this.look.wind[1] * 2.4, this.stormy),
    );
  }

  public update(dt: number): void {
    this.elapsed += dt;
    this.material.uniforms.uTime.value = this.elapsed;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.material.uniforms.uMap.value as THREE.Texture | null)?.dispose();
    this.material.dispose();
  }
}
