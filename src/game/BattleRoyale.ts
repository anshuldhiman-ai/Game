import * as THREE from 'three';
import type { InputState } from '../types';
import { PlayerCombatState, WEAPON_SLOTS, type WeaponSlotId } from './CombatSystem';

export type BrPhase = 'idle' | 'dropship' | 'skydiving' | 'playing' | 'victory' | 'eliminated';
export type BrWeaponId = WeaponSlotId;

export interface BrWeaponSpec {
  id: BrWeaponId;
  name: string;
  cooldown: number;
  bodyDamage: number;
  headDamage: number;
  range: number;
  hasScope: boolean;
}

function brWeaponSpec(id: BrWeaponId): BrWeaponSpec {
  const weapon = WEAPON_SLOTS.find((entry) => entry.id === id)!;
  return {
    id: weapon.id,
    name: weapon.name,
    cooldown: weapon.cooldown,
    bodyDamage: weapon.bodyDamage,
    headDamage: weapon.headDamage,
    range: weapon.range,
    hasScope: weapon.hasScope,
  };
}

export const BR_WEAPONS: Record<BrWeaponId, BrWeaponSpec> = {
  m416: brWeaponSpec('m416'),
  mp5: brWeaponSpec('mp5'),
  awm: brWeaponSpec('awm'),
  pan: brWeaponSpec('pan'),
};

type LootKind = 'm416' | 'awm' | 'mp5' | 'armor' | 'medkit' | 'chai' | 'jerrycan';

interface LootItem {
  id: number;
  kind: LootKind;
  label: string;
  mesh: THREE.Group;
  pos: THREE.Vector3;
  collected: boolean;
}

interface BrBot {
  id: number;
  name: string;
  group: THREE.Group;
  pos: THREE.Vector3;
  yaw: number;
  hp: number;
  alive: boolean;
  fireCooldown: number;
  walkPhase: number;
  patrolTarget: THREE.Vector3;
}

const ZONE_PHASES: Array<{ radius: number; duration: number; dmgPerSec: number }> = [
  { radius: 400, duration: 32, dmgPerSec: 1.5 },
  { radius: 260, duration: 28, dmgPerSec: 3.0 },
  { radius: 150, duration: 24, dmgPerSec: 5.0 },
  { radius: 75, duration: 20, dmgPerSec: 8.0 },
  { radius: 26, duration: 16, dmgPerSec: 12.0 },
  { radius: 6, duration: 14, dmgPerSec: 18.0 },
];

const LOOT_SPOTS: Array<[number, number, number, LootKind]> = [
  // India Gate & Central Plaza
  [10, 0.7, 94, 'm416'],
  [-12, 0.7, 94, 'armor'],
  [0, 0.7, 74, 'medkit'],
  // 8 Accessible Multi-Storey Homes (Ground & Upper Floors!)
  [-48, 0.7, 46, 'mp5'],
  [-48, 4.3, 46, 'awm'],
  [-58, 0.7, -26, 'armor'],
  [54, 0.7, 46, 'm416'],
  [54, 4.3, 46, 'medkit'],
  [56, 0.7, -36, 'chai'],
  [-46, 0.7, -96, 'awm'],
  [48, 0.7, -96, 'armor'],
  // Taj Charbagh & Gateway
  [0, 0.7, -26, 'medkit'],
  [14, 0.7, -48, 'chai'],
  [-14, 0.7, -48, 'mp5'],
  // Hawa Mahal, Cricket Stadium & Charminar
  [-256, 0.7, -242, 'awm'],
  [-264, 0.7, -242, 'armor'],
  [265, 0.7, 250, 'm416'],
  [255, 0.7, 240, 'medkit'],
  [260, 0.7, -236, 'armor'],
  [266, 0.7, -244, 'chai'],
  // Airport Hangar & Bharat Petroleum
  [164, 0.7, 92, 'awm'],
  [160, 0.7, 54, 'jerrycan'],
  [54, 0.7, 68, 'jerrycan'],
  [-120, 0.7, 14, 'medkit'],
];

const BOT_NAMES = [
  'Vikram_OP',
  'Rohan_99',
  'KabirX',
  'ArjunPro',
  'SherDil',
  'TejasAce',
  'SuryaGG',
  'Veer Rajput',
  'KaranYT',
  'Nawab_77',
];

export interface BrCallbacks {
  onToast: (msg: string) => void;
  onHitFlash: (msg: string) => void;
  onBotShot: (pos: THREE.Vector3) => void;
  onRefuelNearby: () => boolean;
}

export class BattleRoyaleManager {
  public phase: BrPhase = 'idle';
  public kills = 0;
  private readonly combatState: PlayerCombatState;
  public energyTimer = 0;
  public parachuteOpen = false;
  public skyPos = new THREE.Vector3();
  public skyVelY = 0;

  public zoneCenter = new THREE.Vector2(0, 0);
  public zoneRadius = 400;
  public nextZoneRadius = 260;
  public zonePhaseIndex = 0;
  public zoneTimer = 32;
  public aliveCount = 11;

  private readonly scene: THREE.Scene;
  private readonly callbacks: BrCallbacks;
  private readonly root = new THREE.Group();
  private readonly dropship: THREE.Group;
  private readonly parachute: THREE.Group;
  private readonly stormWall: THREE.Mesh;

  private dropshipT = 0;
  private dropshipStart = new THREE.Vector3(-340, 148, -320);
  private dropshipEnd = new THREE.Vector3(340, 148, 320);
  private lootItems: LootItem[] = [];
  private bots: BrBot[] = [];
  private nextLootId = 1;
  private stormTickAccum = 0;
  private matchStartTime = 0;

  constructor(scene: THREE.Scene, callbacks: BrCallbacks, combatState: PlayerCombatState) {
    this.scene = scene;
    this.callbacks = callbacks;
    this.combatState = combatState;
    this.root.visible = false;
    this.scene.add(this.root);

    this.dropship = this.buildDropship();
    this.root.add(this.dropship);

    this.parachute = this.buildParachute();
    this.parachute.visible = false;
    this.root.add(this.parachute);

    const stormGeo = new THREE.CylinderGeometry(1, 1, 240, 48, 1, true);
    const stormMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.stormWall = new THREE.Mesh(stormGeo, stormMat);
    this.stormWall.position.y = 120;
    this.root.add(this.stormWall);
  }

  public startMatch(): void {
    this.clearMatchEntities();
    this.root.visible = true;
    this.phase = 'dropship';
    this.combatState.resetLoadout(25);
    this.kills = 0;
    this.weapon = 'm416';
    this.energyTimer = 0;
    this.parachuteOpen = false;
    this.parachute.visible = false;
    this.dropship.visible = true;
    this.dropshipT = 0;
    this.dropshipStart.set(-340, 148, -320);
    this.dropshipEnd.set(340, 148, 320);
    this.skyPos.copy(this.dropshipStart);
    this.skyVelY = 0;

    this.zoneCenter.set(12, 8);
    this.zonePhaseIndex = 0;
    this.zoneRadius = ZONE_PHASES[0].radius;
    this.nextZoneRadius = ZONE_PHASES[1].radius;
    this.zoneTimer = ZONE_PHASES[0].duration;
    this.matchStartTime = performance.now();

    this.spawnAllLoot();
    this.spawnBots();
    this.aliveCount = this.bots.length + 1;
    this.callbacks.onToast('🪂 BATTLE ROYALE STARTED! Press SPACE to Jump!');
  }

  public stopMatch(): void {
    this.phase = 'idle';
    this.root.visible = false;
    this.parachute.visible = false;
    this.clearMatchEntities();
  }

  public eliminateByPlayer(attackerName: string): void {
    if (this.phase !== 'playing' && this.phase !== 'skydiving') return;
    this.phase = 'eliminated';
    this.parachute.visible = false;
    this.callbacks.onHitFlash(`ELIMINATED BY ${attackerName.toUpperCase()}`);
  }

  public getWeaponSpec(): BrWeaponSpec {
    return BR_WEAPONS[this.weapon];
  }

  public get hp(): number {
    return this.combatState.hp;
  }
  public set hp(value: number) {
    this.combatState.hp = value;
  }
  public get armor(): number {
    return this.combatState.armor;
  }
  public set armor(value: number) {
    this.combatState.armor = value;
  }
  public get weapon(): BrWeaponId {
    return this.combatState.activeWeapon.id;
  }
  public set weapon(id: BrWeaponId) {
    const weapon = WEAPON_SLOTS.find((entry) => entry.id === id);
    if (weapon) this.combatState.activeSlot = weapon.slot;
  }

  public getDropshipPose(): { pos: THREE.Vector3; yaw: number } {
    const dir = new THREE.Vector3().subVectors(this.dropshipEnd, this.dropshipStart);
    return {
      pos: this.dropship.position.clone(),
      yaw: Math.atan2(dir.x, dir.z),
    };
  }

  public applyDamage(amount: number, sourceLabel = 'ENEMY FIRE'): void {
    if (this.phase !== 'playing' && this.phase !== 'skydiving') return;
    this.combatState.applyDamage(amount, 0.65);
    this.callbacks.onHitFlash(`${sourceLabel}! (-${Math.round(amount)})`);
    if (this.hp <= 0) {
      this.phase = 'eliminated';
      this.parachute.visible = false;
    }
  }

  public tryHitBotAlongRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    bodyDmg: number,
    headDmg: number,
  ): { hit: boolean; killed: boolean; headshot: boolean; hitPos: THREE.Vector3 } {
    const hitPos = new THREE.Vector3();
    if (this.phase === 'idle') return { hit: false, killed: false, headshot: false, hitPos };

    let bestDist = maxDist;
    let bestBot: BrBot | null = null;
    let bestHead = false;

    for (const bot of this.bots) {
      if (!bot.alive) continue;
      const toBot = new THREE.Vector3(bot.pos.x - origin.x, bot.pos.y + 1.05 - origin.y, bot.pos.z - origin.z);
      const proj = toBot.dot(dir);
      if (proj <= 0 || proj > bestDist) continue;
      const closest = origin.clone().addScaledVector(dir, proj);
      const horizDist = Math.hypot(closest.x - bot.pos.x, closest.z - bot.pos.z);
      const dy = closest.y - bot.pos.y;
      if (horizDist < 0.38 && dy >= 0 && dy <= 1.95) {
        bestDist = proj;
        bestBot = bot;
        bestHead = dy >= 1.45;
        hitPos.copy(closest);
      }
    }

    if (!bestBot) return { hit: false, killed: false, headshot: false, hitPos };

    const dmg = bestHead ? headDmg : bodyDmg;
    bestBot.hp -= dmg;
    if (bestBot.hp <= 0) {
      bestBot.alive = false;
      bestBot.group.visible = false;
      this.kills++;
      this.aliveCount = Math.max(1, this.bots.filter((b) => b.alive).length + 1);
      // Drop medkit & armor on elimination
      this.spawnLootItem('medkit', bestBot.pos.x - 0.6, 0.7, bestBot.pos.z);
      this.spawnLootItem('armor', bestBot.pos.x + 0.6, 0.7, bestBot.pos.z);
      if (this.aliveCount === 1 && this.phase === 'playing') {
        this.phase = 'victory';
      }
      return { hit: true, killed: true, headshot: bestHead, hitPos };
    }
    return { hit: true, killed: false, headshot: bestHead, hitPos };
  }

  public checkBotVehicleImpact(vehPos: THREE.Vector3, speedMps: number): number {
    if (this.phase === 'idle' || Math.abs(speedMps) < 4 || vehPos.y > 4) return 0;
    let killsNow = 0;
    for (const bot of this.bots) {
      if (!bot.alive) continue;
      const d = Math.hypot(bot.pos.x - vehPos.x, bot.pos.z - vehPos.z);
      if (d < 2.4) {
        bot.alive = false;
        bot.group.visible = false;
        this.kills++;
        killsNow++;
        this.spawnLootItem('medkit', bot.pos.x, 0.7, bot.pos.z);
      }
    }
    if (killsNow > 0) {
      this.aliveCount = Math.max(1, this.bots.filter((b) => b.alive).length + 1);
      if (this.aliveCount === 1 && this.phase === 'playing') {
        this.phase = 'victory';
      }
    }
    return killsNow;
  }

  public update(
    dt: number,
    input: InputState,
    playerPos: THREE.Vector3,
    camYaw: number,
    inVehicle: boolean,
  ): void {
    if (this.phase === 'idle') return;

    if (this.energyTimer > 0) this.energyTimer = Math.max(0, this.energyTimer - dt);

    // 1. Dropship Flight
    if (this.phase === 'dropship') {
      this.dropshipT = Math.min(1, this.dropshipT + dt / 32);
      this.dropship.position.lerpVectors(this.dropshipStart, this.dropshipEnd, this.dropshipT);
      const dir = new THREE.Vector3().subVectors(this.dropshipEnd, this.dropshipStart);
      this.dropship.rotation.y = Math.atan2(dir.x, dir.z);
      this.skyPos.copy(this.dropship.position).add(new THREE.Vector3(0, -3.5, 0));

      if (input.jump || input.interactPressed || this.dropshipT >= 0.96) {
        this.phase = 'skydiving';
        this.skyVelY = -6;
        this.parachuteOpen = false;
        this.callbacks.onToast('🪂 FREEFALL! Press SPACE to open Parachute');
      }
      return;
    }

    // 2. Skydiving & Parachute Glide
    if (this.phase === 'skydiving') {
      if (input.jump && !this.parachuteOpen) {
        this.parachuteOpen = true;
        this.parachute.visible = true;
        this.callbacks.onToast('🪂 PARACHUTE DEPLOYED!');
      }
      if (!this.parachuteOpen && this.skyPos.y <= 34) {
        this.parachuteOpen = true;
        this.parachute.visible = true;
      }

      const targetFall = this.parachuteOpen ? -7.2 : -18.5;
      this.skyVelY = THREE.MathUtils.lerp(this.skyVelY, targetFall, Math.min(1, dt * 4));
      this.skyPos.y += this.skyVelY * dt;

      const fwdX = -Math.sin(camYaw);
      const fwdZ = -Math.cos(camYaw);
      const rightX = Math.cos(camYaw);
      const rightZ = -Math.sin(camYaw);
      const moveZ = (input.forward ? 1 : 0) - (input.backward ? 1 : 0);
      const moveX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const glideSpeed = this.parachuteOpen ? 24 : 18;
      this.skyPos.x += (fwdX * moveZ + rightX * moveX) * glideSpeed * dt;
      this.skyPos.z += (fwdZ * moveZ + rightZ * moveX) * glideSpeed * dt;

      this.parachute.position.set(this.skyPos.x, this.skyPos.y + 2.35, this.skyPos.z);
      this.parachute.rotation.y = camYaw;

      if (this.skyPos.y <= 1.2) {
        this.skyPos.y = 0.5;
        this.phase = 'playing';
        this.parachuteOpen = false;
        this.parachute.visible = false;
        this.callbacks.onToast('⚔️ LANDED! Loot homes & eliminate rivals!');
      }
    }

    // Keep dropship flying off into distance
    if (this.dropshipT < 1) {
      this.dropshipT = Math.min(1, this.dropshipT + dt / 32);
      this.dropship.position.lerpVectors(this.dropshipStart, this.dropshipEnd, this.dropshipT);
      if (this.dropshipT >= 1) this.dropship.visible = false;
    }

    if (this.phase !== 'playing') return;

    // 3. Safe Zone Shrinking
    const currentSpec = ZONE_PHASES[Math.min(this.zonePhaseIndex, ZONE_PHASES.length - 1)];
    this.zoneTimer -= dt;
    if (this.zoneTimer <= 0 && this.zonePhaseIndex < ZONE_PHASES.length - 1) {
      this.zonePhaseIndex++;
      const next = ZONE_PHASES[this.zonePhaseIndex];
      this.zoneTimer = next.duration;
      this.nextZoneRadius = ZONE_PHASES[Math.min(this.zonePhaseIndex + 1, ZONE_PHASES.length - 1)].radius;
      this.callbacks.onToast(`⚠️ SAFE ZONE PHASE ${this.zonePhaseIndex + 1} SHRINKING!`);
    }
    this.zoneRadius = THREE.MathUtils.lerp(
      this.zoneRadius,
      currentSpec.radius,
      Math.min(1, dt * 0.12),
    );
    this.stormWall.position.x = this.zoneCenter.x;
    this.stormWall.position.z = this.zoneCenter.y;
    this.stormWall.scale.set(this.zoneRadius, 1, this.zoneRadius);

    // Storm damage if player outside zone
    const distFromZone = Math.hypot(playerPos.x - this.zoneCenter.x, playerPos.z - this.zoneCenter.y);
    if (distFromZone > this.zoneRadius) {
      this.stormTickAccum += dt;
      if (this.stormTickAccum >= 1.0) {
        this.stormTickAccum = 0;
        this.applyDamage(currentSpec.dmgPerSec, 'OUTSIDE SAFE ZONE');
      }
    } else {
      this.stormTickAccum = 0;
    }

    // 4. Loot Pickup Rotation & Collection
    const t = (performance.now() - this.matchStartTime) * 0.0025;
    for (const item of this.lootItems) {
      if (item.collected) continue;
      item.mesh.rotation.y = t;
      item.mesh.position.y = item.pos.y + Math.sin(t * 2 + item.id) * 0.14;
      if (!inVehicle && item.pos.distanceTo(playerPos) < 2.2) {
        this.collectLoot(item);
      }
    }

    // 5. AI BR Rivals
    this.updateBots(dt, playerPos);

    if (this.aliveCount <= 1 && this.phase === 'playing') {
      this.phase = 'victory';
    }
  }

  public drawOnMinimap(
    ctx: CanvasRenderingContext2D,
    toMap: (wx: number, wz: number) => [number, number],
    scale: number,
  ): void {
    if (this.phase === 'idle') return;
    const [zx, zy] = toMap(this.zoneCenter.x, this.zoneCenter.y);
    // Current storm wall (orange-blue)
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.88)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(zx, zy, this.zoneRadius * scale, 0, Math.PI * 2);
    ctx.stroke();

    // Next safe zone (white dashed)
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(zx, zy, this.nextZoneRadius * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Nearby uncollected loot dots
    for (const item of this.lootItems) {
      if (item.collected) continue;
      const [lx, ly] = toMap(item.pos.x, item.pos.z);
      ctx.fillStyle = item.kind === 'awm' ? '#a855f7' : item.kind === 'medkit' ? '#22c55e' : '#facc15';
      ctx.fillRect(lx - 1.5, ly - 1.5, 3, 3);
    }
  }

  private collectLoot(item: LootItem): void {
    item.collected = true;
    item.mesh.visible = false;
    switch (item.kind) {
      case 'medkit':
        this.hp = Math.min(100, this.hp + 60);
        this.callbacks.onToast('🩹 +60 HP Medkit Used!');
        break;
      case 'chai':
        this.hp = Math.min(100, this.hp + 25);
        this.energyTimer = 16;
        this.callbacks.onToast('☕ Energy Chai! +25 HP & Speed Boost');
        break;
      case 'armor':
        this.armor = Math.min(100, this.armor + 65);
        this.callbacks.onToast('🛡️ Level-3 Bulletproof Vest Equipped!');
        break;
      case 'awm':
        this.weapon = 'awm';
        this.callbacks.onToast('🎯 AWM Sniper Equipped! (Right-Click ADS Scope)');
        break;
      case 'mp5':
        this.weapon = 'mp5';
        this.callbacks.onToast('🔫 MP5 Rapid SMG Equipped!');
        break;
      case 'm416':
        this.weapon = 'm416';
        this.callbacks.onToast('🔫 M416 Assault Rifle Equipped!');
        break;
      case 'jerrycan':
        this.callbacks.onRefuelNearby();
        this.callbacks.onToast('⛽ Jerrycan Collected!');
        break;
    }
  }

  private updateBots(dt: number, playerPos: THREE.Vector3): void {
    for (const bot of this.bots) {
      if (!bot.alive) continue;

      const distToZone = Math.hypot(bot.pos.x - this.zoneCenter.x, bot.pos.z - this.zoneCenter.y);
      if (distToZone > this.zoneRadius) {
        bot.patrolTarget.set(this.zoneCenter.x, 0, this.zoneCenter.y);
      } else if (bot.pos.distanceTo(bot.patrolTarget) < 5) {
        const ang = Math.random() * Math.PI * 2;
        const r = Math.random() * Math.max(15, this.zoneRadius * 0.7);
        bot.patrolTarget.set(this.zoneCenter.x + Math.cos(ang) * r, 0, this.zoneCenter.y + Math.sin(ang) * r);
      }

      const toPlayer = new THREE.Vector3().subVectors(playerPos, bot.pos);
      const distPlayer = Math.hypot(toPlayer.x, toPlayer.z);

      if (distPlayer < 46 && playerPos.y < 14) {
        bot.yaw = Math.atan2(toPlayer.x, toPlayer.z);
        bot.fireCooldown -= dt;
        if (bot.fireCooldown <= 0) {
          bot.fireCooldown = 1.15 + Math.random() * 0.85;
          this.callbacks.onBotShot(bot.pos);
          if (Math.random() < 0.45) {
            this.applyDamage(6 + Math.random() * 5, bot.name);
          }
        }
      } else {
        const dx = bot.patrolTarget.x - bot.pos.x;
        const dz = bot.patrolTarget.z - bot.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 1) {
          bot.yaw = Math.atan2(dx, dz);
          const spd = 4.6;
          bot.pos.x += (dx / d) * spd * dt;
          bot.pos.z += (dz / d) * spd * dt;
          bot.walkPhase += dt * 7;
        }
      }

      bot.group.position.copy(bot.pos);
      bot.group.rotation.y = bot.yaw;
    }
  }

  private spawnAllLoot(): void {
    for (const [x, y, z, kind] of LOOT_SPOTS) {
      this.spawnLootItem(kind, x, y, z);
    }
  }

  private spawnLootItem(kind: LootKind, x: number, y: number, z: number): void {
    const colorMap: Record<LootKind, number> = {
      m416: 0xf59e0b,
      awm: 0xa855f7,
      mp5: 0x38bdf8,
      armor: 0x3b82f6,
      medkit: 0x22c55e,
      chai: 0xf97316,
      jerrycan: 0xef4444,
    };
    const g = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.58, 0.36, 0.58),
      new THREE.MeshStandardMaterial({
        color: colorMap[kind],
        emissive: colorMap[kind],
        emissiveIntensity: 0.65,
        roughness: 0.35,
      }),
    );
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.62, 16),
      new THREE.MeshBasicMaterial({ color: colorMap[kind], side: THREE.DoubleSide, transparent: true, opacity: 0.55 }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.35;
    g.add(box, ring);
    g.position.set(x, y, z);
    this.root.add(g);

    this.lootItems.push({
      id: this.nextLootId++,
      kind,
      label: kind.toUpperCase(),
      mesh: g,
      pos: new THREE.Vector3(x, y, z),
      collected: false,
    });
  }

  private spawnBots(): void {
    for (let i = 0; i < BOT_NAMES.length; i++) {
      const ang = (i / BOT_NAMES.length) * Math.PI * 2;
      const rad = 75 + (i % 3) * 55;
      const bx = Math.cos(ang) * rad;
      const bz = Math.sin(ang) * rad;
      const botGroup = this.buildBotMesh(i);
      botGroup.position.set(bx, 0, bz);
      this.root.add(botGroup);

      this.bots.push({
        id: i + 1,
        name: BOT_NAMES[i],
        group: botGroup,
        pos: new THREE.Vector3(bx, 0, bz),
        yaw: ang + Math.PI,
        hp: 100,
        alive: true,
        fireCooldown: 1 + Math.random(),
        walkPhase: Math.random() * 6,
        patrolTarget: new THREE.Vector3(0, 0, 0),
      });
    }
  }

  private buildBotMesh(seed: number): THREE.Group {
    const g = new THREE.Group();
    const vestColors = [0x1e293b, 0x334155, 0x7c2d12, 0x14532d, 0x312e81];
    const bodyMat = new THREE.MeshStandardMaterial({ color: vestColors[seed % vestColors.length], roughness: 0.7 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xc68642, roughness: 0.65 });
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.45, metalness: 0.3 });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.72, 0.32), bodyMat);
    torso.position.y = 1.05;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), skinMat);
    head.position.y = 1.62;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), helmetMat);
    helmet.position.y = 1.64;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.7, 0.28), helmetMat);
    legs.position.y = 0.35;
    const gun = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.65), helmetMat);
    gun.position.set(0.24, 1.18, 0.35);

    g.add(torso, head, helmet, legs, gun);
    return g;
  }

  private buildDropship(): THREE.Group {
    const g = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.55, roughness: 0.4 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.45 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 3.6, 22), hullMat);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(26, 0.45, 4.5), hullMat);
    wing.position.set(0, 1.2, 1.5);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.45, 5.2, 4.2), accentMat);
    tail.position.set(0, 3.4, -9.2);
    const hTail = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.35, 2.4), hullMat);
    hTail.position.set(0, 5.2, -9.6);
    g.add(body, wing, tail, hTail);
    return g;
  }

  private buildParachute(): THREE.Group {
    const g = new THREE.Group();
    const saffron = new THREE.MeshBasicMaterial({ color: 0xf97316, side: THREE.DoubleSide });
    const white = new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide });
    const green = new THREE.MeshBasicMaterial({ color: 0x16a34a, side: THREE.DoubleSide });
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });

    const s1 = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.15, 2.2), saffron);
    s1.position.set(-1.25, 2.1, 0);
    s1.rotation.z = 0.28;
    const s2 = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.15, 2.2), white);
    s2.position.set(0, 2.32, 0);
    const s3 = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.15, 2.2), green);
    s3.position.set(1.25, 2.1, 0);
    s3.rotation.z = -0.28;
    g.add(s1, s2, s3);

    for (const sx of [-1.4, 1.4]) {
      for (const sz of [-0.7, 0.7]) {
        const line = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 2.2, 4), lineMat);
        line.position.set(sx * 0.55, 1.05, sz * 0.45);
        line.rotation.z = sx * -0.24;
        g.add(line);
      }
    }
    return g;
  }

  private clearMatchEntities(): void {
    for (const item of this.lootItems) this.root.remove(item.mesh);
    this.lootItems = [];
    for (const bot of this.bots) this.root.remove(bot.group);
    this.bots = [];
  }
}
