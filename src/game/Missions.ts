import * as THREE from 'three';

/**
 * Dynamic missions / contracts + live sandbox systems:
 *  - Contracts (HUD-triggered): C-17 Airlift Delivery (₹50,000) and
 *    Barrier Breaker (₹20,000, smash 2 toll barriers in 90 s).
 *  - Police / Wanted: wanted stars UI, radar traps, and AI interceptors
 *    that chase you while you're hot (pays an evade bonus when you clear).
 *  - Stunt combo: sustained drifts and big jumps build a live score with a
 *    2x/3x/5x cash multiplier that banks when the combo ends.
 *
 * Follows the GtaSystems pattern: self-contained DOM overlay + injected CSS.
 */

export interface MissionsCallbacks {
  toast(msg: string, durationSec?: number): void;
  /** Positive = payout, negative = fine. Updates the persistent wallet. */
  award(amount: number, msg: string): void;
  /** → GtaSystems.reportCrash — escalates wanted heat. */
  reportCrime(intensity: number): void;
  /** A police interceptor rammed the player: push the vehicle + crash FX. */
  policeBump(fromX: number, fromZ: number): void;
  /** An interceptor was destroyed — GameApp plays the explosion FX here. */
  copDestroyed(x: number, z: number): void;
  /** Reset the wanted-heat accumulator (police toggle). */
  clearWanted(): void;
}

export interface MissionsContext {
  dt: number;
  playerPos: THREE.Vector3;
  driving: boolean;
  vehicleSpeed: number; // m/s
  drifting: boolean;
  wantedLevel: number; // 0..5 from GtaSystems
  wasted: boolean;
  /** Active C-17 pose when one exists (mission flight tracking). */
  c17: { x: number; y: number; z: number; speed: number } | null;
  cargoCount: number;
  aircraft: boolean;
}

type ContractId = 'c17' | 'tollbreak';

interface ContractDef {
  id: ContractId;
  title: string;
  payout: number;
  desc: string;
}

const CONTRACTS: ContractDef[] = [
  {
    id: 'c17',
    title: 'C-17 Airlift Delivery',
    payout: 50000,
    desc: 'Drive a car into the C-17 hold, close the ramp, then fly to Yas Marina or the 2 km Runway and land.',
  },
  {
    id: 'tollbreak',
    title: 'Barrier Breaker',
    payout: 20000,
    desc: 'Smash through 2 toll barriers at speed (over 90 km/h) within 90 seconds.',
  },
];

const RADAR_TRAPS: ReadonlyArray<{ x: number; z: number }> = [
  { x: 0, z: -390 }, // North Gateway approach to Yas Marina
  { x: 135, z: 500 }, // Airport road
  { x: 240, z: -250 }, // East highway
];
const RADAR_SPEED_MS = 40; // 144 km/h
const RADAR_FINE = 1000;

interface Cop {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  lightRed: THREE.Mesh;
  lightBlue: THREE.Mesh;
  yaw: number;
  bumpCd: number;
  flash: number;
  hp: number;
  hitFlash: number;
  ramCd: number;
}

export class Missions {
  private readonly scene: THREE.Scene;
  private readonly cb: MissionsCallbacks;
  private readonly group = new THREE.Group();

  // ---- contracts ----------------------------------------------------------
  private activeId: ContractId | null = null;
  private c17Stage: 'load' | 'fly' = 'load';
  private tollCount = 0;
  private tollTimer = 0;
  private readonly acceptedAt = new Map<ContractId, number>();

  // ---- wanted / police ----------------------------------------------------
  private readonly radarMarkers: Array<{ group: THREE.Group; mat: THREE.MeshBasicMaterial; cd: number }> = [];
  private readonly cops: Cop[] = [];
  private peakLevel = 0;
  private starsCache = -1;
  private copSpawnCd = 0;
  /** Persisted toggle: OFF = no patrols, no stars, no radar fines. */
  private policeOn = (() => {
    try {
      return localStorage.getItem('mi_police') !== '0';
    } catch {
      return true;
    }
  })();

  // ---- stunt combo --------------------------------------------------------
  private comboScore = 0;
  private comboTimer = 0;
  private comboBankedTotal = 0;
  private comboHudCache = '';
  private prevDriving = false;

  // ---- HUD ----------------------------------------------------------------
  private readonly styleEl: HTMLStyleElement;
  private readonly starsEl: HTMLDivElement;
  private readonly comboEl: HTMLDivElement;
  private readonly comboFillEl: HTMLDivElement;
  private readonly comboTextEl: HTMLDivElement;
  private readonly contractsBtn: HTMLButtonElement;
  private readonly policeBtn: HTMLButtonElement;
  private readonly panelEl: HTMLDivElement;
  private readonly panelBody: HTMLDivElement;
  private panelOpen = false;
  private panelCache = '';
  private disposed = false;

  constructor(scene: THREE.Scene, cb: MissionsCallbacks) {
    this.scene = scene;
    this.cb = cb;
    this.scene.add(this.group);

    // ---- radar trap visuals ------------------------------------------------
    const poleGeo = new THREE.CylinderGeometry(0.18, 0.22, 6, 6);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.4 });
    const boardGeo = new THREE.BoxGeometry(2.4, 1.4, 0.18);
    const signGeo = new THREE.BoxGeometry(1.6, 0.9, 0.12);
    for (const t of RADAR_TRAPS) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 3;
      pole.castShadow = true;
      g.add(pole);
      const mat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
      const board = new THREE.Mesh(boardGeo, mat);
      board.position.y = 6;
      g.add(board);
      const sign = new THREE.Mesh(signGeo, new THREE.MeshStandardMaterial({ color: 0x111827, emissive: 0x334155 }));
      sign.position.set(0, 4.7, 0.15);
      g.add(sign);
      g.position.set(t.x, 0, t.z);
      this.group.add(g);
      this.radarMarkers.push({ group: g, mat, cd: 0 });
    }

    // ---- HUD: wanted stars -------------------------------------------------
    this.styleEl = document.createElement('style');
    this.styleEl.id = 'missions-styles';
    this.styleEl.textContent = `
      #wanted-stars {
        position: fixed; top: 8px; left: 50%; transform: translateX(-50%);
        display: none; gap: 3px; z-index: 45; pointer-events: none;
        font-size: 26px; letter-spacing: 2px;
        text-shadow: 0 0 8px rgba(0,0,0,.9), 0 0 14px rgba(239,68,68,.5);
        font-family: ui-monospace, Consolas, monospace;
      }
      #wanted-stars.visible { display: flex; }
      #wanted-stars .star { color: #475569; }
      #wanted-stars .star.on { color: #fbbf24; }
      #stunt-combo {
        position: fixed; bottom: 168px; left: 50%; transform: translateX(-50%);
        display: none; flex-direction: column; align-items: center; gap: 3px;
        z-index: 40; pointer-events: none; min-width: 240px;
        font-family: ui-monospace, Consolas, monospace; text-shadow: 0 1px 4px rgba(0,0,0,.9);
      }
      #stunt-combo.visible { display: flex; }
      #stunt-combo .mult {
        font-size: 30px; font-weight: 900; color: #fde047;
        filter: drop-shadow(0 0 8px rgba(253,224,71,.55));
      }
      #stunt-combo .mult.x2 { color: #a5f3fc; filter: drop-shadow(0 0 8px rgba(34,211,238,.55)); }
      #stunt-combo .mult.x5 { color: #fda4af; filter: drop-shadow(0 0 8px rgba(244,63,94,.6)); }
      #stunt-combo .sub { font-size: 13px; font-weight: 700; color: #e2e8f0; }
      #stunt-combo .bar {
        width: 220px; height: 6px; border-radius: 4px; overflow: hidden;
        background: rgba(15,23,42,.8); border: 1px solid rgba(148,163,184,.35);
      }
      #stunt-combo .bar i { display: block; height: 100%; background: linear-gradient(90deg,#22d3ee,#fde047); width: 0%; }
      #hud-contracts-btn { }
      #contracts-panel {
        position: fixed; top: 118px; left: 12px; width: 300px; display: none;
        background: rgba(9,13,22,.95); border: 1px solid rgba(34,211,238,.45);
        border-radius: 12px; padding: 12px 14px; z-index: 46;
        color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif;
        box-shadow: 0 12px 40px rgba(0,0,0,.55);
      }
      #contracts-panel.open { display: block; }
      #contracts-panel h3 { margin: 0 0 8px; font-size: 15px; color: #22d3ee; letter-spacing: .4px; }
      #contracts-panel .contract {
        border: 1px solid rgba(148,163,184,.3); border-radius: 10px;
        padding: 9px 10px; margin-bottom: 8px; background: rgba(30,41,59,.45);
      }
      #contracts-panel .contract.active { border-color: #facc15; background: rgba(71,49,10,.35); }
      #contracts-panel .contract .t { font-size: 13px; font-weight: 800; color: #f8fafc; }
      #contracts-panel .contract .p { font-size: 12px; color: #fde047; font-weight: 800; }
      #contracts-panel .contract .d { font-size: 11.5px; color: #94a3b8; margin: 4px 0 6px; line-height: 1.45; }
      #contracts-panel .contract .prog { font-size: 12px; color: #a5f3fc; font-weight: 700; margin-bottom: 6px; }
      #contracts-panel button {
        cursor: pointer; font-size: 12px; font-weight: 700; border-radius: 7px;
        border: 1px solid rgba(34,211,238,.5); background: rgba(8,145,178,.35);
        color: #ecfeff; padding: 5px 12px; font-family: inherit;
      }
      #contracts-panel button.secondary { border-color: rgba(148,163,184,.4); background: rgba(71,85,105,.35); color: #cbd5e1; }
      #contracts-panel button:disabled { opacity: .45; cursor: default; }
      #contracts-panel .note { font-size: 11px; color: #64748b; margin-top: 4px; }
    `;
    document.head.appendChild(this.styleEl);

    this.starsEl = document.createElement('div');
    this.starsEl.id = 'wanted-stars';
    this.starsEl.innerHTML = '<span class="star">★</span>'.repeat(5);
    document.body.appendChild(this.starsEl);

    this.comboEl = document.createElement('div');
    this.comboEl.id = 'stunt-combo';
    this.comboEl.innerHTML = `
      <div class="mult">×1</div>
      <div class="sub">0 pts</div>
      <div class="bar"><i></i></div>
    `;
    document.body.appendChild(this.comboEl);
    this.comboFillEl = this.comboEl.querySelector('.bar i')!;
    this.comboTextEl = this.comboEl.querySelector('.sub')!;

    // contracts button + panel
    this.contractsBtn = document.createElement('button');
    this.contractsBtn.id = 'hud-contracts-btn';
    this.contractsBtn.type = 'button';
    this.contractsBtn.className = 'pill mic-btn';
    this.contractsBtn.title = 'Missions & Contracts (M)';
    this.contractsBtn.textContent = '📋 Contracts (M)';
    const topLeft = document.querySelector('.hud-top-left');
    topLeft?.insertBefore(this.contractsBtn, topLeft.querySelector('#hud-controls-btn'));
    this.contractsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.contractsBtn.blur();
      this.togglePanel();
    });

    this.policeBtn = document.createElement('button');
    this.policeBtn.id = 'hud-police-btn';
    this.policeBtn.type = 'button';
    this.policeBtn.className = 'pill mic-btn';
    this.policeBtn.title = 'Toggle police patrols & wanted stars (saved)';
    this.policeBtn.textContent = this.policeOn ? '🚔 Police: ON' : '🚔 Police: OFF';
    topLeft?.insertBefore(this.policeBtn, topLeft.querySelector('#hud-controls-btn'));
    this.policeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.policeBtn.blur();
      this.togglePolice();
    });

    this.panelEl = document.createElement('div');
    this.panelEl.id = 'contracts-panel';
    this.panelBody = document.createElement('div');
    this.panelEl.appendChild(this.panelBody);
    document.body.appendChild(this.panelEl);

    window.addEventListener('keydown', this.onKey);
    window.addEventListener('mi-panel-open', this.onOtherPanel as EventListener);
  }

  private onOtherPanel = (e: Event): void => {
    const detail = (e as CustomEvent<string>).detail;
    if (detail !== 'missions' && this.panelOpen) this.togglePanel(false);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'KeyM' || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA') return;
    // let Battle Royale / other overlays keep their own keys
    this.togglePanel();
  };

  public togglePanel(force?: boolean): void {
    this.panelOpen = force ?? !this.panelOpen;
    this.panelEl.classList.toggle('open', this.panelOpen);
    if (this.panelOpen) {
      window.dispatchEvent(new CustomEvent('mi-panel-open', { detail: 'missions' }));
      this.renderPanel(true);
    }
  }

  /** Persisted on/off switch for the whole police system. */
  private togglePolice(): void {
    this.policeOn = !this.policeOn;
    try {
      localStorage.setItem('mi_police', this.policeOn ? '1' : '0');
    } catch { /* private mode */ }
    this.policeBtn.textContent = this.policeOn ? '🚔 Police: ON' : '🚔 Police: OFF';
    this.cb.clearWanted();
    if (!this.policeOn) {
      while (this.cops.length > 0) this.removeCop(this.cops.pop()!);
      this.peakLevel = 0;
      this.copSpawnCd = 0;
      this.starsCache = -1;
      this.starsEl.classList.remove('visible');
      this.cb.toast('🚔 Police OFF — no patrols, no wanted stars, no radar fines.', 3);
    } else {
      this.cb.toast('🚔 Police ON — patrols & wanted stars active.', 3);
    }
  }

  // ---- contract API (called from GameApp) ---------------------------------

  /** Ramp toggled: cargo may have been secured or released. */
  public notifyCargo(count: number): void {
    if (this.activeId !== 'c17') return;
    if (this.c17Stage === 'load' && count >= 1) {
      this.c17Stage = 'fly';
      this.cb.toast('📦 Cargo secured — fly the C-17 to Yas Marina or the 2 km Runway and LAND to deliver!', 4.5);
      this.renderPanel(true);
    } else if (this.c17Stage === 'fly' && count === 0) {
      this.c17Stage = 'load';
      this.cb.toast('⚠️ Cargo unloaded in transit — reload a vehicle and close the ramp!', 3.5);
      this.renderPanel(true);
    }
  }

  /** A toll barrier was smashed through at speed. */
  public onBarrierSmash(): void {
    if (this.activeId !== 'tollbreak') return;
    this.tollCount++;
    if (this.tollCount >= 2) {
      const def = CONTRACTS.find((c) => c.id === 'tollbreak')!;
      this.completeContract(def);
    } else {
      this.cb.toast(`💥 Barrier smashed! ${this.tollCount}/2 — keep going!`, 2.5);
      this.renderPanel(true);
    }
  }

  // ---- frame update --------------------------------------------------------

  public update(ctx: MissionsContext): void {
    if (this.disposed) return;
    const { dt } = ctx;

    // combo: leaving the vehicle banks the run
    if (this.prevDriving && !ctx.driving && this.comboScore > 0) this.bankCombo();
    this.prevDriving = ctx.driving;

    if (this.policeOn) {
      this.updateWanted(dt, ctx);
      this.updateRadar(dt, ctx);
    } else if (this.cops.length > 0 || this.peakLevel > 0) {
      // police switched off — stand everything down immediately
      while (this.cops.length > 0) this.removeCop(this.cops.pop()!);
      this.peakLevel = 0;
    }
    this.updateContractTick(dt, ctx);
    this.updateCombo(dt, ctx);
    this.updateStarsHud(ctx);
    if (this.panelOpen) this.renderPanel(false);
  }

  // ---- wanted / police -----------------------------------------------------

  private updateWanted(dt: number, ctx: MissionsContext): void {
    const level = ctx.wantedLevel;

    // Stand down only when heat is fully gone — dropping3→2 must not make a
    // cop vanish mid-chase (that read as a pop/clash). Spawns trickle in one
    // at a time so a heat spike doesn't pile three cars on top of you.
    if (level === 0) {
      while (this.cops.length > 0) this.removeCop(this.cops.pop()!);
    } else if (!ctx.wasted && this.cops.length < Math.min(level, 3)) {
      this.copSpawnCd = Math.max(0, this.copSpawnCd - dt);
      if (this.copSpawnCd <= 0) {
        this.spawnCop(ctx.playerPos);
        this.copSpawnCd = 0.8;
      }
    } else {
      this.copSpawnCd = Math.max(0, this.copSpawnCd - dt);
    }

    if (level > 0) {
      if (level > this.peakLevel) this.peakLevel = level;
    } else if (this.peakLevel > 0) {
      // heat fully decayed after a spree — pay the evade bonus once
      const bonus = 5000 * this.peakLevel;
      if (ctx.wasted) {
        this.cb.toast('💀 WASTED — evade bonus lost!', 3);
        this.comboScore = 0; // being busted also drops the stunt combo
        this.comboTimer = 0;
      } else {
        this.cb.award(bonus, `🚨 WANTED LEVEL CLEARED — ₹${bonus.toLocaleString('en-IN')} evade bonus!`);
      }
      this.peakLevel = 0;
    }

    // chase steering
    for (const cop of this.cops) {
      cop.flash += dt;
      const t = (cop.flash * 4) % 2 < 1;
      (cop.lightRed.material as THREE.MeshBasicMaterial).color.setHex(t ? 0xef4444 : 0x7f1d1d);
      (cop.lightBlue.material as THREE.MeshBasicMaterial).color.setHex(t ? 0x1e3a8a : 0x3b82f6);
      cop.lightRed.visible = t;
      cop.lightBlue.visible = !t;

      // hit flash decays back to the livery
      if (cop.hitFlash > 0) {
        cop.hitFlash = Math.max(0, cop.hitFlash - dt);
        cop.bodyMat.emissive.setHex(cop.hitFlash > 0 ? 0x8b1a1a : 0x000000);
      }

      const px = ctx.playerPos.x, pz = ctx.playerPos.z;
      let dx = px - cop.group.position.x;
      let dz = pz - cop.group.position.z;
      let dist = Math.hypot(dx, dz);
      if (dist > 0.01) {
        dx /= dist;
        dz /= dist;
      }
      const speed = THREE.MathUtils.clamp(ctx.vehicleSpeed + 8, 20, 44);
      cop.group.position.x += dx * speed * dt;
      cop.group.position.z += dz * speed * dt;
      // follow the player everywhere they can drive: world edges, the Yas
      // zone (z −900) and the 2 km runway corridor (z → 2050)
      cop.group.position.x = THREE.MathUtils.clamp(cop.group.position.x, -455, 455);
      cop.group.position.z = THREE.MathUtils.clamp(cop.group.position.z, -900, 2050);

      // never sit inside the player's car — hold a standoff radius
      dx = px - cop.group.position.x;
      dz = pz - cop.group.position.z;
      dist = Math.hypot(dx, dz);
      const minSep = 5.4;
      if (dist < minSep && dist > 0.001) {
        cop.group.position.x -= (dx / dist) * (minSep - dist);
        cop.group.position.z -= (dz / dist) * (minSep - dist);
        dist = minSep;
      }

      const targetYaw = Math.atan2(dx, dz);
      let dy = targetYaw - cop.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      cop.yaw += dy * Math.min(1, dt * 5);
      cop.group.rotation.y = cop.yaw;

      cop.bumpCd = Math.max(0, cop.bumpCd - dt);
      if (ctx.driving && dist < minSep + 0.8 && cop.bumpCd <= 0) {
        cop.bumpCd = 1.6;
        this.cb.policeBump(cop.group.position.x, cop.group.position.z);
      }

      // ramming them at speed damages the interceptor (they can be destroyed)
      cop.ramCd = Math.max(0, cop.ramCd - dt);
      if (ctx.driving && dist < minSep + 1.4 && ctx.vehicleSpeed > 13 && cop.ramCd <= 0) {
        cop.ramCd = 1.1;
        this.damageCop(cop, 40);
      }
    }

    // keep interceptors from stacking inside each other
    for (let i = 0; i < this.cops.length; i++) {
      for (let j = i + 1; j < this.cops.length; j++) {
        const a = this.cops[i].group.position;
        const b = this.cops[j].group.position;
        const dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d < 4.4 && d > 0.001) {
          const push = (4.4 - d) / 2;
          a.x -= (dx / d) * push;
          a.z -= (dz / d) * push;
          b.x += (dx / d) * push;
          b.z += (dz / d) * push;
        }
      }
    }
  }

  /** Damage an interceptor; destroys it (and pays out) when hp runs out. */
  private damageCop(cop: Cop, dmg: number): void {
    const idx = this.cops.indexOf(cop);
    if (idx < 0) return; // already destroyed
    cop.hp -= dmg;
    cop.hitFlash = 0.14;
    cop.bodyMat.emissive.setHex(0x8b1a1a);
    this.cb.reportCrime(0.3); // assaulting police escalates the heat
    if (cop.hp > 0) return;
    this.cops.splice(idx, 1);
    const { x, z } = cop.group.position;
    this.removeCop(cop);
    this.cb.award(2500, '🚓 Interceptor destroyed! +₹2,500');
    this.cb.copDestroyed(x, z); // explosion FX (cop is already gone — no recursion)
  }

  /**
   * Battle-shot / missile ray hit test against interceptors. Returns the hit
   * point (so the tracer can end there) or null.
   */
  public damageCopAlongRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    dmg: number,
  ): THREE.Vector3 | null {
    let best = maxDist;
    let hit: THREE.Vector3 | null = null;
    for (const cop of this.cops) {
      const p = cop.group.position;
      const toX = p.x - origin.x, toY = 1.2 - origin.y, toZ = p.z - origin.z;
      const proj = toX * dir.x + toY * dir.y + toZ * dir.z;
      if (proj <= 0.5 || proj >= best) continue;
      const pt = origin.clone().addScaledVector(dir, proj);
      const d = Math.hypot(pt.x - p.x, pt.z - p.z);
      if (d < 2.5 && Math.abs(pt.y - 1.2) < 2.2) {
        best = proj;
        hit = pt;
      }
    }
    if (hit) {
      // damage the cop this ray actually hit (nearest wins)
      let target: Cop | null = null;
      let targetD = Infinity;
      for (const cop of this.cops) {
        const p = cop.group.position;
        const d = Math.hypot(hit.x - p.x, hit.z - p.z);
        if (d < 2.5 && d < targetD) { targetD = d; target = cop; }
      }
      if (target) this.damageCop(target, dmg);
    }
    return hit;
  }

  /** Grenade / missile blast damage against interceptors. */
  public damageCopsInRadius(x: number, z: number, radius: number, dmg: number): void {
    for (const cop of [...this.cops]) {
      const p = cop.group.position;
      if (Math.hypot(p.x - x, p.z - z) <= radius) this.damageCop(cop, dmg);
    }
  }

  private spawnCop(near: THREE.Vector3): void {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      metalness: 0.5,
      roughness: 0.35,
      emissive: 0x000000,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.1, 4.4), bodyMat);
    body.position.y = 0.85;
    body.castShadow = true;
    group.add(body);
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(2.04, 0.4, 2.6),
      new THREE.MeshStandardMaterial({ color: 0x111827, metalness: 0.4, roughness: 0.5 }),
    );
    stripe.position.set(0, 0.7, -0.4);
    group.add(stripe);
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(1.7, 0.7, 2.0),
      new THREE.MeshStandardMaterial({ color: 0x1f2937, metalness: 0.6, roughness: 0.3 }),
    );
    cabin.position.set(0, 1.7, -0.2);
    group.add(cabin);
    const lightRed = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 0.28, 0.5),
      new THREE.MeshBasicMaterial({ color: 0xef4444 }),
    );
    lightRed.position.set(-0.45, 2.18, -0.2);
    group.add(lightRed);
    const lightBlue = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 0.28, 0.5),
      new THREE.MeshBasicMaterial({ color: 0x3b82f6 }),
    );
    lightBlue.position.set(0.45, 2.18, -0.2);
    group.add(lightBlue);

    // spawn 65–95 m away at a random bearing — never right on top of you
    const ang = Math.random() * Math.PI * 2;
    const dist = 65 + Math.random() * 30;
    group.position.set(
      THREE.MathUtils.clamp(near.x + Math.sin(ang) * dist, -445, 445),
      0,
      THREE.MathUtils.clamp(near.z + Math.cos(ang) * dist, -890, 2040),
    );
    this.group.add(group);
    this.cops.push({
      group,
      bodyMat,
      lightRed,
      lightBlue,
      yaw: 0,
      bumpCd: 0.8,
      flash: Math.random(),
      hp: 100,
      hitFlash: 0,
      ramCd: 0.5,
    });
  }

  private removeCop(cop: Cop): void {
    cop.group.removeFromParent();
    cop.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
  }

  private updateRadar(dt: number, ctx: MissionsContext): void {
    for (const trap of this.radarMarkers) {
      trap.cd = Math.max(0, trap.cd - dt);
      const dx = ctx.playerPos.x - trap.group.position.x;
      const dz = ctx.playerPos.z - trap.group.position.z;
      const near = Math.hypot(dx, dz) < 16;
      const hot = ctx.driving && ctx.vehicleSpeed > RADAR_SPEED_MS;
      if (near && hot && trap.cd <= 0) {
        trap.cd = 25;
        const kmh = Math.round(ctx.vehicleSpeed * 3.6);
        this.cb.reportCrime(0.55);
        this.cb.award(-RADAR_FINE, `📡 RADAR TRAP ${kmh} km/h — ₹${RADAR_FINE.toLocaleString('en-IN')} fine!`);
        (trap.mat as THREE.MeshBasicMaterial).color.setHex(0xfbbf24);
        window.setTimeout(() => {
          if (!this.disposed) (trap.mat as THREE.MeshBasicMaterial).color.setHex(0xef4444);
        }, 1200);
      }
    }
  }

  // ---- contracts -----------------------------------------------------------

  private updateContractTick(dt: number, ctx: MissionsContext): void {
    if (this.activeId === 'c17' && this.c17Stage === 'load' && ctx.cargoCount >= 1) {
      // cargo may already have been secured before the contract was accepted
      this.c17Stage = 'fly';
      this.cb.toast('📦 Cargo secured — fly the C-17 to Yas Marina or the 2 km Runway and LAND to deliver!', 4.5);
      this.renderPanel(true);
    }
    if (this.activeId === 'tollbreak') {
      this.tollTimer -= dt;
      if (this.tollTimer <= 0) {
        this.cb.toast('⌛ Barrier Breaker FAILED — time ran out!', 3);
        this.activeId = null;
        this.tollCount = 0;
        this.renderPanel(true);
      }
    } else if (this.activeId === 'c17' && this.c17Stage === 'fly' && ctx.c17) {
      const c = ctx.c17;
      const atYas = Math.hypot(c.x - 0, c.z - -620) < 60;
      const atRunway = Math.abs(c.x - 135) < 70 && c.z > 440 && c.z < 2060;
      const landed = c.y < 9 && c.speed < 14;
      if ((atYas || atRunway) && landed) {
        const def = CONTRACTS.find((x) => x.id === 'c17')!;
        this.completeContract(def, atYas ? 'Yas Marina' : '2 km Runway');
      }
    }
  }

  private completeContract(def: ContractDef, where?: string): void {
    this.activeId = null;
    this.c17Stage = 'load';
    this.tollCount = 0;
    this.acceptedAt.delete(def.id);
    this.cb.award(
      def.payout,
      `✅ ${def.title} COMPLETE${where ? ` (${where})` : ''} — ₹${def.payout.toLocaleString('en-IN')} paid!`,
    );
    this.renderPanel(true);
  }

  public acceptContract(id: ContractId): void {
    if (this.activeId && this.activeId !== id) {
      this.cb.toast('📋 Finish or abandon your current contract first.', 2.5);
      return;
    }
    if (this.activeId === id) return;
    const def = CONTRACTS.find((c) => c.id === id)!;
    this.activeId = id;
    this.acceptedAt.set(id, performance.now());
    if (id === 'c17') {
      this.c17Stage = 'load';
      this.cb.toast(`📋 Contract: ${def.title} — load a vehicle into the C-17 (press K at its ramp).`, 4.5);
    } else {
      this.tollCount = 0;
      this.tollTimer = 90;
      this.cb.toast(`📋 Contract: ${def.title} — smash 2 toll barriers FAST (90s)!`, 4);
    }
    this.renderPanel(true);
  }

  public abandonContract(): void {
    if (!this.activeId) return;
    this.cb.toast('📋 Contract abandoned.', 2);
    this.activeId = null;
    this.c17Stage = 'load';
    this.tollCount = 0;
    this.renderPanel(true);
  }

  // ---- stunt combo ---------------------------------------------------------

  private updateCombo(dt: number, ctx: MissionsContext): void {
    if (ctx.wasted && this.comboScore > 0) {
      this.comboScore = 0;
      this.comboTimer = 0;
      this.cb.toast('💀 COMBO LOST!', 2);
    }
    if (ctx.driving && !ctx.aircraft && ctx.drifting && ctx.vehicleSpeed > 6) {
      this.comboScore += ctx.vehicleSpeed * dt * 4;
      this.comboTimer = 2.4;
    }
    if (this.comboScore > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.bankCombo();
    }
    this.updateComboHud();
  }

  /** A jump landed (GameApp: justLanded with real air time). */
  public onJump(airTimeSec: number): void {
    if (airTimeSec < 0.3) return;
    const pts = Math.round(airTimeSec * 600);
    this.comboScore += pts;
    this.comboTimer = 2.6;
    if (airTimeSec >= 0.7) {
      this.cb.toast(`🌪 BIG AIR ${airTimeSec.toFixed(1)}s +${pts} pts!`, 2.2);
    }
    this.updateComboHud();
  }

  /** Hard crash ends (and banks) the combo. */
  public onCrash(): void {
    if (this.comboScore > 0) this.bankCombo();
  }

  private bankCombo(): void {
    const score = Math.round(this.comboScore);
    const mult = this.multiplierFor(score);
    const cash = Math.floor((score * mult) / 4);
    this.comboScore = 0;
    this.comboTimer = 0;
    if (cash > 0) {
      this.comboBankedTotal += cash;
      this.cb.award(cash, `🔥 Stunt combo banked: ${score} pts × ${mult} = ₹${cash.toLocaleString('en-IN')}`);
    }
    this.updateComboHud();
  }

  private multiplierFor(score: number): number {
    if (score >= 4000) return 5;
    if (score >= 1500) return 3;
    if (score >= 500) return 2;
    return 1;
  }

  private updateComboHud(): void {
    const score = Math.round(this.comboScore);
    if (score <= 0) {
      if (this.comboEl.classList.contains('visible')) {
        this.comboEl.classList.remove('visible');
        this.comboHudCache = '';
      }
      return;
    }
    const mult = this.multiplierFor(score);
    const nextAt = mult === 1 ? 500 : mult === 2 ? 1500 : mult === 3 ? 4000 : 4000;
    const prevAt = mult === 1 ? 0 : mult === 2 ? 500 : mult === 3 ? 1500 : 4000;
    const pct = mult === 5 ? 100 : Math.min(100, ((score - prevAt) / (nextAt - prevAt)) * 100);
    const key = `${score}|${mult}|${Math.round(pct)}`;
    if (key === this.comboHudCache) return;
    this.comboHudCache = key;
    this.comboEl.classList.add('visible');
    const multEl = this.comboEl.querySelector('.mult')!;
    multEl.textContent = `×${mult}`;
    multEl.className = `mult${mult >= 5 ? ' x5' : mult === 2 ? ' x2' : ''}`;
    this.comboTextEl.textContent = `${score.toLocaleString('en-IN')} pts  •  cash ₹${Math.floor((score * mult) / 4).toLocaleString('en-IN')}`;
    this.comboFillEl.style.width = `${pct}%`;
  }

  // ---- HUD helpers ---------------------------------------------------------

  private updateStarsHud(ctx: MissionsContext): void {
    const level = this.policeOn ? ctx.wantedLevel : 0;
    if (level === this.starsCache) return;
    this.starsCache = level;
    this.starsEl.classList.toggle('visible', level > 0);
    const stars = this.starsEl.querySelectorAll('.star');
    stars.forEach((s, i) => s.classList.toggle('on', i < level));
  }

  private renderPanel(force: boolean): void {
    const parts: string[] = [];
    parts.push('<h3>📋 Missions & Contracts</h3>');
    if (!this.activeId) {
      parts.push(`<div class="note">No active contract — pick one below. One at a time.</div>`);
    }
    for (const def of CONTRACTS) {
      const active = this.activeId === def.id;
      let prog = '';
      if (active && def.id === 'c17') {
        prog = `<div class="prog">${this.c17Stage === 'load' ? 'Stage 1/2: load a car & close the C-17 ramp (K)' : 'Stage 2/2: fly to Yas Marina or the 2 km Runway and land'}</div>`;
      } else if (active && def.id === 'tollbreak') {
        prog = `<div class="prog">Smashed ${this.tollCount}/2 — ${Math.max(0, Math.ceil(this.tollTimer))}s left</div>`;
      }
      parts.push(`
        <div class="contract${active ? ' active' : ''}">
          <div class="t">${def.title}</div>
          <div class="p">Payout ₹${def.payout.toLocaleString('en-IN')}</div>
          <div class="d">${def.desc}</div>
          ${prog}
          ${
            active
              ? `<button type="button" class="secondary" data-act="abandon">Abandon</button>`
              : `<button type="button" data-act="accept" data-id="${def.id}"${this.activeId ? ' disabled' : ''}>Accept</button>`
          }
        </div>`,
      );
    }
    parts.push(
      `<div class="note">Wanted stars rise with speeding, radar traps &amp; smashed barriers — interceptors chase you (shoot, ram or blast them for ₹2,500 each); clearing a spree pays up to ₹25,000.</div>`,
      `<div class="note">Drifts &amp; jumps build the stunt combo (up to ×5) — it banks automatically.</div>`,
    );
    const html = parts.join('');
    if (!force && html === this.panelCache) return;
    this.panelCache = html;
    this.panelBody.innerHTML = html;
    this.panelBody.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const el = e.currentTarget as HTMLElement;
        const act = el.dataset.act;
        if (act === 'accept') this.acceptContract(el.dataset.id as ContractId);
        else if (act === 'abandon') this.abandonContract();
      });
    });
  }

  public dispose(): void {
    this.disposed = true;
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('mi-panel-open', this.onOtherPanel as EventListener);
    this.group.removeFromParent();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material | THREE.Material[]) instanceof Array
          ? (m.material as THREE.Material[]).forEach((x) => x.dispose())
          : (m.material as THREE.Material).dispose();
      }
    });
    for (const cop of this.cops) this.removeCop(cop);
    this.cops.length = 0;
    this.starsEl.remove();
    this.comboEl.remove();
    this.panelEl.remove();
    this.contractsBtn.remove();
    this.policeBtn.remove();
    this.styleEl.remove();
  }
}
