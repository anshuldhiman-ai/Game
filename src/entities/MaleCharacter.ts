import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { getGltfLoader } from './vehicle/VehicleBuilders';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { InputState } from '../types';

/** Arcade sprint: 100 km/h on foot (latched with a single Shift press). */
const SPRINT_SPEED = 100 / 3.6;

/**
 * The shared character GLB is fetched once and cloned per instance
 * (SkeletonUtils.clone gives each player their own skeleton) so ten
 * remotes cost one download, not ten.
 *
 * The file is meshopt-compressed (8.6 MB → 2.1 MB), so the loader needs
 * MeshoptDecoder or it rejects the stream and we fall back to procedural.
 */
let characterGlbPromise: Promise<{ scene: THREE.Group; clips: THREE.AnimationClip[] }> | null = null;
function loadCharacterGlb(): Promise<{ scene: THREE.Group; clips: THREE.AnimationClip[] }> {
  if (!characterGlbPromise) {
    characterGlbPromise = new Promise((resolve, reject) => {
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.load(
        `${import.meta.env.BASE_URL}character.glb`,
        (gltf) => resolve({ scene: gltf.scene, clips: gltf.animations }),
        undefined,
        (err) => {
          characterGlbPromise = null; // allow a retry on next instance
          reject(err);
        },
      );
    });
  }
  return characterGlbPromise;
}

/** Jacket colours, so remote players are told apart at a glance. */
export interface CharacterAppearance {
  jacket: string;
  jacketAccent: string;
}

export const DEFAULT_APPEARANCE: CharacterAppearance = {
  jacket: '#111827',
  jacketAccent: '#f59e0b',
};

/** A stable colour per player id, so the same friend always wears the same jacket. */
export function appearanceForId(id: string): CharacterAppearance {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  const palette: CharacterAppearance[] = [
    { jacket: '#7f1d1d', jacketAccent: '#fca5a5' },
    { jacket: '#14532d', jacketAccent: '#86efac' },
    { jacket: '#3b0764', jacketAccent: '#d8b4fe' },
    { jacket: '#0c4a6e', jacketAccent: '#7dd3fc' },
    { jacket: '#78350f', jacketAccent: '#fcd34d' },
    { jacket: '#831843', jacketAccent: '#f9a8d4' },
    { jacket: '#1e293b', jacketAccent: '#cbd5e1' },
  ];
  return palette[Math.abs(hash) % palette.length];
}

function makeFabricTexture(baseHex: string, stripeHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 64, 64);

  ctx.fillStyle = stripeHex;
  ctx.globalAlpha = 0.06;
  for (let i = 0; i < 64; i += 4) {
    ctx.fillRect(i, 0, 1, 64);
    ctx.fillRect(0, i, 64, 1);
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class MaleCharacter {
  public readonly group = new THREE.Group();
  // Spawn facing away from the default camera (cameraYaw 0 sits on +z, so
  // the look direction — and the character's forward — is yaw = π).
  public yaw = Math.PI;
  public velocityY = 0;
  public speed = 0;
  public isGrounded = true;
  public isSeated = false;
  public isSprinting = false;
  public isCrouching = false;
  public gaitPhase = 0;
  public steerInput = 0;
  public transitionMode: 'none' | 'entering' | 'exiting' = 'none';
  public transitionProgress = 0;
  public collider: RAPIER.Collider | null = null;

  private body: RAPIER.RigidBody | null = null;
  private physicsWorld: PhysicsWorld | null = null;
  private controller: RAPIER.KinematicCharacterController | null = null;
  private wasCrouchingCollider = false;
  private vaultTimer = 0;
  private vaultStartPos = new THREE.Vector3();
  private vaultEndPos = new THREE.Vector3();
  private slapTimer = 0;
  private throwTimer = 0;
  private fireRecoilTimer = 0;
  private swapTimer = 0;
  private swapDuration = 0.5;
  private reloadTimer = 0;
  private reloadDuration = 1.35;
  private aimPitch = 0;
  public battleMode = false;
  public isCookingGrenade = false;
  private muzzleFlash!: THREE.Mesh;

  // Smooth articulated human skeleton
  private rootVisual = new THREE.Group();
  private pelvisGroup = new THREE.Group();
  private torsoGroup = new THREE.Group();
  private headGroup = new THREE.Group();

  private leftShoulder = new THREE.Group();
  private leftElbow = new THREE.Group();
  private rightShoulder = new THREE.Group();
  private rightElbow = new THREE.Group();

  private leftHip = new THREE.Group();
  private leftKnee = new THREE.Group();
  private leftAnkle = new THREE.Group();

  private rightHip = new THREE.Group();
  private rightKnee = new THREE.Group();
  private rightAnkle = new THREE.Group();
  private battleWeapon = new THREE.Group();
  private placeholderWeaponGroup = new THREE.Group();
  private weaponSlotMeshes = new Map<string, THREE.Group>();
  private activeWeaponSlot: 'm416' | 'mp5' | 'awm' | 'pan' = 'm416';
  public onWeaponSlotLoaded?: (slot: 'm416' | 'mp5' | 'awm' | 'pan', root: THREE.Group) => void;

  private idleTime = 0;
  private prevYaw = Math.PI;
  private turnLean = 0;
  private headLookYaw = 0;
  private headLookPitch = 0;
  private prevPos = new THREE.Vector3(3.2, 0.15, 22);
  private physPos = new THREE.Vector3(3.2, 0.15, 22);

  // --- character.glb visual (swaps in over the procedural body when loaded) ---
  private glbModel: THREE.Group | null = null;
  private glbMixer: THREE.AnimationMixer | null = null;
  private glbActions = new Map<string, THREE.AnimationAction>();
  private glbBones = new Map<string, THREE.Object3D>();
  private glbCurrent = '';
  private glbHipsRestY: number | null = null;
  private appearance: CharacterAppearance;
  /** Sprint stays latched after one Shift press until pressed again. */
  private sprintLatched = false;

  constructor(physics?: PhysicsWorld, appearance: CharacterAppearance = DEFAULT_APPEARANCE) {
    if (physics) {
      this.physicsWorld = physics;
      const ctrl = physics.createCharacterController();
      this.body = ctrl.body;
      this.collider = ctrl.collider;
      this.controller = ctrl.controller;
      this.group.position.set(3.2, 0.15, 22);
    }
    this.appearance = appearance;
    this.buildRealisticHuman(appearance);
    void this.attachGlbVisual();
  }

  /**
   * Swap the procedural body for a cloned character.glb once it arrives.
   * The procedural tree stays in memory (hidden) so every code path that
   * touches its joints keeps working; the mixer drives the GLB instead.
   */
  private async attachGlbVisual(): Promise<void> {
    try {
      const { scene, clips } = await loadCharacterGlb();
      const model = cloneSkinned(scene) as THREE.Group;
      model.traverse((obj) => {
        // Bones first: they are not meshes, so the mesh guard below would
        // early-return before the registration line ever ran (this left
        // glbBones empty and every bone-override pose a silent no-op).
        if ((obj as THREE.Bone).isBone) {
          this.glbBones.set(obj.name, obj);
          return;
        }
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Skinned meshes can vanish when frustum-culled on bad bind bounds.
        mesh.frustumCulled = false;
        const mat = mesh.material as THREE.Material;
        // Per-player hoodie tint so friends stay tell-apart with the shared GLB.
        if (mat && (mat.name === 'Hoodie' || mat.name === 'HoodieRib')) {
          const tinted = (mat as THREE.MeshStandardMaterial).clone();
          tinted.color.set(this.appearance.jacket);
          mesh.material = tinted;
        }
      });

      this.rootVisual.visible = false;
      this.group.add(model);
      this.glbModel = model;
      this.glbMixer = new THREE.AnimationMixer(model);
      for (const clip of clips) {
        this.glbActions.set(clip.name, this.glbMixer.clipAction(clip));
      }
      const hips = this.glbBones.get('Hips');
      if (hips) this.glbHipsRestY = hips.position.y;

      // The rifle rides the GLB forearm instead of the procedural elbow.
      const forearm = this.glbBones.get('RightForeArm');
      if (forearm) {
        forearm.add(this.battleWeapon);
        this.battleWeapon.position.set(0.04, -0.16, 0.06);
        this.battleWeapon.rotation.set(-1.35, 0, 0);
      }

      this.playGlb('Idle', 0);
      this.glbMixer.update(0);

      // Stream matching Mixamo-rigged combat clips from HadukisFree (rotation-only
      // so root translation never pulls the character off its physics capsule).
      const extraClips: Array<[string, string]> = [
        ['Slash', 'assets/animations/HadukisFree/medieval_animation_pack_v3.4_free/Male/GLB/Sword and Shield/ss_slash.glb'],
        ['Bash', 'assets/animations/HadukisFree/medieval_animation_pack_v3.4_free/Male/GLB/Sword and Shield/ss_shield_bash.glb'],
      ];
      const clipLoader = new GLTFLoader();
      clipLoader.setMeshoptDecoder(MeshoptDecoder);
      for (const [clipName, relUrl] of extraClips) {
        void clipLoader
          .loadAsync(`${import.meta.env.BASE_URL}${encodeURI(relUrl)}`)
          .then((extra) => {
            const raw = extra.animations[0];
            if (!raw || !this.glbMixer) return;
            const clip = raw.clone();
            clip.name = clipName;
            clip.tracks = clip.tracks.filter((tr) => !tr.name.endsWith('.position'));
            const act = this.glbMixer.clipAction(clip);
            if (clipName === 'Slash' || clipName === 'Bash') {
              act.setLoop(THREE.LoopOnce, 1);
              act.clampWhenFinished = false;
            }
            this.glbActions.set(clipName, act);
          })
          .catch(() => {});
      }
    } catch (err) {
      console.warn('[character] character.glb unavailable — procedural fallback stays', err);
    }
  }

  /** Map a game animation name onto the clips the GLB actually has. */
  private glbClipFor(name: string): string {
    if (name === 'Run') return this.glbActions.has('Jog') ? 'Jog' : 'Walk';
    if (name === 'Crouch') return 'Idle';
    if (this.glbActions.has(name)) return name;
    return this.glbActions.has('Idle') ? 'Idle' : name;
  }

  private playGlb(name: string, fade = 0.16): void {
    if (!this.glbMixer) return;
    const key = this.glbClipFor(name);
    if (key === this.glbCurrent) return;
    const next = this.glbActions.get(key);
    if (!next) return;
    const prev = this.glbActions.get(this.glbCurrent);
    next.reset().fadeIn(fade).play();
    if (prev && prev !== next) prev.fadeOut(fade);
    this.glbCurrent = key;
  }

  /**
   * Per-frame GLB animation: clip choice from speed, playback rate scaled to
   * the actual velocity (so a 100 km/h sprint still turns the legs over),
   * crouch squash, then optional battle-aim / seated bone overrides applied
   * AFTER the mixer so they win over the clip.
   */
  private updateGlbAnimation(dt: number): void {
    if (!this.glbMixer || !this.glbModel) return;

    // Leaving a seat: the clip may not animate Hips translation, so restore
    // the dropped pelvis explicitly.
    if (!this.isSeated && this.glbHipsRestY !== null) {
      const hips = this.glbBones.get('Hips');
      if (hips && hips.position.y < this.glbHipsRestY - 0.01) hips.position.y = this.glbHipsRestY;
    }

    let desired: string;
    if (this.fireRecoilTimer > 0 && this.activeWeaponSlot === 'pan' && this.glbActions.has('Slash')) {
      desired = 'Slash';
    } else if (this.slapTimer > 0 && (this.glbActions.has('Bash') || this.glbActions.has('Wave'))) {
      desired = this.glbActions.has('Bash') ? 'Bash' : 'Wave';
    } else if (this.speed < 0.45) {
      desired = 'Idle';
    } else if (this.speed < 6.2) {
      desired = 'Walk';
    } else {
      desired = this.glbActions.has('Jog') ? 'Jog' : 'Walk';
    }
    this.playGlb(desired);

    const act = this.glbActions.get(this.glbCurrent);
    if (act) {
      if (this.glbCurrent === 'Jog') {
        act.timeScale = THREE.MathUtils.clamp(this.speed / 7, 1, 3.4);
      } else if (this.glbCurrent === 'Walk') {
        act.timeScale = THREE.MathUtils.clamp(this.speed / 2.6, 0.6, 1.8);
      } else {
        act.timeScale = 1;
      }
    }

    // Crouch: squash toward the feet (model origin sits at the floor).
    const targetScale = this.isCrouching ? 0.72 : 1;
    this.glbModel.scale.y = THREE.MathUtils.lerp(
      this.glbModel.scale.y,
      targetScale,
      Math.min(1, dt * 12),
    );

    this.glbMixer.update(dt);

    // Bone overlays run after the mixer so they win over the clip.
    // Priority matches the procedural path: throw > cooking > aim.
    if (!this.isSeated) {
      if (this.throwTimer > 0) this.applyGlbThrowPose();
      else if (this.isCookingGrenade) this.applyGlbCookPose();
      else if (this.battleMode) this.applyGlbAimPose();
    }
  }

  public setPhysicsEnabled(enabled: boolean): void {
    this.body?.setEnabled(enabled);
  }

  /** Grenade throw overlay — mirrors the procedural throw angles. */
  private applyGlbThrowPose(): void {
    const p = 1 - this.throwTimer / 0.42;
    const rArm = this.glbBones.get('RightArm');
    const rFore = this.glbBones.get('RightForeArm');
    const lArm = this.glbBones.get('LeftArm');
    const spine = this.glbBones.get('Spine');
    if (rArm) {
      rArm.rotation.x = THREE.MathUtils.lerp(-2.35, 0.75, Math.min(1, p * 1.4));
      rArm.rotation.z = -0.22;
    }
    if (rFore) rFore.rotation.x = THREE.MathUtils.lerp(-1.25, -0.15, p);
    if (lArm) lArm.rotation.x = THREE.MathUtils.lerp(-0.65, 0.25, p);
    if (spine) spine.rotation.y += (0.5 - p) * 0.65;
  }

  /** Holding a grenade with the arm cocked back. */
  private applyGlbCookPose(): void {
    const rArm = this.glbBones.get('RightArm');
    const rFore = this.glbBones.get('RightForeArm');
    const lArm = this.glbBones.get('LeftArm');
    const spine = this.glbBones.get('Spine');
    if (rArm) {
      rArm.rotation.x = -2.25;
      rArm.rotation.z = -0.25;
    }
    if (rFore) rFore.rotation.x = -1.25;
    if (lArm) lArm.rotation.x = -0.65;
    if (spine) spine.rotation.y += 0.28;
  }

  /** Hold the rifle up in aim pose over whatever the clip is doing. */
  private applyGlbAimPose(): void {
    const recoilT = this.fireRecoilTimer > 0 ? this.fireRecoilTimer / 0.14 : 0;
    const kick = Math.sin(THREE.MathUtils.clamp(recoilT, 0, 1) * Math.PI) * 0.28;
    const swapT = this.swapTimer > 0 ? Math.sin((this.swapTimer / Math.max(0.05, this.swapDuration)) * Math.PI) : 0;
    const reloadP = this.reloadTimer > 0 ? 1 - this.reloadTimer / Math.max(0.1, this.reloadDuration) : 0;
    const reloadEnv = this.reloadTimer > 0 ? Math.sin(reloadP * Math.PI) : 0;
    const reloadMagDip = this.reloadTimer > 0 ? Math.max(0, Math.sin(reloadP * Math.PI * 2)) : 0;
    const sway = Math.sin(this.idleTime * 2.4) * 0.014;
    const spine = this.glbBones.get('Spine');
    const rArm = this.glbBones.get('RightArm');
    const rFore = this.glbBones.get('RightForeArm');
    const lArm = this.glbBones.get('LeftArm');
    const lFore = this.glbBones.get('LeftForeArm');
    if (spine) {
      spine.rotation.x -= kick * 0.22 - reloadEnv * 0.08;
      spine.rotation.y += reloadEnv * 0.14;
    }
    if (rArm) rArm.rotation.x = -1.42 - this.aimPitch - kick + swapT * 0.95 + reloadEnv * 0.32 + sway;
    if (rFore) rFore.rotation.x = -0.4 - kick * 0.75 + swapT * 0.45 - reloadEnv * 0.22;
    if (lArm) lArm.rotation.x = -1.2 - this.aimPitch * 0.85 - kick * 0.55 + swapT * 0.75 + reloadMagDip * 0.65 + sway;
    if (lFore) lFore.rotation.x = -0.95 - reloadMagDip * 0.48;
    this.battleWeapon.position.z = 0.06 - kick * 0.2;
    this.battleWeapon.position.y = -0.16 - swapT * 0.18 - reloadEnv * 0.07;
    if (this.muzzleFlash) {
      this.muzzleFlash.visible = this.fireRecoilTimer > 0.07;
      this.muzzleFlash.scale.setScalar(0.85 + Math.random() * 0.75);
    }
  }

  /** Sitting in a vehicle: fold the Mixamo-style legs and drop the hips. */
  private applyGlbSeatedPose(): void {
    const lu = this.glbBones.get('LeftUpLeg');
    const ll = this.glbBones.get('LeftLeg');
    const ru = this.glbBones.get('RightUpLeg');
    const rl = this.glbBones.get('RightLeg');
    const lArm = this.glbBones.get('LeftArm');
    const lFore = this.glbBones.get('LeftForeArm');
    const rArm = this.glbBones.get('RightArm');
    const rFore = this.glbBones.get('RightForeArm');
    const spine = this.glbBones.get('Spine');
    const hips = this.glbBones.get('Hips');
    if (lu) lu.rotation.x = -1.48;
    if (ll) ll.rotation.x = 1.48;
    if (ru) ru.rotation.x = -1.48;
    if (rl) rl.rotation.x = 1.48;
    if (lArm) {
      lArm.rotation.x = -1.05;
      lArm.rotation.z = 0.08;
    }
    if (lFore) lFore.rotation.x = -0.48;
    if (rArm) {
      rArm.rotation.x = -1.05;
      rArm.rotation.z = -0.08;
    }
    if (rFore) rFore.rotation.x = -0.48;
    if (spine) spine.rotation.x = 0.16;
    if (hips && this.glbHipsRestY !== null) hips.position.y = this.glbHipsRestY * 0.12;
  }

  private resetGlbSeatedPose(): void {
    const hips = this.glbBones.get('Hips');
    if (hips && this.glbHipsRestY !== null) hips.position.y = this.glbHipsRestY;
  }

  private buildRealisticHuman(appearance: CharacterAppearance): void {
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xc68b59, roughness: 0.68 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x1b1614, roughness: 0.85 });
    const jacketTex = makeFabricTexture(appearance.jacket, appearance.jacketAccent);
    const jacketMat = new THREE.MeshStandardMaterial({ map: jacketTex, roughness: 0.76 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: 0xf7efe4, roughness: 0.82 });
    const saffronMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.65 });
    const pantsTex = makeFabricTexture('#252f3d', '#94a3b8');
    const pantsMat = new THREE.MeshStandardMaterial({ map: pantsTex, roughness: 0.84 });
    const beltMat = new THREE.MeshStandardMaterial({ color: 0x4a2c18, roughness: 0.58 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a438, metalness: 0.85, roughness: 0.25 });
    const shoeUpperMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 });
    const shoeSoleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.75 });
    const eyeWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25 });
    const eyeIrisMat = new THREE.MeshStandardMaterial({ color: 0x1b1410, roughness: 0.15 });

    this.group.add(this.rootVisual);

    // Smooth Pelvis (hips)
    this.pelvisGroup.position.set(0, 0.92, 0);
    this.rootVisual.add(this.pelvisGroup);

    const pelvisMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.165, 0.16, 14), pantsMat);
    pelvisMesh.scale.set(1.08, 1, 0.72);
    pelvisMesh.castShadow = true;
    this.pelvisGroup.add(pelvisMesh);

    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.162, 0.162, 0.042, 14), beltMat);
    belt.scale.set(1.08, 1, 0.74);
    belt.position.y = 0.065;
    this.pelvisGroup.add(belt);

    const buckle = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.015, 10), brassMat);
    buckle.rotation.x = Math.PI / 2;
    buckle.position.set(0, 0.065, 0.118);
    this.pelvisGroup.add(buckle);

    // Tapered Athletic Torso (broad shoulders -> trim waist)
    this.torsoGroup.position.set(0, 0.08, 0);
    this.pelvisGroup.add(this.torsoGroup);

    const torsoCore = new THREE.Mesh(new THREE.CylinderGeometry(0.195, 0.155, 0.52, 16), jacketMat);
    torsoCore.scale.set(1.06, 1, 0.68);
    torsoCore.position.y = 0.26;
    torsoCore.castShadow = true;
    this.torsoGroup.add(torsoCore);

    // Rounded shoulder deltoid bridge
    const chestBridge = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.28, 6, 12), jacketMat);
    chestBridge.rotation.z = Math.PI / 2;
    chestBridge.position.set(0, 0.45, -0.01);
    chestBridge.castShadow = true;
    this.torsoGroup.add(chestBridge);

    // Crisp inner kurta/shirt V-front
    const innerShirt = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.055, 0.48, 12), shirtMat);
    innerShirt.scale.set(1, 1, 0.5);
    innerShirt.position.set(0, 0.26, 0.1);
    this.torsoGroup.add(innerShirt);

    // Mandarin collar
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.092, 0.065, 14), jacketMat);
    collar.position.set(0, 0.54, 0);
    this.torsoGroup.add(collar);

    // Gold buttons
    for (let i = 0; i < 4; i++) {
      const btn = new THREE.Mesh(new THREE.SphereGeometry(0.01, 8, 8), brassMat);
      btn.position.set(0, 0.42 - i * 0.085, 0.132);
      this.torsoGroup.add(btn);
    }

    // Saffron pocket square
    const pocketSquare = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.012, 3), saffronMat);
    pocketSquare.rotation.x = Math.PI / 2;
    pocketSquare.position.set(0.11, 0.39, 0.125);
    this.torsoGroup.add(pocketSquare);

    // Smooth Neck & Sculpted Realistic Head (zero cubes!)
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, 0.11, 12), skinMat);
    neck.position.set(0, 0.57, 0);
    this.torsoGroup.add(neck);

    this.headGroup.position.set(0, 0.62, 0);
    this.torsoGroup.add(this.headGroup);

    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.112, 18, 14), skinMat);
    cranium.scale.set(0.92, 1.12, 0.98);
    cranium.position.y = 0.12;
    cranium.castShadow = true;
    this.headGroup.add(cranium);

    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 10), skinMat);
    jaw.scale.set(0.92, 0.85, 0.92);
    jaw.position.set(0, 0.06, 0.022);
    this.headGroup.add(jaw);

    // Smooth Hair Cap & Top Volume
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.116, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    hairCap.scale.set(0.94, 1.1, 1.02);
    hairCap.position.set(0, 0.13, -0.012);
    hairCap.rotation.x = -0.18;
    hairCap.castShadow = true;
    this.headGroup.add(hairCap);

    // Light contoured beard
    const beard = new THREE.Mesh(new THREE.SphereGeometry(0.087, 14, 10, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.55), hairMat);
    beard.scale.set(0.93, 0.86, 0.94);
    beard.position.set(0, 0.062, 0.025);
    this.headGroup.add(beard);

    // Eyes, Brows, Ears, Nose
    for (const side of [-1, 1]) {
      const eyeWhite = new THREE.Mesh(new THREE.SphereGeometry(0.017, 10, 8), eyeWhiteMat);
      eyeWhite.scale.set(1.25, 0.72, 0.55);
      eyeWhite.position.set(side * 0.042, 0.125, 0.098);
      this.headGroup.add(eyeWhite);

      const iris = new THREE.Mesh(new THREE.SphereGeometry(0.009, 8, 8), eyeIrisMat);
      iris.position.set(side * 0.042, 0.125, 0.106);
      this.headGroup.add(iris);

      const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.028, 4, 6), hairMat);
      brow.rotation.z = Math.PI / 2 + side * -0.08;
      brow.position.set(side * 0.042, 0.148, 0.102);
      this.headGroup.add(brow);

      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 8), skinMat);
      ear.scale.set(0.45, 1.15, 0.72);
      ear.position.set(side * 0.104, 0.11, -0.005);
      this.headGroup.add(ear);
    }

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.042, 8), skinMat);
    nose.rotation.x = Math.PI * 0.35;
    nose.position.set(0, 0.105, 0.114);
    this.headGroup.add(nose);

    // DJ Alok Sunglasses & Glowing DJ Headphones
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.25, metalness: 0.8 });
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.1, metalness: 0.9, emissive: 0x0ea5e9, emissiveIntensity: 0.22 });
    const djGoldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.85, emissive: 0xf59e0b, emissiveIntensity: 0.35 });
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.008, 0.012), frameMat);
    bridge.position.set(0, 0.128, 0.114);
    this.headGroup.add(bridge);
    for (const side of [-1, 1]) {
      const lens = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.024, 0.01), lensMat);
      lens.position.set(side * 0.042, 0.126, 0.114);
      this.headGroup.add(lens);

      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.024, 14), frameMat);
      cup.rotation.z = Math.PI / 2;
      cup.position.set(side * 0.116, 0.118, -0.005);
      this.headGroup.add(cup);

      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.004, 8, 16), djGoldMat);
      ring.rotation.y = Math.PI / 2;
      ring.position.set(side * 0.129, 0.118, -0.005);
      this.headGroup.add(ring);
    }
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.118, 0.01, 8, 20, Math.PI), frameMat);
    band.position.set(0, 0.122, -0.005);
    this.headGroup.add(band);

    // Smooth Articulated Arms with rounded shoulders, elbows & sculpted hands
    const buildArm = (
      side: -1 | 1,
      shoulderPivot: THREE.Group,
      elbowPivot: THREE.Group,
    ): void => {
      shoulderPivot.position.set(side * 0.22, 0.46, 0);
      this.torsoGroup.add(shoulderPivot);

      const shoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.062, 12, 10), jacketMat);
      shoulderPivot.add(shoulderCap);

      const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.046, 0.27, 12), jacketMat);
      upperArm.position.y = -0.135;
      upperArm.castShadow = true;
      shoulderPivot.add(upperArm);

      elbowPivot.position.set(0, -0.27, 0);
      shoulderPivot.add(elbowPivot);

      const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.044, 10, 8), shirtMat);
      elbowPivot.add(elbowCap);

      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.044, 0.055, 12), shirtMat);
      cuff.position.y = -0.025;
      elbowPivot.add(cuff);

      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.033, 0.22, 12), skinMat);
      forearm.position.y = -0.14;
      forearm.castShadow = true;
      elbowPivot.add(forearm);

      if (side === -1) {
        const watch = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.024, 12), brassMat);
        watch.position.y = -0.22;
        elbowPivot.add(watch);
      }

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), skinMat);
      hand.scale.set(0.68, 1.25, 0.95);
      hand.position.set(0, -0.27, 0.01);
      hand.castShadow = true;
      elbowPivot.add(hand);
    };

    buildArm(-1, this.leftShoulder, this.leftElbow);
    buildArm(1, this.rightShoulder, this.rightElbow);

    // Smooth Articulated Legs with rounded knees & sculpted sneakers
    const buildLeg = (
      side: -1 | 1,
      hipPivot: THREE.Group,
      kneePivot: THREE.Group,
      anklePivot: THREE.Group,
    ): void => {
      hipPivot.position.set(side * 0.095, -0.04, 0);
      this.pelvisGroup.add(hipPivot);

      const hipCap = new THREE.Mesh(new THREE.SphereGeometry(0.074, 10, 8), pantsMat);
      hipPivot.add(hipCap);

      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.076, 0.06, 0.41, 12), pantsMat);
      thigh.position.y = -0.205;
      thigh.castShadow = true;
      hipPivot.add(thigh);

      kneePivot.position.set(0, -0.41, 0);
      hipPivot.add(kneePivot);

      const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 8), pantsMat);
      kneePivot.add(kneeCap);

      const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.044, 0.39, 12), pantsMat);
      shin.position.y = -0.195;
      shin.castShadow = true;
      kneePivot.add(shin);

      anklePivot.position.set(0, -0.39, 0);
      kneePivot.add(anklePivot);

      // Sculpted rounded sneaker
      const shoeUpper = new THREE.Mesh(new THREE.CapsuleGeometry(0.046, 0.115, 6, 10), shoeUpperMat);
      shoeUpper.rotation.x = Math.PI / 2;
      shoeUpper.scale.set(1.05, 1, 0.72);
      shoeUpper.position.set(0, -0.025, 0.045);
      shoeUpper.castShadow = true;
      anklePivot.add(shoeUpper);

      const shoeSole = new THREE.Mesh(new THREE.CapsuleGeometry(0.049, 0.12, 6, 10), shoeSoleMat);
      shoeSole.rotation.x = Math.PI / 2;
      shoeSole.scale.set(1.08, 1, 0.36);
      shoeSole.position.set(0, -0.052, 0.045);
      anklePivot.add(shoeSole);

      const shoeAccent = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), saffronMat);
      shoeAccent.scale.set(1.2, 0.45, 0.9);
      shoeAccent.position.set(0, -0.022, 0.095);
      anklePivot.add(shoeAccent);
    };

    buildLeg(-1, this.leftHip, this.leftKnee, this.leftAnkle);
    buildLeg(1, this.rightHip, this.rightKnee, this.rightAnkle);

    // Low-poly AK-47 silhouette attached to the right hand. It is deliberately
    // built from simple parts so it remains visible and cheap at multiplayer
    // scale, while still reading clearly as a rifle in the third-person view.
    const gunMetal = new THREE.MeshStandardMaterial({ color: 0x20252b, metalness: 0.78, roughness: 0.28 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b351d, roughness: 0.7 });
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.075, 0.34), gunMetal);
    receiver.position.z = 0.08;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), gunMetal);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = 0.45;
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.25), wood);
    stock.position.z = -0.2;
    stock.rotation.x = -0.12;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.15, 0.045), wood);
    grip.position.set(0, -0.09, 0.03);
    grip.rotation.x = -0.22;
    const magazine = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.18, 0.055), gunMetal);
    magazine.position.set(0, -0.09, 0.16);
    magazine.rotation.x = -0.18;
    this.placeholderWeaponGroup.add(receiver, barrel, stock, grip, magazine);
    this.battleWeapon.add(this.placeholderWeaponGroup);
    this.muzzleFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.95 }),
    );
    this.muzzleFlash.position.set(0, 0.015, 0.54);
    this.muzzleFlash.visible = false;
    this.battleWeapon.add(this.muzzleFlash);
    this.battleWeapon.position.set(0.03, -0.28, 0.12);
    this.battleWeapon.rotation.x = -0.08;
    this.rightElbow.add(this.battleWeapon);
    this.battleWeapon.visible = false;

    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.receiveShadow = true;
      }
    });
  }

  public triggerSlap(): void {
    this.slapTimer = 0.34;
  }

  public triggerThrow(): void {
    this.throwTimer = 0.42;
  }

  public triggerFire(): void {
    this.fireRecoilTimer = 0.14;
  }

  public triggerWeaponSwap(durationSec = 0.5): void {
    this.swapDuration = Math.max(0.15, durationSec);
    this.swapTimer = this.swapDuration;
    this.reloadTimer = 0;
  }

  public triggerReload(durationSec = 1.35): void {
    this.reloadDuration = Math.max(0.3, durationSec);
    this.reloadTimer = this.reloadDuration;
  }

  public setAimPitch(pitch: number): void {
    this.aimPitch = THREE.MathUtils.clamp(pitch, -0.65, 0.65);
  }

  public setBattleMode(enabled: boolean): void {
    this.battleMode = enabled;
    this.battleWeapon.visible = enabled && !this.isSeated;
    if (enabled) this.setWeaponSlot(this.activeWeaponSlot);
  }

  public setWeaponSlot(slot: 'm416' | 'mp5' | 'awm' | 'pan'): void {
    this.activeWeaponSlot = slot;
    for (const [k, g] of this.weaponSlotMeshes) {
      g.visible = k === slot;
    }

    const existing = this.weaponSlotMeshes.get(slot);
    if (existing) {
      this.placeholderWeaponGroup.visible = false;
      return;
    }
    this.placeholderWeaponGroup.visible = true;
    const urlMap: Record<'m416' | 'mp5' | 'awm' | 'pan', { url: string; targetLen: number }> = {
      m416: { url: `${import.meta.env.BASE_URL}assets/weapons/tevy-assault-rifle-lod2.glb`, targetLen: 0.72 },
      mp5: { url: `${import.meta.env.BASE_URL}assets/weapons/glb-gltf/Gun.glb`, targetLen: 0.54 },
      awm: { url: `${import.meta.env.BASE_URL}assets/weapons/glb-gltf/Sniper.glb`, targetLen: 0.92 },
      pan: { url: `${import.meta.env.BASE_URL}assets/weapons/glb-gltf/Bat.glb`, targetLen: 0.65 },
    };
    const spec = urlMap[slot];
    const loader = getGltfLoader();
    void loader.loadAsync(spec.url).then((gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const sz = box.getSize(new THREE.Vector3());
      const maxAxis = Math.max(sz.x, sz.y, sz.z, 0.001);
      model.scale.setScalar(spec.targetLen / maxAxis);
      // Orient longest horizontal axis along +Z (barrel forward)
      if (sz.x > sz.z * 1.15) model.rotation.y = Math.PI / 2;
      model.updateMatrixWorld(true);
      const fBox = new THREE.Box3().setFromObject(model);
      const c = fBox.getCenter(new THREE.Vector3());
      model.position.set(-c.x, -c.y, -c.z + spec.targetLen * 0.16);
      const wrap = new THREE.Group();
      wrap.add(model);
      wrap.visible = this.activeWeaponSlot === slot;
      this.weaponSlotMeshes.set(slot, wrap);
      this.battleWeapon.add(wrap);
      if (wrap.visible) this.placeholderWeaponGroup.visible = false;
      this.onWeaponSlotLoaded?.(slot, wrap);
    }).catch(() => {});
  }

  public getActiveWeaponVisual(): THREE.Group | null {
    return this.weaponSlotMeshes.get(this.activeWeaponSlot) ?? null;
  }

  public setBattleWeaponModel(model: THREE.Object3D, scale = 0.42): void {
    this.battleWeapon.clear();
    model.scale.setScalar(scale);
    model.rotation.set(0, Math.PI, 0);
    model.position.set(0, 0, 0);
    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    });
    this.battleWeapon.add(model);
  }

  public teleport(x: number, y: number, z: number): void {
    if (this.body) {
      this.body.setTranslation({ x, y: y + 0.85, z }, true);
      this.body.setNextKinematicTranslation({ x, y: y + 0.85, z });
    }
    this.velocityY = 0;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.speed = 0;
    this.isSprinting = false;
    this.prevPos.set(x, y, z);
    this.physPos.set(x, y, z);
    this.group.position.set(x, y, z);
    this.group.rotation.x = 0;
  }

  private knockVelX = 0;
  private knockVelZ = 0;

  public launch(vx: number, vy: number, vz: number): void {
    this.knockVelX = vx;
    this.knockVelZ = vz;
    this.velocityY = vy;
    this.isGrounded = false;
  }

  public update(dt: number, input: InputState, cameraYaw: number): void {
    if (this.transitionMode !== 'none') {
      this.applyVehicleTransitionPose(dt);
      return;
    }

    if (this.isSeated) {
      this.isSprinting = false;
      this.applySeatedPose(dt);
      return;
    }

    let moveX = 0;
    let moveZ = 0;
    if (input.forward) moveZ -= 1;
    if (input.backward) moveZ += 1;
    if (input.left) moveX -= 1;
    if (input.right) moveX += 1;

    const len = Math.hypot(moveX, moveZ);
    this.isCrouching = Boolean(input.crouch);
    if (len === 0) this.sprintLatched = false;
    // Sprint is a latch: one Shift press keeps it on while moving.
    if (input.sprintPressed) this.sprintLatched = !this.sprintLatched;
    this.isSprinting = len > 0 && this.sprintLatched && !this.isCrouching;
    const targetSpeed = len > 0
      ? this.isCrouching
        ? 2.4
        : this.isSprinting
          ? SPRINT_SPEED
          : 4.6
      : 0;
    this.speed = THREE.MathUtils.lerp(this.speed, targetSpeed, Math.min(1, dt * 14));

    let worldMoveX = 0;
    let worldMoveZ = 0;

    if (len > 0) {
      moveX /= len;
      moveZ /= len;

      const sin = Math.sin(cameraYaw);
      const cos = Math.cos(cameraYaw);
      worldMoveX = moveX * cos + moveZ * sin;
      worldMoveZ = -moveX * sin + moveZ * cos;

      if (!this.battleMode) {
        const targetYaw = Math.atan2(worldMoveX, worldMoveZ);
        let diff = targetYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.yaw += diff * Math.min(1, dt * 15);
      }
    }

    if (this.battleMode && !this.isSeated) {
      // In Battle Mode, character always faces the crosshair aim direction for true strafe + manual aim
      const aimYaw = cameraYaw + Math.PI;
      let diff = aimYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 22);
    }

    if (this.body && this.collider && this.controller) {
      if (this.isCrouching !== this.wasCrouchingCollider) {
        this.wasCrouchingCollider = this.isCrouching;
        this.collider.setHalfHeight(this.isCrouching ? 0.22 : 0.5);
        this.collider.setTranslationWrtParent({
          x: 0,
          y: this.isCrouching ? -0.28 : 0,
          z: 0,
        });
      }

      if (this.vaultTimer > 0) {
        this.vaultTimer = Math.max(0, this.vaultTimer - dt);
        const p = 1 - this.vaultTimer / 0.32;
        const smoothP = p * p * (3 - 2 * p);
        this.prevPos.copy(this.physPos);
        const vx = THREE.MathUtils.lerp(this.vaultStartPos.x, this.vaultEndPos.x, smoothP);
        const vz = THREE.MathUtils.lerp(this.vaultStartPos.z, this.vaultEndPos.z, smoothP);
        const vy =
          THREE.MathUtils.lerp(this.vaultStartPos.y, this.vaultEndPos.y, smoothP) +
          Math.sin(p * Math.PI) * 0.45;
        this.body.setNextKinematicTranslation({ x: vx, y: vy + 0.85, z: vz });
        this.physPos.set(vx, vy, vz);
        this.group.rotation.y = this.yaw;
        return;
      }

      this.isGrounded = this.controller.computedGrounded();
      if (
        this.isGrounded &&
        this.physicsWorld &&
        (input.jump || (this.isCrouching && len > 0))
      ) {
        const dirX = len > 0 ? worldMoveX : Math.sin(this.yaw);
        const dirZ = len > 0 ? worldMoveZ : Math.cos(this.yaw);
        const feetX = this.physPos.x;
        const feetY = this.physPos.y;
        const feetZ = this.physPos.z;
        const world = this.physicsWorld.world;
        const sillRay = new RAPIER.Ray(
          { x: feetX, y: feetY + 0.92, z: feetZ },
          { x: dirX, y: 0, z: dirZ },
        );
        const headRay = new RAPIER.Ray(
          { x: feetX, y: feetY + 1.58, z: feetZ },
          { x: dirX, y: 0, z: dirZ },
        );
        const sillHit = world.castRay(sillRay, 1.35, true, undefined, undefined, this.collider);
        const headHit = world.castRay(headRay, 1.45, true, undefined, undefined, this.collider);
        if (
          sillHit &&
          sillHit.timeOfImpact >= 0.2 &&
          sillHit.timeOfImpact <= 1.25 &&
          (!headHit || headHit.timeOfImpact > 1.35)
        ) {
          const landX = feetX + dirX * 1.65;
          const landZ = feetZ + dirZ * 1.65;
          const downRay = new RAPIER.Ray({ x: landX, y: feetY + 1.75, z: landZ }, { x: 0, y: -1, z: 0 });
          const downHit = world.castRay(downRay, 4.0, true, undefined, undefined, this.collider);
          let endY = feetY + 0.2;
          if (downHit && downHit.timeOfImpact <= 3.0) {
            endY = feetY + 1.75 - downHit.timeOfImpact;
          } else {
            this.velocityY = 2.0;
          }
          this.vaultTimer = 0.32;
          this.vaultStartPos.copy(this.physPos);
          this.vaultEndPos.set(landX, endY, landZ);
          this.isGrounded = false;
          return;
        }
      }

      if (input.jump && this.isGrounded) {
        this.velocityY = 7.4;
        this.isGrounded = false;
      }
      if (!this.isGrounded) {
        this.velocityY -= 19.6 * dt;
      } else if (this.velocityY < 0) {
        this.velocityY = -0.5;
      }

      const desiredTranslation = {
        x: (worldMoveX * this.speed + this.knockVelX) * dt,
        y: this.velocityY * dt,
        z: (worldMoveZ * this.speed + this.knockVelZ) * dt,
      };
      const knockDecay = Math.min(1, dt * (this.isGrounded ? 7.5 : 1.2));
      this.knockVelX = THREE.MathUtils.lerp(this.knockVelX, 0, knockDecay);
      this.knockVelZ = THREE.MathUtils.lerp(this.knockVelZ, 0, knockDecay);

      this.prevPos.copy(this.physPos);
      this.controller.computeColliderMovement(this.collider, desiredTranslation);
      const corrected = this.controller.computedMovement();
      const pos = this.body.translation();
      const nx = pos.x + corrected.x;
      const ny = Math.max(0.85, pos.y + corrected.y);
      const nz = pos.z + corrected.z;
      this.body.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
      this.physPos.set(nx, ny - 0.85, nz);
    }

    this.group.rotation.y = this.yaw;
    const knockMag = Math.hypot(this.knockVelX, this.knockVelZ);
    this.group.rotation.x = knockMag > 0.6 ? THREE.MathUtils.lerp(this.group.rotation.x, -0.55, Math.min(1, dt * 10)) : THREE.MathUtils.lerp(this.group.rotation.x, 0, Math.min(1, dt * 10));

    let yawDelta = this.yaw - this.prevYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    this.prevYaw = this.yaw;
    this.turnLean = THREE.MathUtils.lerp(
      this.turnLean,
      THREE.MathUtils.clamp(-yawDelta * 2.5, -0.14, 0.14),
      Math.min(1, dt * 10),
    );
  }

  /** Advance skeletal/procedural walk animation once per render frame for zero beat jitter. */
  public updateVisualAnimation(dt: number, cameraYaw: number): void {
    this.group.rotation.y = this.yaw;
    this.updateHumanAnimation(dt, cameraYaw);
  }

  public interpolateVisual(alpha: number): void {
    if (!this.body || this.isSeated || this.transitionMode !== 'none') return;
    this.group.position.lerpVectors(this.prevPos, this.physPos, alpha);
  }

  private updateHumanAnimation(dt: number, cameraYaw: number): void {
    this.idleTime += dt;
    if (this.slapTimer > 0) {
      this.slapTimer = Math.max(0, this.slapTimer - dt);
    }
    if (this.throwTimer > 0) {
      this.throwTimer = Math.max(0, this.throwTimer - dt);
    }
    if (this.swapTimer > 0) this.swapTimer = Math.max(0, this.swapTimer - dt);
    if (this.reloadTimer > 0) this.reloadTimer = Math.max(0, this.reloadTimer - dt);
    if (this.fireRecoilTimer > 0) {
      this.fireRecoilTimer = Math.max(0, this.fireRecoilTimer - dt);
    }
    if (this.muzzleFlash) {
      this.muzzleFlash.visible = this.fireRecoilTimer > 0.06 && this.battleWeapon.visible;
    }

    // GLB active: the mixer drives everything (timers above already ran).
    if (this.glbMixer) {
      this.updateGlbAnimation(dt);
      return;
    }

    let desiredHeadYaw = cameraYaw + Math.PI - this.yaw;
    while (desiredHeadYaw > Math.PI) desiredHeadYaw -= Math.PI * 2;
    while (desiredHeadYaw < -Math.PI) desiredHeadYaw += Math.PI * 2;
    desiredHeadYaw = THREE.MathUtils.clamp(desiredHeadYaw, -0.65, 0.65);

    if (!this.isGrounded) {
      const blend = Math.min(1, dt * 10);
      this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.96, blend);
      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.14, blend);
      this.leftHip.rotation.x = THREE.MathUtils.lerp(this.leftHip.rotation.x, -0.45, blend);
      this.leftKnee.rotation.x = THREE.MathUtils.lerp(this.leftKnee.rotation.x, 0.65, blend);
      this.rightHip.rotation.x = THREE.MathUtils.lerp(this.rightHip.rotation.x, -0.25, blend);
      this.rightKnee.rotation.x = THREE.MathUtils.lerp(this.rightKnee.rotation.x, 0.45, blend);
      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(this.leftShoulder.rotation.x, -0.5, blend);
      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(this.rightShoulder.rotation.x, -0.5, blend);
      this.leftElbow.rotation.x = THREE.MathUtils.lerp(this.leftElbow.rotation.x, -0.7, blend);
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(this.rightElbow.rotation.x, -0.7, blend);
      return;
    }

    if (this.speed > 0.25) {
      const sprintBlend = THREE.MathUtils.clamp((this.speed - 3.6) / 4.8, 0, 1);
      const cadence = THREE.MathUtils.lerp(2.35, 2.0, sprintBlend);
      this.gaitPhase += this.speed * cadence * dt;
      const p = this.gaitPhase;

      const strideAmp = THREE.MathUtils.lerp(0.52, 0.92, sprintBlend);
      const kneeAmp = THREE.MathUtils.lerp(0.68, 1.32, sprintBlend);
      const armAmp = THREE.MathUtils.lerp(0.45, 0.95, sprintBlend);
      const elbowRest = THREE.MathUtils.lerp(-0.38, -1.28, sprintBlend);

      const bob = Math.abs(Math.sin(p)) * THREE.MathUtils.lerp(0.032, 0.068, sprintBlend);
      this.pelvisGroup.position.y = 0.91 + bob;
      this.pelvisGroup.rotation.y = Math.sin(p) * THREE.MathUtils.lerp(0.06, 0.11, sprintBlend);
      this.pelvisGroup.rotation.z = Math.cos(p) * 0.032 + this.turnLean * 0.5;

      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(0.06, 0.29, sprintBlend);
      this.torsoGroup.rotation.y = -Math.sin(p) * THREE.MathUtils.lerp(0.08, 0.16, sprintBlend);
      this.torsoGroup.rotation.z = this.turnLean;

      const lSwing = Math.sin(p);
      const rSwing = Math.sin(p + Math.PI);

      this.leftHip.rotation.x = -lSwing * strideAmp;
      this.leftKnee.rotation.x = Math.max(0.06, -Math.cos(p) * kneeAmp + 0.18);
      this.leftAnkle.rotation.x = Math.cos(p) * 0.25;

      this.rightHip.rotation.x = -rSwing * strideAmp;
      this.rightKnee.rotation.x = Math.max(0.06, -Math.cos(p + Math.PI) * kneeAmp + 0.18);
      this.rightAnkle.rotation.x = Math.cos(p + Math.PI) * 0.25;

      this.leftShoulder.rotation.x = lSwing * armAmp;
      this.leftShoulder.rotation.z = 0.07;
      this.leftElbow.rotation.x = elbowRest - Math.max(0, -lSwing) * 0.32;

      this.rightShoulder.rotation.x = rSwing * armAmp;
      this.rightShoulder.rotation.z = -0.07;
      this.rightElbow.rotation.x = elbowRest - Math.max(0, -rSwing) * 0.32;

      this.headLookYaw = THREE.MathUtils.lerp(this.headLookYaw, desiredHeadYaw * 0.6, Math.min(1, dt * 6));
      this.headLookPitch = THREE.MathUtils.lerp(
        this.headLookPitch,
        -this.torsoGroup.rotation.x * 0.72 + Math.sin(p * 2) * 0.025,
        Math.min(1, dt * 10),
      );
      this.headGroup.rotation.y = this.headLookYaw - this.torsoGroup.rotation.y * 0.5;
      this.headGroup.rotation.x = this.headLookPitch;
      this.headGroup.rotation.z = -this.turnLean * 0.6;
    } else {
      const blend = Math.min(1, dt * 8);
      const breath = Math.sin(this.idleTime * 2.1);

      this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.92 + breath * 0.005, blend);
      this.pelvisGroup.rotation.y = THREE.MathUtils.lerp(this.pelvisGroup.rotation.y, 0.04, blend);
      this.pelvisGroup.rotation.z = THREE.MathUtils.lerp(this.pelvisGroup.rotation.z, 0.015, blend);

      this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.015 + breath * 0.012, blend);
      this.torsoGroup.rotation.y = THREE.MathUtils.lerp(this.torsoGroup.rotation.y, -0.03, blend);
      this.torsoGroup.rotation.z = THREE.MathUtils.lerp(this.torsoGroup.rotation.z, 0, blend);

      this.leftHip.rotation.x = THREE.MathUtils.lerp(this.leftHip.rotation.x, -0.03, blend);
      this.leftKnee.rotation.x = THREE.MathUtils.lerp(this.leftKnee.rotation.x, 0.05, blend);
      this.leftAnkle.rotation.x = THREE.MathUtils.lerp(this.leftAnkle.rotation.x, 0, blend);

      this.rightHip.rotation.x = THREE.MathUtils.lerp(this.rightHip.rotation.x, 0.03, blend);
      this.rightKnee.rotation.x = THREE.MathUtils.lerp(this.rightKnee.rotation.x, 0.05, blend);
      this.rightAnkle.rotation.x = THREE.MathUtils.lerp(this.rightAnkle.rotation.x, 0, blend);

      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(this.leftShoulder.rotation.x, 0.04, blend);
      this.leftShoulder.rotation.z = THREE.MathUtils.lerp(this.leftShoulder.rotation.z, 0.07, blend);
      this.leftElbow.rotation.x = THREE.MathUtils.lerp(this.leftElbow.rotation.x, -0.22, blend);

      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(this.rightShoulder.rotation.x, -0.03, blend);
      this.rightShoulder.rotation.z = THREE.MathUtils.lerp(this.rightShoulder.rotation.z, -0.07, blend);
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(this.rightElbow.rotation.x, -0.22, blend);

      const idleScan = Math.sin(this.idleTime * 0.7) * 0.16;
      const idleNod = Math.sin(this.idleTime * 1.15) * 0.04;
      this.headLookYaw = THREE.MathUtils.lerp(this.headLookYaw, desiredHeadYaw * 0.55 + idleScan, Math.min(1, dt * 4));
      this.headLookPitch = THREE.MathUtils.lerp(this.headLookPitch, idleNod, Math.min(1, dt * 4));
      this.headGroup.rotation.y = this.headLookYaw;
      this.headGroup.rotation.x = this.headLookPitch;
      this.headGroup.rotation.z = 0;
    }

    // Overlay brisk right-arm slap swing or realistic human grenade throw
    if (this.throwTimer > 0) {
      const p = 1 - this.throwTimer / 0.42;
      this.rightShoulder.rotation.x = THREE.MathUtils.lerp(-2.35, 0.75, Math.min(1, p * 1.4));
      this.rightShoulder.rotation.z = -0.22;
      this.rightElbow.rotation.x = THREE.MathUtils.lerp(-1.25, -0.15, p);
      this.leftShoulder.rotation.x = THREE.MathUtils.lerp(-0.65, 0.25, p);
      this.torsoGroup.rotation.y += (0.5 - p) * 0.65;
    } else if (this.isCookingGrenade) {
      this.rightShoulder.rotation.x = -2.25;
      this.rightShoulder.rotation.z = -0.25;
      this.rightElbow.rotation.x = -1.25;
      this.leftShoulder.rotation.x = -0.65;
      this.torsoGroup.rotation.y += 0.28;
    } else if (this.battleMode && !this.isSeated) {
      const recoilT = this.fireRecoilTimer > 0 ? this.fireRecoilTimer / 0.14 : 0;
      const kick = Math.sin(recoilT * Math.PI) * 0.28;
      const sway = Math.sin(this.idleTime * 2.4) * 0.014;
      this.torsoGroup.rotation.x -= kick * 0.28;
      this.torsoGroup.rotation.y -= 0.14;
      this.headGroup.rotation.x = -this.aimPitch * 0.55 - kick * 0.18;
      this.rightShoulder.rotation.x = -1.38 - this.aimPitch - kick + sway;
      this.rightShoulder.rotation.z = -0.14;
      this.rightElbow.rotation.x = -0.35 - kick * 0.75;
      this.leftShoulder.rotation.x = -1.18 - this.aimPitch * 0.85 - kick * 0.55 + sway;
      this.leftShoulder.rotation.z = 0.44;
      this.leftElbow.rotation.x = -0.95;
      this.battleWeapon.position.z = 0.12 - kick * 0.2;
      if (this.muzzleFlash) {
        this.muzzleFlash.visible = this.fireRecoilTimer > 0.07;
        this.muzzleFlash.scale.setScalar(0.85 + Math.random() * 0.75);
      }
    } else if (this.slapTimer > 0) {
      const p = 1 - this.slapTimer / 0.34;
      const swing = Math.sin(p * Math.PI);
      this.rightShoulder.rotation.x = -1.75 * swing;
      this.rightShoulder.rotation.z = -0.75 * swing + 0.35 * p;
      this.rightElbow.rotation.x = -0.35 * swing;
      this.torsoGroup.rotation.y += 0.45 * swing;
    }
  }

  private applyVehicleTransitionPose(dt: number): void {
    // Keep the GLB mixer alive (and the seat fold easing in) while the
    // procedural transition plays on the hidden body.
    if (this.glbMixer) {
      this.playGlb('Idle');
      this.glbMixer.update(dt);
      const folded =
        this.transitionMode === 'entering'
          ? this.transitionProgress > 0.45
          : this.transitionProgress < 0.5;
      if (folded) this.applyGlbSeatedPose();
      else this.resetGlbSeatedPose();
    }
    const t = this.transitionProgress;
    const duck = Math.sin(t * Math.PI);
    const blend = Math.min(1, dt * 16);

    // Blend towards exactly the same joint angles the seated pose holds, so
    // there is no visible pop when the transition hands over to driving.
    const seatBlend =
      this.transitionMode === 'entering'
        ? THREE.MathUtils.smoothstep(t, 0.3, 0.9)
        : 1 - THREE.MathUtils.smoothstep(t, 0.05, 0.55);

    // The head ducks under the roofline on the way in.
    const duckAmount = this.transitionMode === 'entering' ? duck : 0;

    this.pelvisGroup.position.y = THREE.MathUtils.lerp(
      this.pelvisGroup.position.y,
      THREE.MathUtils.lerp(0.92, 0.1, seatBlend),
      blend,
    );
    this.torsoGroup.rotation.x = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.x,
      0.11 * seatBlend + duckAmount * 0.28,
      blend,
    );
    this.torsoGroup.rotation.y = THREE.MathUtils.lerp(this.torsoGroup.rotation.y, 0, blend);
    this.headGroup.rotation.x = THREE.MathUtils.lerp(
      this.headGroup.rotation.x,
      -0.04 * seatBlend - duckAmount * 0.16,
      blend,
    );

    this.leftHip.rotation.x = THREE.MathUtils.lerp(
      this.leftHip.rotation.x,
      -1.5 * seatBlend - duckAmount * 0.2,
      blend,
    );
    this.leftKnee.rotation.x = THREE.MathUtils.lerp(
      this.leftKnee.rotation.x,
      1.5 * seatBlend + duckAmount * 0.3,
      blend,
    );
    this.rightHip.rotation.x = THREE.MathUtils.lerp(
      this.rightHip.rotation.x,
      -1.5 * seatBlend,
      blend,
    );
    this.rightKnee.rotation.x = THREE.MathUtils.lerp(
      this.rightKnee.rotation.x,
      1.5 * seatBlend,
      blend,
    );

    this.leftShoulder.rotation.x = THREE.MathUtils.lerp(
      this.leftShoulder.rotation.x,
      -1.18 * seatBlend - 0.1,
      blend,
    );
    this.leftElbow.rotation.x = THREE.MathUtils.lerp(
      this.leftElbow.rotation.x,
      -0.42 * seatBlend - 0.15,
      blend,
    );
    this.rightShoulder.rotation.x = THREE.MathUtils.lerp(
      this.rightShoulder.rotation.x,
      -1.18 * seatBlend - 0.1,
      blend,
    );
    this.rightElbow.rotation.x = THREE.MathUtils.lerp(
      this.rightElbow.rotation.x,
      -0.42 * seatBlend - 0.15,
      blend,
    );
  }

  /**
   * The driving pose.
   *
   * Emitted at the character's normal 1.0 scale — the seat anchor is placed at
   * the real cushion height, so the figure fits because the joints are bent
   * correctly, not because it has been shrunk.
   *
   * Hip height 0.10 puts the buttocks on the cushion; the thigh rotates to
   * roughly horizontal (-1.50 rad) and the shin drops back to vertical
   * (+1.50 rad), which leaves the feet about 0.33 m below the cushion — the
   * real relationship between a car seat and its floor.
   */
  private applySeatedPose(dt: number): void {
    // GLB path: keep the Idle clip breathing, then fold into the seat.
    if (this.glbMixer) {
      this.playGlb('Idle');
      const act = this.glbActions.get(this.glbCurrent);
      if (act) act.timeScale = 1;
      this.glbMixer.update(dt);
      this.applyGlbSeatedPose();
      return;
    }
    const blend = Math.min(1, dt * 14);

    this.pelvisGroup.position.y = THREE.MathUtils.lerp(this.pelvisGroup.position.y, 0.03, blend);
    this.pelvisGroup.position.z = THREE.MathUtils.lerp(this.pelvisGroup.position.z, -0.04, blend);
    this.pelvisGroup.rotation.set(0, 0, 0);

    // A slight recline, as if resting against the backrest.
    this.torsoGroup.rotation.x = THREE.MathUtils.lerp(this.torsoGroup.rotation.x, 0.2, blend);
    this.torsoGroup.rotation.y = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.y,
      this.steerInput * 0.1,
      blend,
    );
    this.torsoGroup.rotation.z = THREE.MathUtils.lerp(
      this.torsoGroup.rotation.z,
      -this.steerInput * 0.07,
      blend,
    );
    this.headGroup.rotation.y = THREE.MathUtils.lerp(
      this.headGroup.rotation.y,
      this.steerInput * 0.26,
      blend,
    );
    this.headGroup.rotation.x = THREE.MathUtils.lerp(this.headGroup.rotation.x, -0.04, blend);
    this.headGroup.rotation.z = THREE.MathUtils.lerp(this.headGroup.rotation.z, 0, blend);

    // Legs: thigh forward to roughly horizontal, shin back down to vertical.
    this.leftHip.rotation.x = -1.5;
    this.leftHip.rotation.z = 0.1;
    this.leftKnee.rotation.x = 1.5;
    this.leftAnkle.rotation.x = 0.12;

    this.rightHip.rotation.x = -1.5;
    this.rightHip.rotation.z = -0.1;
    this.rightKnee.rotation.x = 1.5;
    this.rightAnkle.rotation.x = 0.12;

    // Arms reach forward and down onto the wheel, tucked inside narrow cabins.
    const reach = -1.12;
    this.leftShoulder.rotation.x = reach - this.steerInput * 0.16;
    this.leftShoulder.rotation.z = 0.08;
    this.leftElbow.rotation.x = -0.45 + Math.max(0, this.steerInput) * 0.24;

    this.rightShoulder.rotation.x = reach + this.steerInput * 0.16;
    this.rightShoulder.rotation.z = -0.08;
    this.rightElbow.rotation.x = -0.45 + Math.max(0, -this.steerInput) * 0.24;
  }

  public playAnimation(name: string, dt: number): void {
    if (this.isSeated) {
      this.applySeatedPose(dt);
      return;
    }
    if (name === 'Crouch') {
      this.speed = 1.4;
      this.isSprinting = false;
      this.isCrouching = true;
    } else if (name === 'Run') {
      this.speed = 6.5;
      this.isSprinting = true;
      this.isCrouching = false;
    } else if (name === 'Walk') {
      this.speed = 2.6;
      this.isSprinting = false;
      this.isCrouching = false;
    } else {
      this.speed = 0;
      this.isSprinting = false;
      this.isCrouching = false;
    }
    this.updateHumanAnimation(dt, this.yaw + Math.PI);
    const crouchScale = this.isCrouching ? 0.72 : 1;
    this.rootVisual.scale.y = THREE.MathUtils.lerp(this.rootVisual.scale.y, crouchScale, Math.min(1, dt * 12));
    this.rootVisual.position.y = THREE.MathUtils.lerp(this.rootVisual.position.y, this.isCrouching ? 0.08 : 0, Math.min(1, dt * 12));
  }
}
