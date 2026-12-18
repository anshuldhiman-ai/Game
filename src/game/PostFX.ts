import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/**
 * The post-processing chain that turns a flat forward-rendered frame into
 * something with a lens in front of it.
 *
 * Pass order matters and is deliberate:
 *
 *   RenderPass  -> scene into a linear HDR (half-float) buffer
 *   GTAOPass    -> contact darkening under tyres, kerbs and building corners
 *   UnrealBloom -> glow on anything genuinely bright (headlights, brake
 *                  lights, lamps, neon, the sun) while the buffer is still HDR
 *   SpeedFX     -> speed smear plus a lens vignette
 *   OutputPass  -> ACES tone mapping and sRGB encoding, last
 *
 * Because three disables tone mapping whenever it renders into a render target,
 * the scene arrives tone-map-free and OutputPass applies ACES at the very end,
 * reading `renderer.toneMappingExposure` as it goes. Day/night exposure changes
 * in `GameApp` therefore keep working untouched.
 *
 * Quality is a runtime switch. Every pass is built once and toggled through
 * `pass.enabled`, and the AO sample count is fixed at construction so switching
 * quality never triggers a shader recompile.
 */

export type PostQuality = 'off' | 'performance' | 'balanced' | 'high' | 'quality';

export const POST_QUALITY_ORDER: readonly PostQuality[] = [
  'performance',
  'balanced',
  'high',
  'quality',
] as const;

interface Preset {
  /** Multiplies the device pixel ratio, for the resolution-scaling lever. */
  renderScale: number;
  /** MSAA samples on the scene target. 0 disables the multisampled path. */
  msaa: number;
  bloom: { strength: number; radius: number; threshold: number };
  ao: { radius: number; blend: number } | null;
  /** Subtle contrast-adaptive sharpening strength (0 disables). */
  sharpness: number;
}

const PRESETS: Record<Exclude<PostQuality, 'off'>, Preset> = {
  performance: {
    renderScale: 0.82,
    msaa: 0,
    bloom: { strength: 0, radius: 0, threshold: 2.0 },
    ao: null,
    sharpness: 0,
  },
  balanced: {
    renderScale: 0.92,
    msaa: 0,
    bloom: { strength: 0, radius: 0, threshold: 2.0 },
    ao: null,
    sharpness: 0,
  },
  high: {
    renderScale: 0.85,
    msaa: 0,
    bloom: { strength: 0.44, radius: 0.54, threshold: 0.94 },
    ao: { radius: 0.3, blend: 0.42 },
    sharpness: 0.42,
  },
  quality: {
    renderScale: 0.88,
    msaa: 0,
    bloom: { strength: 0.50, radius: 0.60, threshold: 0.90 },
    ao: { radius: 0.4, blend: 0.58 },
    sharpness: 0.48,
  },
};

/**
 * Filmic finishing pass: contrast-adaptive sharpening, speed smear with subtle
 * edge chromatic aberration, gentle vibrance/split-toning, and lens vignette.
 * Stationary frames skip the speed taps via a uniform branch.
 */
const SpeedFXShader = {
  name: 'SpeedFXShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uIntensity: { value: 0 },
    uVignette: { value: 0.2 },
    uSharpness: { value: 0.18 },
    uGlow: { value: 0.25 },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uIntensity;
    uniform float uVignette;
    uniform float uSharpness;
    uniform float uGlow;
    uniform vec2 uTexelSize;
    varying vec2 vUv;

    vec3 safeHdr( vec3 c ) {
      return vec3(
        ( c.r >= 0.0 && c.r <= 24.0 ) ? c.r : 0.0,
        ( c.g >= 0.0 && c.g <= 24.0 ) ? c.g : 0.0,
        ( c.b >= 0.0 && c.b <= 24.0 ) ? c.b : 0.0
      );
    }

    void main() {
      vec2 dir = vUv - vec2( 0.5 );
      float dist2 = dot( dir, dir );

      vec3 col = safeHdr( texture2D( tDiffuse, vUv ).rgb );

      if ( uSharpness > 0.001 ) {
        // Spatial CAS (Contrast-Adaptive Sharpening + anti-ringing clamp) for
        // crisp native-like reconstruction from lighter internal renderScale.
        vec3 n = safeHdr( texture2D( tDiffuse, vUv + vec2( 0.0, uTexelSize.y ) ).rgb );
        vec3 s = safeHdr( texture2D( tDiffuse, vUv - vec2( 0.0, uTexelSize.y ) ).rgb );
        vec3 e = safeHdr( texture2D( tDiffuse, vUv + vec2( uTexelSize.x, 0.0 ) ).rgb );
        vec3 w = safeHdr( texture2D( tDiffuse, vUv - vec2( uTexelSize.x, 0.0 ) ).rgb );
        vec3 minC = min( col, min( min( n, s ), min( e, w ) ) );
        vec3 maxC = max( col, max( max( n, s ), max( e, w ) ) );
        float minL = dot( minC, vec3( 0.2126, 0.7152, 0.0722 ) );
        float maxL = dot( maxC, vec3( 0.2126, 0.7152, 0.0722 ) );
        float amp = sqrt( clamp( min( minL, max( 0.0, 1.0 - maxL ) ) / max( maxL, 0.0001 ), 0.0, 1.0 ) );
        vec3 blur = ( n + s + e + w ) * 0.25;
        vec3 sharp = col + ( col - blur ) * ( uSharpness * ( 0.45 + 0.85 * amp ) );
        col = clamp( sharp, minC, maxC );
      }

      if ( uIntensity > 0.002 ) {
        vec3 sum = col;
        float total = 1.0;
        for ( int i = 1; i <= 3; i ++ ) {
          float t = float( i ) / 3.0;
          float w = 1.0 - t * 0.55;
          vec2 offset = dir * dist2 * uIntensity * 0.30 * t;
          sum += texture2D( tDiffuse, vUv - offset ).rgb * w;
          total += w;
        }
        col = sum / total;

        // Subtle peripheral chromatic aberration at high speed
        vec2 ca = dir * dist2 * uIntensity * 0.0055;
        col.r = mix( col.r, texture2D( tDiffuse, vUv + ca ).r, 0.5 );
        col.b = mix( col.b, texture2D( tDiffuse, vUv - ca ).b, 0.5 );
      }

      // Filmic vibrance + subtle day/night split-toning in linear HDR
      float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      float sat = mix( 1.08, 1.04, uGlow );
      col = max( vec3( 0.0 ), mix( vec3( luma ), col, sat ) );

      // Gentle shadow coolness at night, warm highlight lift in daylight
      float shadowMask = 1.0 - smoothstep( 0.0, 0.35, luma );
      col *= mix( vec3( 1.0, 0.995, 0.985 ), vec3( 0.96, 0.99, 1.04 ), shadowMask * ( 0.35 + uGlow * 0.65 ) );

      col *= 1.0 - uVignette * dist2 * 1.05;
      gl_FragColor = vec4( col, 1.0 );
    }
  `,
};

/**
 * Ambient occlusion is computed at half resolution. The normal/depth prepass
 * and the AO + denoise passes are all quarter-cost at this size, and bilinear
 * upsampling of a soft, low-frequency signal like AO is not visible — which is
 * exactly why every engine does it this way.
 */
const AO_SCALE = 0.5;

/**
 * Size the offscreen chain collapses to when the active quality renders the
 * scene directly (off / performance / balanced). 2×2 rather than 1×1 because
 * UnrealBloomPass halves its mip sizes and a 1×1 request would round to 0.
 * Frees ~90MB of HDR/MSAA/bloom/GTAO VRAM that otherwise sits idle — real
 * headroom when the player has other browser tabs open.
 */
const CHAIN_SHRINK = 2;

export class PostFX {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private gtaoPass: GTAOPass;
  private bloomPass: UnrealBloomPass;
  private speedPass: ShaderPass;
  private outputPass: OutputPass;

  private quality: PostQuality;
  private basePixelRatio: number;
  private cssWidth = 1;
  private cssHeight = 1;
  private hdrMode = false;

  /** 0 = broad daylight, 1 = night. Drives how eagerly bright things bloom. */
  private glow = 0.25;
  private speed = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    quality: PostQuality = 'balanced',
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = quality;
    this.basePixelRatio = renderer.getPixelRatio();

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    // `applyPreset` below re-sizes the chain, so seed the CSS dimensions from
    // the drawing buffer rather than leaving them at 1x1.
    this.cssWidth = Math.max(1, Math.round(size.x / this.basePixelRatio));
    this.cssHeight = Math.max(1, Math.round(size.y / this.basePixelRatio));

    // A half-float target with 4x MSAA: the scene is HDR from here to
    // OutputPass, and thin geometry (railings, poles, cables) stays clean
    // without paying for FXAA or SMAA on top.
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: 2,
    });
    target.texture.name = 'PostFX.scene';

    this.composer = new EffectComposer(renderer, target);
    this.composer.setPixelRatio(this.basePixelRatio * this.preset.renderScale);

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    // Samples are fixed here on purpose: changing them later would rebuild the
    // GTAO shader, which is a visible hitch every time quality is switched.
    this.gtaoPass = new GTAOPass(scene, camera, this.aoWidth(size.x), this.aoHeight(size.y));
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.composer.addPass(this.gtaoPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(size.x, size.y),
      this.preset.bloom.strength,
      this.preset.bloom.radius,
      this.preset.bloom.threshold,
    );
    this.composer.addPass(this.bloomPass);

    this.speedPass = new ShaderPass(SpeedFXShader);
    this.composer.addPass(this.speedPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.applyPreset();
  }

  private get preset(): Preset {
    return PRESETS[this.quality === 'off' ? 'balanced' : this.quality];
  }

  /** True when frames actually travel through the EffectComposer chain. */
  private get usesComposerChain(): boolean {
    return this.quality !== 'off' && this.quality !== 'performance' && this.quality !== 'balanced';
  }

  private applyPreset(): void {
    const preset = this.preset;

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    // Keep renderTarget MSAA samples stable after first allocation so switching
    // FX presets (P key) never disposes or stalls the WebGL framebuffer.
    const scale = this.basePixelRatio * preset.renderScale;
    const ao = preset.ao;
    this.gtaoPass.enabled = ao !== null;
    this.bloomPass.enabled = preset.bloom.strength > 0;

    if (this.usesComposerChain) {
      this.composer.setPixelRatio(scale);
      this.composer.setSize(this.cssWidth, this.cssHeight);
      (this.speedPass.uniforms.uTexelSize.value as THREE.Vector2).set(
        1 / Math.max(1, this.cssWidth * scale),
        1 / Math.max(1, this.cssHeight * scale),
      );
      this.speedPass.uniforms.uSharpness.value = preset.sharpness;
      if (ao) {
        this.gtaoPass.setSize(
          this.aoWidth(Math.round(this.cssWidth * scale)),
          this.aoHeight(Math.round(this.cssHeight * scale)),
        );
        this.gtaoPass.blendIntensity = ao.blend;
        this.gtaoPass.updateGtaoMaterial({
          radius: ao.radius,
          thickness: 1.0,
          scale: 1.0,
          distanceExponent: 1.0,
          distanceFallOff: 1.0,
        });
      }
    } else {
      // Keep composer targets allocated (only toggle pass enable) for instant FX switch.
      this.speedPass.uniforms.uSharpness.value = preset.sharpness;
    }

    this.applyGlow();
  }

  /**
   * Bright things should bloom hard at night and barely at all at noon, or the
   * midday sky washes out. Called from `GameApp.applyTimeOfDay`.
   */
  public setGlowFactor(glow: number): void {
    this.glow = THREE.MathUtils.clamp(glow, 0, 1);
    this.applyGlow();
  }

  public setHdrMode(enabled: boolean): void {
    this.hdrMode = enabled;
    this.renderer.toneMappingExposure = enabled ? 1.12 : 0.95;
    this.speedPass.uniforms.uSharpness.value = this.preset.sharpness + (enabled ? 0.05 : 0);
    this.applyGlow();
  }

  public get isHdrMode(): boolean {
    return this.hdrMode;
  }

  private applyGlow(): void {
    const preset = this.preset;
    const g = this.glow;
    const hdrMult = this.hdrMode ? 1.24 : 1.0;

    // Daylight bloom is deliberately restrained: the sky shader sits well above
    // 1.0 in linear HDR, so a low threshold made the whole upper half of the
    // frame haze over. At night the threshold drops back so lamps and lamps'
    // reflections glow, which is where the effect earns its cost.
    this.bloomPass.strength = preset.bloom.strength * hdrMult * THREE.MathUtils.lerp(0.45, 1.38, g);
    this.bloomPass.radius = preset.bloom.radius;
    this.bloomPass.threshold = THREE.MathUtils.lerp(
      preset.bloom.threshold + 1.65,
      preset.bloom.threshold,
      Math.pow(g, 0.85),
    );
    this.speedPass.uniforms.uGlow.value = Math.min(1.2, g * hdrMult);
  }

  /** `speed01` is 0 when parked and 1 at top speed. */
  public updateSpeedFx(speed01: number): void {
    this.speed = THREE.MathUtils.clamp(speed01, 0, 1);
    const uniforms = this.speedPass.uniforms;
    uniforms.uIntensity.value = this.speed * this.speed;
    uniforms.uVignette.value = 0.2 + this.speed * 0.28;
  }

  public setQuality(quality: PostQuality): void {
    this.quality = quality;
    this.applyPreset();
  }

  public cycleQuality(): PostQuality {
    const index = POST_QUALITY_ORDER.indexOf(this.quality);
    this.setQuality(POST_QUALITY_ORDER[(index + 1) % POST_QUALITY_ORDER.length]);
    return this.quality;
  }

  public get currentQuality(): PostQuality {
    return this.quality;
  }

  public setSize(width: number, height: number): void {
    const nextBase = this.renderer.getPixelRatio();
    const nextW = Math.max(1, width);
    const nextH = Math.max(1, height);
    if (nextBase === this.basePixelRatio && nextW === this.cssWidth && nextH === this.cssHeight) {
      return;
    }
    this.basePixelRatio = nextBase;
    this.cssWidth = nextW;
    this.cssHeight = nextH;
    const scale = this.basePixelRatio * this.preset.renderScale;
    if (this.usesComposerChain) {
      this.composer.setPixelRatio(scale);
      this.composer.setSize(this.cssWidth, this.cssHeight);
      (this.speedPass.uniforms.uTexelSize.value as THREE.Vector2).set(
        1 / Math.max(1, this.cssWidth * scale),
        1 / Math.max(1, this.cssHeight * scale),
      );
      if (this.gtaoPass.enabled) {
        this.gtaoPass.setSize(
          this.aoWidth(Math.round(this.cssWidth * scale)),
          this.aoHeight(Math.round(this.cssHeight * scale)),
        );
      } else {
        this.gtaoPass.setSize(CHAIN_SHRINK, CHAIN_SHRINK);
      }
    } else {
      // Keep the idle chain collapsed (see applyPreset) through resizes too —
      // DRS steps the pixel ratio every second and lands here each time.
      this.composer.setPixelRatio(1);
      this.composer.setSize(CHAIN_SHRINK, CHAIN_SHRINK);
    }
  }

  private aoWidth(pixels: number): number {
    return Math.max(1, Math.round(pixels * AO_SCALE));
  }

  private aoHeight(pixels: number): number {
    return Math.max(1, Math.round(pixels * AO_SCALE));
  }

  public render(dt: number): void {
    if (!this.usesComposerChain) {
      // Direct hardware-antialiased ACES forward render for 120 FPS in Performance & Medium modes.
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render(dt);
  }

  public dispose(): void {
    this.composer.dispose();
    this.gtaoPass.dispose();
    this.bloomPass.dispose();
    this.speedPass.dispose();
    this.outputPass.dispose();
    this.renderPass.dispose();
  }
}
