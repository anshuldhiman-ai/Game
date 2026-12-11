import * as THREE from 'three';

/**
 * Monsoon soak-through for the world's opaque surfaces.
 *
 * When the rain starts, real asphalt does three things at once: it darkens,
 * it gets glossy, and it starts mirroring the lights above it. Modelling only
 * the glossiness (a roughness change) reads as plastic, so each profile below
 * drives all three, and the roughness comes down far enough that the wet road
 * actually reflects headlights, brake lights and street lamps instead of just
 * looking shiny.
 *
 * Only scalar uniforms are touched, never `material.needsUpdate`, so a
 * transition between dry and soaked recompiles no shaders and costs a handful
 * of float writes per material.
 */

export type WetProfileName = 'road' | 'stone' | 'grass' | 'paint';

interface WetProfile {
  /** Roughness once fully soaked. */
  roughness: number;
  metalness: number;
  /** Reflections are what sell it, so the environment map is pushed up. */
  envMapIntensity: number;
  /** Multiplier on the base colour: wet surfaces are darker than dry ones. */
  colorScale: number;
}

const PROFILES: Record<WetProfileName, WetProfile> = {
  // Bitumen under standing water: near-mirror, and much darker.
  road: { roughness: 0.14, metalness: 0.08, envMapIntensity: 2.6, colorScale: 0.68 },
  // Kerbs, plinths, marble, sandstone — wet but still clearly stone.
  stone: { roughness: 0.3, metalness: 0.03, envMapIntensity: 1.7, colorScale: 0.78 },
  // Grass darkens a lot but never turns glossy.
  grass: { roughness: 0.72, metalness: 0.0, envMapIntensity: 0.9, colorScale: 0.6 },
  // Painted road markings: glossy, and slightly darkened.
  paint: { roughness: 0.24, metalness: 0.0, envMapIntensity: 1.6, colorScale: 0.84 },
};

/** Tag a material so `WetSurfaces.scan` picks it up. */
export function wetTag<T extends THREE.Material>(material: T, profile: WetProfileName): T {
  material.userData.wet = profile;
  return material;
}

interface WetTarget {
  material: THREE.MeshStandardMaterial;
  profile: WetProfile;
  dryRoughness: number;
  dryMetalness: number;
  dryEnvMapIntensity: number;
  dryColor: THREE.Color;
}

export class WetSurfaces {
  private targets: WetTarget[] = [];
  private seen = new Set<THREE.Material>();
  private wetness = 0;
  private targetWetness = 0;
  /** The wetness last written into the materials, so a settled state costs nothing. */
  private applied = -1;

  public get isWet(): boolean {
    return this.targetWetness > 0;
  }

  /** 0 = bone dry, 1 = fully soaked. Useful for HUD and tests. */
  public get amount(): number {
    return this.wetness;
  }

  public get surfaceCount(): number {
    return this.targets.length;
  }

  /**
   * Collect every tagged material under `root`. Safe to call more than once and
   * safe to call after the world has already been soaked.
   */
  public scan(root: THREE.Object3D): number {
    let added = 0;
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh !== true) return;
      const material = (obj as THREE.Mesh).material;
      const list = Array.isArray(material) ? material : [material];
      for (const mat of list) {
        if (!mat || this.seen.has(mat)) continue;
        const name = mat.userData?.wet as WetProfileName | undefined;
        if (!name || !(name in PROFILES)) continue;
        const std = mat as THREE.MeshStandardMaterial;
        // MeshStandardMaterial and its subclass MeshPhysicalMaterial only.
        if (typeof std.roughness !== 'number' || !std.color) continue;

        this.seen.add(mat);
        this.targets.push({
          material: std,
          profile: PROFILES[name],
          dryRoughness: std.roughness,
          dryMetalness: typeof std.metalness === 'number' ? std.metalness : 0,
          dryEnvMapIntensity: typeof std.envMapIntensity === 'number' ? std.envMapIntensity : 1,
          dryColor: std.color.clone(),
        });
        added++;
      }
    });

    // Newly scanned surfaces still need the current state applied to them.
    if (added > 0) this.applied = -1;
    return added;
  }

  public setWet(active: boolean): void {
    this.targetWetness = active ? 1 : 0;
  }

  public update(dt: number): void {
    if (this.wetness === this.targetWetness && this.applied === this.wetness) return;

    // Soaks through faster than it dries, which is how a road actually behaves.
    const rate = this.targetWetness > this.wetness ? 0.9 : 0.5;
    this.wetness += (this.targetWetness - this.wetness) * (1 - Math.exp(-rate * dt));
    if (Math.abs(this.wetness - this.targetWetness) < 0.002) this.wetness = this.targetWetness;

    this.apply(this.wetness);
    this.applied = this.wetness;
  }

  private apply(t: number): void {
    for (const target of this.targets) {
      const { material: m, profile: p } = target;
      m.roughness = THREE.MathUtils.lerp(target.dryRoughness, p.roughness, t);
      m.metalness = THREE.MathUtils.lerp(target.dryMetalness, p.metalness, t);
      m.envMapIntensity = THREE.MathUtils.lerp(target.dryEnvMapIntensity, p.envMapIntensity, t);
      m.color.copy(target.dryColor).multiplyScalar(THREE.MathUtils.lerp(1, p.colorScale, t));
    }
  }
}
