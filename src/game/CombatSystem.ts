import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '../physics/PhysicsWorld';

export type WeaponSlotId = 'm416' | 'mp5' | 'awm' | 'pan';

export interface WeaponSpec {
  slot: 1 | 2 | 3 | 4;
  id: WeaponSlotId;
  name: string;
  shortName: string;
  cooldown: number;
  bodyDamage: number;
  headDamage: number;
  range: number;
  magSize: number;
  startReserve: number;
  reloadSec: number;
  equipSec: number;
  hasScope: boolean;
  isMelee?: boolean;
  tracerColor: number;
}

export const WEAPON_SLOTS: readonly WeaponSpec[] = [
  {
    slot: 1,
    id: 'm416',
    name: 'M416 AR',
    shortName: 'M416',
    cooldown: 0.105,
    bodyDamage: 26,
    headDamage: 56,
    range: 160,
    magSize: 30,
    startReserve: 150,
    reloadSec: 1.35,
    equipSec: 0.55,
    hasScope: false,
    tracerColor: 0xfacc15,
  },
  {
    slot: 2,
    id: 'mp5',
    name: 'MP5 SMG',
    shortName: 'MP5',
    cooldown: 0.072,
    bodyDamage: 19,
    headDamage: 40,
    range: 95,
    magSize: 35,
    startReserve: 175,
    reloadSec: 1.15,
    equipSec: 0.4,
    hasScope: false,
    tracerColor: 0x38bdf8,
  },
  {
    slot: 3,
    id: 'awm',
    name: 'AWM SNIPER',
    shortName: 'AWM',
    cooldown: 0.92,
    bodyDamage: 92,
    headDamage: 195,
    range: 340,
    magSize: 5,
    startReserve: 30,
    reloadSec: 1.75,
    equipSec: 0.78,
    hasScope: true,
    tracerColor: 0xff6b00,
  },
  {
    slot: 4,
    id: 'pan',
    name: 'COMBAT PAN',
    shortName: 'PAN',
    cooldown: 0.42,
    bodyDamage: 48,
    headDamage: 85,
    range: 2.8,
    magSize: 0,
    startReserve: 0,
    reloadSec: 0,
    equipSec: 0.3,
    hasScope: false,
    isMelee: true,
    tracerColor: 0xf8fafc,
  },
];

interface WeaponAmmoState {
  mag: number;
  reserve: number;
}

export class PlayerCombatState {
  public activeSlot: 1 | 2 | 3 | 4 = 1;
  public hp = 100;
  public maxHp = 100;
  public armor = 50;
  public medkits = 3;
  private readonly ammo = new Map<WeaponSlotId, WeaponAmmoState>();

  constructor() {
    this.resetLoadout();
  }

  public get activeWeapon(): WeaponSpec {
    return WEAPON_SLOTS[this.activeSlot - 1] ?? WEAPON_SLOTS[0];
  }

  public getAmmo(id: WeaponSlotId): WeaponAmmoState {
    const state = this.ammo.get(id);
    if (!state) throw new Error(`Missing ammo state for ${id}`);
    return state;
  }

  public resetLoadout(armor = 50): void {
    this.hp = this.maxHp;
    this.armor = armor;
    this.medkits = 3;
    this.activeSlot = 1;
    for (const weapon of WEAPON_SLOTS) {
      this.ammo.set(weapon.id, { mag: weapon.magSize, reserve: weapon.startReserve });
    }
  }

  public applyDamage(rawDamage: number, armorAbsorption = 0.45): number {
    const damage = Math.max(0, rawDamage);
    const absorbed = Math.min(this.armor, damage * armorAbsorption);
    this.armor = Math.max(0, this.armor - absorbed);
    const hpDamage = damage - absorbed;
    this.hp = Math.max(0, this.hp - hpDamage);
    return hpDamage;
  }
}

interface RoamingBot {
  id: number;
  name: string;
  group: THREE.Group;
  pos: THREE.Vector3;
  home: THREE.Vector3;
  patrolTarget: THREE.Vector3;
  yaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnTimer: number;
  fireCooldown: number;
  walkPhase: number;
  avoidWallTimer: number;
}

export interface CombatBotState {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  alive: boolean;
}

interface LootCrate {
  group: THREE.Group;
  pos: THREE.Vector3;
  ttl: number;
  collected: boolean;
}

export interface CombatCallbacks {
  onToast: (msg: string) => void;
  onBotShot: (pos: THREE.Vector3) => void;
  onPlayerDamaged: (dmg: number, attackerName: string) => void;
  onRewardMoney: (amount: number) => void;
}

const BOT_SPAWN_POINTS: Array<[number, number, string]> = [
  [-690, 12, 'ClockTower_Bot1'],
  [-715, -24, 'ClockTower_Bot2'],
  [-655, 28, 'ClockTower_Bot3'],
  [12, 54, 'Chowk_Raider'],
  [-32, -26, 'Mandir_Sniper'],
  [64, -36, 'Villa_Scout'],
  [-252, -238, 'Jaipur_Guard'],
  [258, 240, 'Stadium_Pro'],
];

/**
 * Unified BGMI / Free Fire Combat System:
 * - 4-slot weapon hotbar (M416, MP5, AWM Sniper w/ Scope, Combat Pan)
 * - Magazine + reload, Medkits, Armor/HP HUD, Hitmarkers & Kill Feed
 * - Roaming AI Enemy Bots (Clock Tower & City) dropping Loot Crates
 */
export class CombatSystem {
  public readonly state: PlayerCombatState;
  private readonly physics?: PhysicsWorld;
  public kills = 0;
  public reloadTimer = 0;
  public equipTimer = 0;
  public healTimer = 0;

  private bots: RoamingBot[] = [];
  private crates: LootCrate[] = [];
  private readonly root = new THREE.Group();
  private readonly callbacks: CombatCallbacks;

  private hotbarEl: HTMLElement | null = null;
  private slotEls: HTMLElement[] = [];
  private medkitBtnEl: HTMLElement | null = null;
  private hpFillEl: HTMLElement | null = null;
  private armFillEl: HTMLElement | null = null;
  private hpValEl: HTMLElement | null = null;
  private ammoBigEl: HTMLElement | null = null;
  private killFeedEl: HTMLElement | null = null;
  private hitmarkerEl: HTMLElement | null = null;
  private hitmarkerTimer = 0;
  private statusBannerEl: HTMLElement | null = null;
  private lastHudState = '';
  private wallAvoidanceAccum = 0;
  private wallAvoidanceStep = 0;
  private weaponDamageMultiplier = 1;

  constructor(
    scene: THREE.Scene,
    callbacks: CombatCallbacks,
    state = new PlayerCombatState(),
    physics?: PhysicsWorld,
  ) {
    this.callbacks = callbacks;
    this.state = state;
    this.physics = physics;
    scene.add(this.root);
    this.resetLoadout();
    this.buildHud();
    this.spawnRoamingBots();
  }

  public get activeSlot(): 1 | 2 | 3 | 4 {
    return this.state.activeSlot;
  }
  public set activeSlot(slot: 1 | 2 | 3 | 4) {
    this.state.activeSlot = slot;
  }
  public get hp(): number {
    return this.state.hp;
  }
  public set hp(value: number) {
    this.state.hp = value;
  }
  public get maxHp(): number {
    return this.state.maxHp;
  }
  public get armor(): number {
    return this.state.armor;
  }
  public set armor(value: number) {
    this.state.armor = value;
  }
  public get medkits(): number {
    return this.state.medkits;
  }
  public set medkits(value: number) {
    this.state.medkits = value;
  }

  public setCustomWeaponDamageMultiplier(multiplier: number): void {
    this.weaponDamageMultiplier = THREE.MathUtils.clamp(multiplier, 0.9, 1.4);
  }

  public resetLoadout(): void {
    this.state.resetLoadout();
    this.reloadTimer = 0;
    this.healTimer = 0;
    this.refreshHud();
  }

  public getBotStates(): CombatBotState[] {
    return this.bots.map((bot) => ({
      id: bot.id,
      x: bot.pos.x,
      y: bot.pos.y,
      z: bot.pos.z,
      yaw: bot.yaw,
      hp: bot.hp,
      alive: bot.alive,
    }));
  }

  public applyBotStates(states: CombatBotState[]): void {
    for (const snapshot of states) {
      if (
        !Number.isInteger(snapshot.id) ||
        !Number.isFinite(snapshot.x) ||
        !Number.isFinite(snapshot.y) ||
        !Number.isFinite(snapshot.z) ||
        !Number.isFinite(snapshot.yaw) ||
        !Number.isFinite(snapshot.hp)
      ) {
        continue;
      }
      const bot = this.bots[snapshot.id - 1];
      if (!bot || bot.id !== snapshot.id) continue;
      bot.pos.set(snapshot.x, snapshot.y, snapshot.z);
      bot.yaw = snapshot.yaw;
      bot.hp = THREE.MathUtils.clamp(snapshot.hp, 0, bot.maxHp);
      bot.alive = Boolean(snapshot.alive);
      bot.group.position.set(snapshot.x, snapshot.y, snapshot.z);
      bot.group.rotation.y = snapshot.yaw;
      bot.group.visible = bot.alive;
    }
  }

  public get activeWeapon(): WeaponSpec {
    return WEAPON_SLOTS[this.activeSlot - 1] ?? WEAPON_SLOTS[0];
  }

  public selectSlot(slot: 1 | 2 | 3 | 4): void {
    if (this.activeSlot === slot) return;
    this.activeSlot = slot;
    this.reloadTimer = 0;
    this.equipTimer = this.activeWeapon.equipSec;
    this.refreshHud();
    this.callbacks.onToast(`🔫 Equipping ${this.activeWeapon.name}...`);
  }

  public cycleSlot(dir: 1 | -1): void {
    const next = (((this.activeSlot - 1 + dir) + 4) % 4) + 1;
    this.selectSlot(next as 1 | 2 | 3 | 4);
  }

  public startReload(): boolean {
    const w = this.activeWeapon;
    if (w.isMelee || this.reloadTimer > 0) return false;
    const st = this.state.getAmmo(w.id);
    if (st.mag >= w.magSize || st.reserve <= 0) return false;
    this.reloadTimer = w.reloadSec;
    this.refreshHud();
    return true;
  }

  public startMedkit(): boolean {
    if (this.medkits <= 0 || this.hp >= this.maxHp || this.healTimer > 0) return false;
    this.healTimer = 2.2;
    this.callbacks.onToast('🩹 Using Medkit...');
    this.refreshHud();
    return true;
  }

  public canFire(): boolean {
    if (this.reloadTimer > 0 || this.equipTimer > 0) return false;
    const w = this.activeWeapon;
    if (w.isMelee) return true;
    const st = this.state.getAmmo(w.id);
    if (st.mag <= 0) {
      this.startReload();
      return false;
    }
    return true;
  }

  public consumeShot(): void {
    const w = this.activeWeapon;
    if (w.isMelee) return;
    const st = this.state.getAmmo(w.id);
    if (st.mag > 0) st.mag--;
    if (st.mag === 0 && st.reserve > 0) {
      this.startReload();
    }
    this.refreshHud();
  }

  public applyIncomingDamage(rawDmg: number, attackerName: string): boolean {
    const dmg = this.state.applyDamage(rawDmg);
    this.refreshHud();
    this.callbacks.onPlayerDamaged(dmg, attackerName);
    return this.hp <= 0;
  }

  public showHitmarker(damage: number, headshot: boolean, eliminated: boolean): void {
    this.hitmarkerTimer = 0.22;
    if (this.hitmarkerEl) {
      this.hitmarkerEl.hidden = false;
      this.hitmarkerEl.style.color = headshot ? '#facc15' : eliminated ? '#ef4444' : '#ffffff';
      const numEl = this.hitmarkerEl.querySelector('.combat-dmg-num');
      if (numEl) {
        numEl.textContent = headshot ? `-${Math.round(damage)} HEAD!` : `-${Math.round(damage)}`;
      }
    }
  }

  public pushKillFeed(
    attacker: string,
    weaponName: string,
    victim: string,
    headshot: boolean,
    creatorName?: string,
  ): void {
    if (!this.killFeedEl) return;
    const row = document.createElement('div');
    row.className = 'combat-kill-row';
    row.innerHTML = `<span class="kf-att">${this.escape(attacker)}</span> <span class="kf-wpn">[${this.escape(weaponName)}]</span>${headshot ? ' <span class="kf-hs">🎯</span>' : ''} <span class="kf-vic">${this.escape(victim)}</span>${creatorName ? ` <small>Designed by ${this.escape(creatorName)}</small>` : ''}`;
    this.killFeedEl.prepend(row);
    while (this.killFeedEl.children.length > 4) {
      this.killFeedEl.lastElementChild?.remove();
    }
    window.setTimeout(() => {
      row.remove();
    }, 4500);
  }

  public tryHitBotAlongRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
  ): { hit: boolean; hitPos: THREE.Vector3; killed: boolean; headshot: boolean; botName: string; damage: number } {
    const w = this.activeWeapon;
    const toBot = new THREE.Vector3();
    let bestDist = maxDist;
    let hitBot: RoamingBot | null = null;
    let isHead = false;
    const hitPos = new THREE.Vector3();

    for (const bot of this.bots) {
      if (!bot.alive) continue;
      // Head sphere (y + 1.55, r = 0.32)
      toBot.set(bot.pos.x, bot.pos.y + 1.55, bot.pos.z).sub(origin);
      const projH = toBot.dot(dir);
      if (projH > 0 && projH < bestDist) {
        const dSq = toBot.lengthSq() - projH * projH;
        if (dSq <= 0.32 * 0.32) {
          bestDist = projH;
          hitBot = bot;
          isHead = true;
          hitPos.copy(origin).addScaledVector(dir, projH);
        }
      }
      // Body cylinder (y + 0.92, r = 0.48)
      toBot.set(bot.pos.x, bot.pos.y + 0.92, bot.pos.z).sub(origin);
      const projB = toBot.dot(dir);
      if (projB > 0 && projB < bestDist) {
        const dSq = toBot.lengthSq() - projB * projB;
        if (dSq <= 0.48 * 0.48) {
          bestDist = projB;
          hitBot = bot;
          isHead = false;
          hitPos.copy(origin).addScaledVector(dir, projB);
        }
      }
    }

    if (!hitBot) {
      return { hit: false, hitPos, killed: false, headshot: false, botName: '', damage: 0 };
    }

    const dmg = (isHead ? w.headDamage : w.bodyDamage) * this.weaponDamageMultiplier;
    hitBot.hp = Math.max(0, hitBot.hp - dmg);
    const killed = hitBot.hp <= 0;
    this.showHitmarker(dmg, isHead, killed);

    if (killed) {
      hitBot.alive = false;
      hitBot.group.visible = false;
      hitBot.respawnTimer = 22;
      this.kills++;
      this.spawnLootCrate(hitBot.pos);
      this.pushKillFeed('YOU', w.shortName, hitBot.name, isHead);
      this.callbacks.onRewardMoney(500);
      this.refreshHud();
    }

    return { hit: true, hitPos, killed, headshot: isHead, botName: hitBot.name, damage: dmg };
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    onFoot: boolean,
    battleActive: boolean,
    authoritativeBots = true,
  ): void {
    const hudState = [
      this.hp,
      this.armor,
      this.activeSlot,
      this.medkits,
      ...WEAPON_SLOTS.flatMap((weapon) => {
        const ammo = this.state.getAmmo(weapon.id);
        return [ammo.mag, ammo.reserve];
      }),
    ].join(':');
    if (hudState !== this.lastHudState) this.refreshHud();

    if (this.hotbarEl) {
      this.hotbarEl.hidden = !(onFoot && battleActive);
    }

    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer = Math.max(0, this.hitmarkerTimer - dt);
      if (this.hitmarkerTimer === 0 && this.hitmarkerEl) {
        this.hitmarkerEl.hidden = true;
      }
    }

    if (this.equipTimer > 0) {
      this.equipTimer = Math.max(0, this.equipTimer - dt);
      if (this.statusBannerEl && this.reloadTimer === 0 && this.healTimer === 0) {
        this.statusBannerEl.textContent =
          this.equipTimer > 0 ? `DRAWING ${this.activeWeapon.shortName} ${this.equipTimer.toFixed(1)}s` : '';
      }
    }

    if (this.reloadTimer > 0) {
      this.reloadTimer = Math.max(0, this.reloadTimer - dt);
      if (this.reloadTimer === 0) {
        const w = this.activeWeapon;
        const st = this.state.getAmmo(w.id);
        if (st && w.magSize > 0) {
          const need = w.magSize - st.mag;
          const take = Math.min(need, st.reserve);
          st.mag += take;
          st.reserve = Math.max(0, st.reserve - take) || w.startReserve;
        }
        this.refreshHud();
      } else if (this.statusBannerEl) {
        this.statusBannerEl.textContent = `RELOADING ${this.reloadTimer.toFixed(1)}s`;
      }
    }

    if (this.healTimer > 0) {
      this.healTimer = Math.max(0, this.healTimer - dt);
      if (this.healTimer === 0) {
        if (this.medkits > 0) this.medkits--;
        this.hp = Math.min(this.maxHp, this.hp + 60);
        this.callbacks.onToast('💚 Healed +60 HP');
        this.refreshHud();
      } else if (this.statusBannerEl) {
        this.statusBannerEl.textContent = `MEDKIT ${this.healTimer.toFixed(1)}s`;
      }
    } else if (this.reloadTimer === 0 && this.equipTimer === 0 && this.statusBannerEl) {
      this.statusBannerEl.textContent = '';
    }

    // Update roaming enemy bots
    if (authoritativeBots) this.updateBotWallAvoidance(dt);
    if (authoritativeBots) for (const bot of this.bots) {
      bot.avoidWallTimer = Math.max(0, bot.avoidWallTimer - dt);
      if (!bot.alive) {
        bot.respawnTimer -= dt;
        if (bot.respawnTimer <= 0) {
          bot.alive = true;
          bot.hp = bot.maxHp;
          bot.pos.copy(bot.home);
          bot.group.position.copy(bot.home);
          bot.group.visible = true;
        }
        continue;
      }

      const dx = playerPos.x - bot.pos.x;
      const dz = playerPos.z - bot.pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist < 58 && battleActive && onFoot && this.hp > 0) {
        if (bot.avoidWallTimer <= 0) bot.yaw = Math.atan2(dx, dz);
        bot.group.rotation.y = bot.yaw;

        // Strafe/advance if > 16m
        if (dist > 16) {
          const step = Math.min(dist - 14, 3.6 * dt);
          const moveX = bot.avoidWallTimer > 0 ? Math.sin(bot.yaw) : dx / dist;
          const moveZ = bot.avoidWallTimer > 0 ? Math.cos(bot.yaw) : dz / dist;
          bot.pos.x += moveX * step;
          bot.pos.z += moveZ * step;
          bot.walkPhase += dt * 7;
        } else {
          // Tactical side-strafe while shooting
          const strafe = Math.sin(bot.walkPhase * 0.6) * 2.2 * dt;
          bot.pos.x += (-dz / Math.max(1, dist)) * strafe;
          bot.pos.z += (dx / Math.max(1, dist)) * strafe;
          bot.walkPhase += dt * 4;
        }
        bot.group.position.set(bot.pos.x, bot.pos.y + Math.abs(Math.sin(bot.walkPhase)) * 0.06, bot.pos.z);

        bot.fireCooldown -= dt;
        if (bot.fireCooldown <= 0) {
          bot.fireCooldown = 1.05 + Math.random() * 0.7;
          this.callbacks.onBotShot(bot.pos);
          const hitChance = Math.max(0.18, 0.52 - dist * 0.006);
          if (Math.random() < hitChance) {
            this.applyIncomingDamage(7 + Math.random() * 5, bot.name);
          }
        }
      } else {
        // Gentle patrol around home point
        const tx = bot.patrolTarget.x - bot.pos.x;
        const tz = bot.patrolTarget.z - bot.pos.z;
        const td = Math.hypot(tx, tz);
        if (td < 1.5) {
          bot.patrolTarget.set(
            bot.home.x + (Math.random() - 0.5) * 16,
            bot.home.y,
            bot.home.z + (Math.random() - 0.5) * 16,
          );
        } else if (dist < 140) {
          if (bot.avoidWallTimer <= 0) bot.yaw = Math.atan2(tx, tz);
          bot.group.rotation.y = bot.yaw;
          const moveX = bot.avoidWallTimer > 0 ? Math.sin(bot.yaw) : tx / td;
          const moveZ = bot.avoidWallTimer > 0 ? Math.cos(bot.yaw) : tz / td;
          bot.pos.x += moveX * 2.0 * dt;
          bot.pos.z += moveZ * 2.0 * dt;
          bot.walkPhase += dt * 4.5;
          bot.group.position.set(bot.pos.x, bot.pos.y + Math.abs(Math.sin(bot.walkPhase)) * 0.04, bot.pos.z);
        }
      }
    }

    // Update & collect dropped loot crates
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const c = this.crates[i];
      if (c.collected) continue;
      c.ttl -= dt;
      c.group.rotation.y += dt * 1.4;
      if (c.ttl <= 0) {
        this.root.remove(c.group);
        this.crates.splice(i, 1);
        continue;
      }
      if (
        onFoot &&
        Math.hypot(playerPos.x - c.pos.x, playerPos.z - c.pos.z) < 2.2 &&
        Math.abs(playerPos.y - c.pos.y) < 2.4
      ) {
        c.collected = true;
        this.root.remove(c.group);
        this.crates.splice(i, 1);
        this.armor = Math.min(100, this.armor + 30);
        this.medkits = Math.min(6, this.medkits + 1);
        for (const w of WEAPON_SLOTS) {
          const st = this.state.getAmmo(w.id);
          if (w.magSize > 0) st.reserve += w.magSize * 2;
        }
        this.callbacks.onToast('📦 Looted Crate: +Ammo, +30 Armor, +1 Medkit');
        this.refreshHud();
      }
    }
  }

  private updateBotWallAvoidance(dt: number): void {
    if (!this.physics) return;
    this.wallAvoidanceAccum += dt;
    if (this.wallAvoidanceAccum < 0.1) return;
    this.wallAvoidanceAccum -= 0.1;
    this.wallAvoidanceStep = (this.wallAvoidanceStep + 1) % 3;
    for (const bot of this.bots) {
      if (!bot.alive || bot.id % 3 !== this.wallAvoidanceStep) continue;
      const direction = { x: Math.sin(bot.yaw), y: 0, z: Math.cos(bot.yaw) };
      const ray = new RAPIER.Ray(
        { x: bot.pos.x, y: bot.pos.y + 0.85, z: bot.pos.z },
        direction,
      );
      if (this.physics.world.castRay(ray, 1.5, true)) {
        bot.yaw += bot.id % 2 === 0 ? -0.9 : 0.9;
        bot.avoidWallTimer = 0.45;
      }
    }
  }

  private spawnRoamingBots(): void {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
    const vestMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.55 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xc68b59, roughness: 0.65 });
    const gunMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.7, roughness: 0.35 });

    BOT_SPAWN_POINTS.forEach(([x, z, name], idx) => {
      const g = new THREE.Group();
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.76, 0.32), vestMat);
      torso.position.y = 1.04;
      g.add(torso);
      const legs = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.68, 0.28), bodyMat);
      legs.position.y = 0.34;
      g.add(legs);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), skinMat);
      head.position.y = 1.6;
      g.add(head);
      const gun = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.65), gunMat);
      gun.position.set(0.26, 1.12, 0.32);
      g.add(gun);

      g.position.set(x, 0, z);
      this.root.add(g);
      this.bots.push({
        id: idx + 1,
        name,
        group: g,
        pos: new THREE.Vector3(x, 0, z),
        home: new THREE.Vector3(x, 0, z),
        patrolTarget: new THREE.Vector3(x + 6, 0, z + 6),
        yaw: 0,
        hp: 100,
        maxHp: 100,
        alive: true,
        respawnTimer: 0,
        fireCooldown: 0.8 + Math.random(),
        walkPhase: Math.random() * 6,
        avoidWallTimer: 0,
      });
    });
  }

  private spawnLootCrate(pos: THREE.Vector3): void {
    const g = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 0.45, 0.52),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.25 }),
    );
    box.position.y = 0.25;
    g.add(box);
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 2.2, 8),
      new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.55 }),
    );
    beacon.position.y = 1.25;
    g.add(beacon);
    g.position.set(pos.x, pos.y, pos.z);
    this.root.add(g);
    this.crates.push({ group: g, pos: pos.clone(), ttl: 45, collected: false });
  }

  private buildHud(): void {
    const hud = document.getElementById('hud');
    if (!hud) return;

    const style = document.createElement('style');
    style.textContent = `
      .combat-hotbar { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 6px; z-index: 25; pointer-events: auto; }
      .combat-bars { display: flex; align-items: center; gap: 10px; background: rgba(15,23,42,0.82); padding: 5px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.14); color: #f8fafc; font: 700 12px/1 system-ui,sans-serif; }
      .combat-bar-wrap { width: 110px; height: 7px; background: rgba(255,255,255,0.15); border-radius: 99px; overflow: hidden; }
      .combat-bar-fill { height: 100%; transition: width .12s; }
      .combat-bar-fill.hp { background: linear-gradient(90deg,#ef4444,#22c55e); }
      .combat-bar-fill.arm { background: #38bdf8; }
      .combat-slots { display: flex; gap: 6px; }
      .combat-slot { min-width: 78px; padding: 6px 10px; border-radius: 10px; background: rgba(15,23,42,0.8); border: 1.5px solid rgba(255,255,255,0.16); color: #cbd5e1; font: 700 11px/1.2 system-ui,sans-serif; cursor: pointer; text-align: left; }
      .combat-slot.active { border-color: #f97316; background: rgba(249,115,22,0.22); color: #fff; box-shadow: 0 0 12px rgba(249,115,22,0.35); }
      .combat-slot kbd { background: rgba(255,255,255,0.14); padding: 1px 5px; border-radius: 4px; margin-right: 4px; font-size: 10px; }
      .combat-killfeed { position: fixed; top: 68px; right: 18px; display: flex; flex-direction: column; gap: 5px; z-index: 26; pointer-events: none; }
      .combat-kill-row { background: rgba(15,23,42,0.82); border-left: 3px solid #f97316; color: #f8fafc; padding: 5px 10px; border-radius: 6px; font: 600 12px/1.2 system-ui,sans-serif; }
      .kf-att { color: #38bdf8; } .kf-wpn { color: #facc15; } .kf-vic { color: #f87171; }
      .combat-hitmarker { position: fixed; left: 50%; top: 50%; transform: translate(-50%,-50%); pointer-events: none; z-index: 28; font: 800 16px/1 system-ui,sans-serif; text-shadow: 0 2px 6px rgba(0,0,0,0.85); text-align: center; }
      .combat-dmg-num { font-size: 13px; margin-top: 14px; }
      .combat-status { color: #facc15; font: 700 12px/1 system-ui,sans-serif; text-shadow: 0 1px 4px #000; min-height: 14px; }
    `;
    document.head.appendChild(style);

    const hotbar = document.createElement('div');
    hotbar.className = 'combat-hotbar';
    hotbar.hidden = true;
    hotbar.innerHTML = `
      <div class="combat-status" id="combat-status"></div>
      <div class="combat-bars">
        <span>HP <strong id="combat-hp-val">100</strong></span>
        <div class="combat-bar-wrap"><div id="combat-hp-fill" class="combat-bar-fill hp" style="width:100%"></div></div>
        <span>VEST</span>
        <div class="combat-bar-wrap" style="width:72px"><div id="combat-arm-fill" class="combat-bar-fill arm" style="width:50%"></div></div>
        <span id="combat-ammo-big" style="color:#facc15">30 / 150</span>
      </div>
      <div class="combat-slots"></div>
    `;
    hud.appendChild(hotbar);
    this.hotbarEl = hotbar;
    this.statusBannerEl = hotbar.querySelector('#combat-status');
    this.hpFillEl = hotbar.querySelector('#combat-hp-fill');
    this.armFillEl = hotbar.querySelector('#combat-arm-fill');
    this.hpValEl = hotbar.querySelector('#combat-hp-val');
    this.ammoBigEl = hotbar.querySelector('#combat-ammo-big');

    const slotsRow = hotbar.querySelector('.combat-slots')!;
    for (const w of WEAPON_SLOTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'combat-slot';
      btn.innerHTML = `<div><kbd>${w.slot}</kbd>${w.shortName}</div><div class="slot-sub" style="opacity:.75;font-size:10px"></div>`;
      btn.addEventListener('click', () => this.selectSlot(w.slot));
      slotsRow.appendChild(btn);
      this.slotEls.push(btn);
    }

    const medBtn = document.createElement('button');
    medBtn.type = 'button';
    medBtn.className = 'combat-slot';
    medBtn.innerHTML = `<div><kbd>5</kbd>MEDKIT</div><div class="slot-sub" style="opacity:.75;font-size:10px">x3</div>`;
    medBtn.addEventListener('click', () => this.startMedkit());
    slotsRow.appendChild(medBtn);
    this.medkitBtnEl = medBtn;

    const kf = document.createElement('div');
    kf.className = 'combat-killfeed';
    hud.appendChild(kf);
    this.killFeedEl = kf;

    const hm = document.createElement('div');
    hm.className = 'combat-hitmarker';
    hm.hidden = true;
    hm.innerHTML = `<div>✕</div><div class="combat-dmg-num"></div>`;
    hud.appendChild(hm);
    this.hitmarkerEl = hm;

    this.refreshHud();
  }

  private refreshHud(): void {
    this.lastHudState = [
      this.hp,
      this.armor,
      this.activeSlot,
      this.medkits,
      ...WEAPON_SLOTS.flatMap((weapon) => {
        const ammo = this.state.getAmmo(weapon.id);
        return [ammo.mag, ammo.reserve];
      }),
    ].join(':');
    if (this.hpFillEl) this.hpFillEl.style.width = `${Math.max(0, Math.min(100, this.hp))}%`;
    if (this.armFillEl) this.armFillEl.style.width = `${Math.max(0, Math.min(100, this.armor))}%`;
    if (this.hpValEl) this.hpValEl.textContent = `${Math.round(this.hp)}`;
    const active = this.activeWeapon;
    const st = this.state.getAmmo(active.id);
    if (this.ammoBigEl) {
      this.ammoBigEl.textContent = active.isMelee ? 'MELEE' : `${st?.mag ?? 0} / ${st?.reserve ?? 0}`;
    }
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const w = WEAPON_SLOTS[i];
      const el = this.slotEls[i];
      if (!el) continue;
      el.classList.toggle('active', this.activeSlot === w.slot);
      const sub = el.querySelector('.slot-sub');
      const wst = this.state.getAmmo(w.id);
      if (sub) sub.textContent = w.isMelee ? '∞' : `${wst?.mag ?? 0}/${wst?.reserve ?? 0}`;
    }
    if (this.medkitBtnEl) {
      const sub = this.medkitBtnEl.querySelector('.slot-sub');
      if (sub) sub.textContent = `x${this.medkits}`;
    }
  }

  private escape(s: string): string {
    return s.replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[ch] ?? ch));
  }
}
