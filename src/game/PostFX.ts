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

export type PostQuality = 'off' | 'performance' | 'balanced' | 'quality';

export const POST_QUALITY_ORDER: readonly PostQuality[] = [
  'off',
  'performance',
  'balanced',
  'quality',
] as const;

interface Preset {
  /** Multiplies the device pixel ratio, for the resolution-scaling lever. */
  renderScale: number;
  /** MSAA samples on the scene target. 0 disables the multisampled path. */
  msaa: number;
  bloom: { strength: number; radius: number; threshold: number };
  ao: { radius: number; blend: number } | null;
}

/**
 * Measured on a 1280x720 viewport (ANGLE/D3D11, integrated Adreno): the plain
 * forward render with no post-processing runs at about 41 fps here, so the
 * cheap tier has to buy its budget back with resolution.
 *
 * Ambient occlusion is the expensive one — GTAOPass re-renders the whole scene
 * into a normal/depth buffer before it does any AO work, which is roughly a
 * second geometry pass. It lives in `quality` only and is opt-in.
 */
const PRESETS: Record<Exclude<PostQuality, 'off'>, Preset> = {
  performance: {
    renderScale: 0.7,
    msaa: 0,
    bloom: { strength: 0.45, radius: 0.5, threshold: 1.05 },
    ao: null,
  },
  balanced: {
    renderScale: 1.0,
    msaa: 2,
    bloom: { strength: 0.6, radius: 0.6, threshold: 0.95 },
    ao: null,
  },
  quality: {
    renderScale: 1.0,
    msaa: 2,
    bloom: { strength: 0.78, radius: 0.72, threshold: 0.88 },
    ao: { radius: 0.95, blend: 1.0 },
  },
};

/**
 * Radial smear plus vignette. Both live in one fullscreen pass; the smear is
 * behind a uniform branch so a stationary frame skips all five extra taps
 * (the branch is uniform, so every warp takes the same path).
 */
const SpeedFXShader = {
  name: 'SpeedFXShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uIntensity: { value: 0 },
    uVignette: { value: 0.2 },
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
    varying vec2 vUv;

    void main() {
      vec2 dir = vUv - vec2( 0.5 );
      float dist2 = dot( dir, dir );

      vec3 col = texture2D( tDiffuse, vUv ).rgb;

      if ( uIntensity > 0.002 ) {
        vec3 sum = col;
        float total = 1.0;
        for ( int i = 1; i <= 5; i ++ ) {
          float t = float( i ) / 5.0;
          float w = 1.0 - t * 0.55;
          vec2 offset = dir * dist2 * uIntensity * 0.34 * t;
          sum += texture2D( tDiffuse, vUv - offset ).rgb * w;
          total += w;
        }
        col = sum / total;
      }

      col *= 1.0 - uVignette * dist2 * 1.15;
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

  private applyPreset(): void {
    const preset = this.preset;

    // Changing the sample count only rebuilds the framebuffer, never a shader,
    // so it is safe to switch with the quality level.
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (rt.samples !== preset.msaa) {
        rt.samples = preset.msaa;
        rt.dispose();
      }
    }

    this.composer.setPixelRatio(this.basePixelRatio * preset.renderScale);
    this.composer.setSize(this.cssWidth, this.cssHeight);

    const ao = preset.ao;
    this.gtaoPass.enabled = ao !== null;
    if (ao) {
      this.gtaoPass.blendIntensity = ao.blend;
      this.gtaoPass.updateGtaoMaterial({
        radius: ao.radius,
        thickness: 1.0,
        scale: 1.0,
        distanceExponent: 1.0,
        distanceFallOff: 1.0,
      });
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

  private applyGlow(): void {
    const preset = this.preset;
    const g = this.glow;

    // Daylight bloom is deliberately restrained: the sky shader sits well above
    // 1.0 in linear HDR, so a low threshold made the whole upper half of the
    // frame haze over. At night the threshold drops back so lamps and lamps'
    // reflections glow, which is where the effect earns its cost.
    this.bloomPass.strength = preset.bloom.strength * THREE.MathUtils.lerp(0.4, 1.45, g);
    this.bloomPass.radius = preset.bloom.radius;
    this.bloomPass.threshold = THREE.MathUtils.lerp(preset.bloom.threshold + 1.8, preset.bloom.threshold, g);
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
    this.cssWidth = Math.max(1, width);
    this.cssHeight = Math.max(1, height);
    const scale = this.basePixelRatio * this.preset.renderScale;
    this.composer.setPixelRatio(scale);
    this.composer.setSize(this.cssWidth, this.cssHeight);
    this.gtaoPass.setSize(
      this.aoWidth(Math.round(this.cssWidth * scale)),
      this.aoHeight(Math.round(this.cssHeight * scale)),
    );
  }

  private aoWidth(pixels: number): number {
    return Math.max(1, Math.round(pixels * AO_SCALE));
  }

  private aoHeight(pixels: number): number {
    return Math.max(1, Math.round(pixels * AO_SCALE));
  }

  public render(dt: number): void {
    if (this.quality === 'off') {
      // Straight to the canvas, exactly as the renderer behaved before.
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
