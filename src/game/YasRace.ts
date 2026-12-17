import * as THREE from 'three';

/**
 * Yas Marina F1 time-trial: start/finish + 12 sector gates, live lap timer
 * with sector splits, and a room-wide leaderboard (localStorage records +
 * realtime lap broadcasts from the room).
 *
 * Gate coordinates were extracted offline from yas_marina.glb (the
 * PaletteMaterial002 track ribbon) by tools/gen-yas-checkpoints.mjs — see
 * tools/yas-checkpoints.json. Lap length ≈ 778 m, gates ≈ 65 m apart.
 */
const BASE_CHECKPOINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: 77, z: -689 },
  { x: 77.7, z: -669 },
  { x: 25, z: -644 },
  { x: -5.2, z: -605.2 },
  { x: -32.6, z: -658.6 },
  { x: -44.3, z: -632.3 },
  { x: -77, z: -606.4 },
  { x: -78.5, z: -561 },
  { x: -101, z: -588.7 },
  { x: -85, z: -646.8 },
  { x: -46, z: -685 },
  { x: 16.3, z: -687 },
];
// The circuit was re-fitted from a 360m to a 600m footprint — transform the
// offline-extracted gates by the same factor around the circuit centre.
const YAS_FIT_K = 600 / 360;
const YAS_CENTER_Z = -620;
const CHECKPOINTS: ReadonlyArray<{ x: number; z: number }> = BASE_CHECKPOINTS.map((cp) => ({
  x: +(cp.x * YAS_FIT_K).toFixed(1),
  z: +(YAS_CENTER_Z + (cp.z - YAS_CENTER_Z) * YAS_FIT_K).toFixed(1),
}));
const GATE_RADIUS = 24;
const RECORDS_KEY = 'mi_yas_records';
const MAX_RECORDS = 10;

export interface YasRaceCallbacks {
  toast(msg: string, durationSec?: number): void;
  reward(amount: number, msg: string): void;
  /** Wired to MultiplayerClient.sendLapTime. */
  sendLap(lapMs: number, sectors: number[], playerName: string): void;
  /** Wired to MultiplayerClient.sendRaceStart. */
  sendRaceStart(playerName: string): void;
}

interface LapRecord {
  n: string;
  ms: number;
}

function formatLap(ms: number): string {
  const totalSec = ms / 1000;
  const m = Math.floor(totalSec / 60);
  const s = totalSec - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

function loadRecords(): LapRecord[] {
  try {
    const raw = localStorage.getItem(RECORDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is LapRecord => Boolean(e) && typeof (e as LapRecord).n === 'string' && typeof (e as LapRecord).ms === 'number')
      .sort((a, b) => a.ms - b.ms)
      .slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
}

export class YasRace {
  private readonly scene: THREE.Scene;
  private readonly cb: YasRaceCallbacks;
  private readonly playerName: string;
  private readonly group = new THREE.Group();
  private readonly gateRings: THREE.Mesh[] = [];
  private readonly gatePillars: THREE.Mesh[] = [];

  // Lap state: nextGate 0 = waiting to cross start/finish to begin a lap.
  private nextGate = 0;
  private lapActive = false;
  private lapStartMs = 0;
  private sectorStartMs = 0;
  private readonly sectorSplits: number[] = []; // completed sector times (ms)
  private lastLapMs = 0;
  private bestLapMs = 0;
  private lapsDone = 0;

  private records: LapRecord[] = loadRecords();
  /** Room leaderboard: peer id → best lap this session. */
  private readonly roomBoard = new Map<string, { name: string; ms: number; sectors: number[] }>();

  // HUD
  private readonly styleEl: HTMLStyleElement;
  private readonly hudEl: HTMLDivElement;
  private readonly timeEl: HTMLDivElement;
  private readonly splitEls: HTMLSpanElement[] = [];
  private readonly metaEl: HTMLDivElement;
  private readonly gateEl: HTMLDivElement;
  private readonly boardBtn: HTMLButtonElement;
  private readonly boardEl: HTMLDivElement;
  private readonly boardBody: HTMLDivElement;
  private hudCache = '';
  private boardOpen = false;
  private inCircuit = false;
  private disposed = false;

  // last known player position for segment-crossing tests
  private readonly lastPos = new THREE.Vector3();
  private hasLastPos = false;

  constructor(scene: THREE.Scene, playerName: string, cb: YasRaceCallbacks) {
    this.scene = scene;
    this.playerName = playerName;
    this.cb = cb;
    this.bestLapMs = this.records[0]?.ms ?? 0;

    // ---- gate visuals ------------------------------------------------------
    const ringGeo = new THREE.TorusGeometry(GATE_RADIUS * 0.72, 0.55, 8, 40);
    ringGeo.rotateX(Math.PI / 2);
    const pillarGeo = new THREE.CylinderGeometry(0.45, 0.45, 7, 8);
    for (let i = 0; i < CHECKPOINTS.length; i++) {
      const cp = CHECKPOINTS[i];
      const prev = CHECKPOINTS[(i - 1 + CHECKPOINTS.length) % CHECKPOINTS.length];
      const next = CHECKPOINTS[(i + 1) % CHECKPOINTS.length];
      const dir = new THREE.Vector2(next.x - prev.x, next.z - prev.z).normalize();
      const perp = new THREE.Vector2(-dir.y, dir.x);

      const isStart = i === 0;
      const color = isStart ? 0xfacc15 : 0x22d3ee;
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: isStart ? 0.9 : 0.55,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, mat);
      ring.position.set(cp.x, 0.35, cp.z);
      ring.userData.baseOpacity = mat.opacity;
      this.group.add(ring);
      this.gateRings.push(ring);

      const pillarMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(pillarGeo, pillarMat.clone());
        pillar.position.set(cp.x + perp.x * 13 * side, 3.5, cp.z + perp.y * 13 * side);
        this.group.add(pillar);
        this.gatePillars.push(pillar);
      }

      if (isStart) {
        // checkered start/finish banner across the track
        const banner = new THREE.Mesh(
          new THREE.BoxGeometry(26, 1.4, 0.5),
          new THREE.MeshBasicMaterial({ color: 0xffffff }),
        );
        banner.position.set(cp.x, 7.4, cp.z);
        banner.rotation.y = Math.atan2(dir.x, dir.y);
        this.group.add(banner);
        const stripe = new THREE.Mesh(
          new THREE.PlaneGeometry(26, 3),
          new THREE.MeshBasicMaterial({ color: 0x111827, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
        );
        stripe.rotation.x = -Math.PI / 2;
        stripe.rotation.z = -Math.atan2(dir.x, dir.y);
        stripe.position.set(cp.x, 0.12, cp.z);
        this.group.add(stripe);
      }
    }
    this.scene.add(this.group);

    // ---- HUD ---------------------------------------------------------------
    this.styleEl = document.createElement('style');
    this.styleEl.id = 'yas-race-styles';
    this.styleEl.textContent = `
      #yas-race-hud {
        position: fixed; top: 64px; left: 50%; transform: translateX(-50%);
        display: none; flex-direction: column; align-items: center; gap: 4px;
        pointer-events: none; z-index: 40; font-family: ui-monospace, Consolas, monospace;
        text-shadow: 0 1px 4px rgba(0,0,0,.9);
      }
      #yas-race-hud.visible { display: flex; }
      #yas-lap-time {
        font-size: 34px; font-weight: 800; color: #f8fafc; letter-spacing: 1px;
        background: rgba(15,23,42,.72); border: 1px solid rgba(34,211,238,.45);
        border-radius: 10px; padding: 4px 16px; min-width: 190px; text-align: center;
      }
      #yas-lap-time.live { border-color: #22d3ee; box-shadow: 0 0 14px rgba(34,211,238,.35); }
      #yas-splits { display: flex; gap: 8px; }
      #yas-splits span {
        font-size: 13px; font-weight: 700; color: #bae6fd;
        background: rgba(15,23,42,.7); border: 1px solid rgba(14,165,233,.35);
        border-radius: 6px; padding: 2px 8px; min-width: 74px; text-align: center;
      }
      #yas-meta { font-size: 12px; color: #94a3b8; font-weight: 600; }
      #yas-meta b { color: #fde047; }
      #yas-gate { font-size: 12px; color: #67e8f9; font-weight: 700; letter-spacing: .5px; }
      #yas-board-btn {
        pointer-events: auto; margin-top: 2px; cursor: pointer;
        font-size: 12px; font-weight: 700; color: #e2e8f0;
        background: rgba(15,23,42,.78); border: 1px solid rgba(148,163,184,.4);
        border-radius: 6px; padding: 3px 10px; font-family: inherit;
      }
      #yas-board {
        position: fixed; top: 120px; right: 14px; width: 250px; display: none;
        background: rgba(9,13,22,.93); border: 1px solid rgba(34,211,238,.4);
        border-radius: 10px; padding: 10px 12px; z-index: 41; color: #e2e8f0;
        font-family: ui-monospace, Consolas, monospace; font-size: 12px;
        box-shadow: 0 8px 30px rgba(0,0,0,.5);
      }
      #yas-board.open { display: block; }
      #yas-board h4 { margin: 0 0 6px; font-size: 13px; color: #22d3ee; letter-spacing: .5px; }
      #yas-board .row {
        display: flex; justify-content: space-between; gap: 8px;
        padding: 2px 0; border-bottom: 1px dashed rgba(148,163,184,.18);
      }
      #yas-board .row.me { color: #fde047; }
      #yas-board .row .t { color: #a5f3fc; font-weight: 700; }
      #yas-board .empty { color: #64748b; padding: 6px 0; }
      #yas-board .tag {
        display: inline-block; font-size: 9px; padding: 0 4px; border-radius: 4px;
        background: rgba(34,211,238,.2); color: #67e8f9; margin-left: 4px; vertical-align: 1px;
      }
    `;
    document.head.appendChild(this.styleEl);

    this.hudEl = document.createElement('div');
    this.hudEl.id = 'yas-race-hud';
    this.hudEl.innerHTML = `
      <div id="yas-lap-time">0:00.000</div>
      <div id="yas-splits"><span>S1 —</span><span>S2 —</span><span>S3 —</span></div>
      <div id="yas-meta">BEST —</div>
      <div id="yas-gate">CROSS THE START LINE TO BEGIN</div>
      <button id="yas-board-btn" type="button">🏁 Leaderboard</button>
    `;
    document.body.appendChild(this.hudEl);
    this.timeEl = this.hudEl.querySelector('#yas-lap-time')!;
    for (const el of this.hudEl.querySelectorAll('#yas-splits span')) this.splitEls.push(el as HTMLSpanElement);
    this.metaEl = this.hudEl.querySelector('#yas-meta')!;
    this.gateEl = this.hudEl.querySelector('#yas-gate')!;
    this.boardBtn = this.hudEl.querySelector('#yas-board-btn')!;
    this.boardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.boardBtn.blur();
      this.boardOpen = !this.boardOpen;
      this.boardEl.classList.toggle('open', this.boardOpen);
      if (this.boardOpen) this.renderBoard();
    });

    this.boardEl = document.createElement('div');
    this.boardEl.id = 'yas-board';
    this.boardEl.innerHTML = `<h4>🏁 YAS MARINA RECORDS</h4><div id="yas-board-body"></div>`;
    document.body.appendChild(this.boardEl);
    this.boardBody = this.boardEl.querySelector('#yas-board-body')!;
  }

  /** True while the focus is inside the circuit bounds (drives HUD + gates). */
  public update(dt: number, playerPos: THREE.Vector3, isDriving: boolean, camPos: THREE.Vector3): void {
    if (this.disposed) return;
    void dt;

    const inCircuit = camPos.z < -120;
    if (inCircuit !== this.inCircuit) {
      this.inCircuit = inCircuit;
      this.group.visible = inCircuit;
      this.hudEl.classList.toggle('visible', inCircuit);
    }
    if (inCircuit && !this.group.visible) this.group.visible = true;

    // highlight the next gate
    for (let i = 0; i < this.gateRings.length; i++) {
      const ring = this.gateRings[i];
      const mat = ring.material as THREE.MeshBasicMaterial;
      const target = i === this.nextGate ? 0.95 : (ring.userData.baseOpacity as number);
      if (Math.abs(mat.opacity - target) > 0.01) {
        mat.opacity += (target - mat.opacity) * Math.min(1, dt * 8);
      }
    }

    if (!isDriving) {
      this.hasLastPos = false;
      this.tickHud();
      return;
    }

    // gate crossing: test circle vs segment (prev → cur) so fast cars can't tunnel
    const pos = playerPos;
    let hit = -1;
    for (let i = 0; i < CHECKPOINTS.length; i++) {
      if (this.nextGate !== 0 && i !== this.nextGate) continue;
      if (this.nextGate === 0 && i !== 0) continue; // only the start line arms/completes
      const cp = CHECKPOINTS[i];
      if (this.hasLastPos && this.segmentHitsGate(this.lastPos.x, this.lastPos.z, pos.x, pos.z, cp.x, cp.z, GATE_RADIUS)) {
        hit = i;
        break;
      }
      if (Math.hypot(pos.x - cp.x, pos.z - cp.z) <= GATE_RADIUS) {
        hit = i;
        break;
      }
    }
    this.lastPos.copy(pos);
    this.hasLastPos = true;

    if (hit === 0) {
      if (!this.lapActive) {
        this.lapActive = true;
        this.lapStartMs = performance.now();
        this.sectorStartMs = this.lapStartMs;
        this.sectorSplits.length = 0;
        this.nextGate = 1;
        this.cb.sendRaceStart(this.playerName);
        this.cb.toast('🏁 FLYING LAP STARTED — hit every gate!', 2.2);
      } else {
        // crossed start with all gates → lap complete, immediately re-arm
        this.completeLap();
      }
    } else if (hit > 0 && hit === this.nextGate) {
      const now = performance.now();
      if (hit === 4 || hit === 8) {
        // sector line: bank the split
        this.sectorSplits.push(now - this.sectorStartMs);
        this.sectorStartMs = now;
      }
      this.nextGate = hit + 1;
      if (this.nextGate >= CHECKPOINTS.length) this.nextGate = 0; // next is start/finish
    }

    this.tickHud();
  }

  private segmentHitsGate(
    ax: number, az: number, bx: number, bz: number,
    gx: number, gz: number, r: number,
  ): boolean {
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let t = 0;
    if (len2 > 1e-8) t = Math.max(0, Math.min(1, ((gx - ax) * dx + (gz - az) * dz) / len2));
    const px = ax + dx * t, pz = az + dz * t;
    return (px - gx) ** 2 + (pz - gz) ** 2 <= r * r;
  }

  private completeLap(): void {
    const now = performance.now();
    const lapMs = now - this.lapStartMs;
    // final sector
    this.sectorSplits.push(now - this.sectorStartMs);
    const sectors = [...this.sectorSplits];
    this.lapsDone++;

    const prevBest = this.bestLapMs;
    const isPersonalBest = prevBest === 0 || lapMs < prevBest;
    let wasGlobalRecord = false;

    if (isPersonalBest) {
      this.bestLapMs = lapMs;
      const beforeTop = this.records[0]?.ms ?? 0;
      // insert into global records
      this.records = [...this.records, { n: this.playerName, ms: lapMs }]
        .sort((a, b) => a.ms - b.ms)
        .slice(0, MAX_RECORDS);
      try {
        localStorage.setItem(RECORDS_KEY, JSON.stringify(this.records));
      } catch { /* private mode */ }
      const top = this.records[0];
      wasGlobalRecord = Boolean(top && top.n === this.playerName && top.ms === lapMs && (beforeTop === 0 || lapMs < beforeTop));
    }

    this.cb.sendLap(lapMs, sectors, this.playerName);

    const lapStr = formatLap(lapMs);
    const sectorStr = sectors.map((s) => (s / 1000).toFixed(2)).join(' / ');
    if (wasGlobalRecord) {
      this.cb.reward(25000, `🏆 NEW CIRCUIT RECORD ${lapStr} — ₹25,000!`);
    } else if (isPersonalBest) {
      this.cb.reward(5000, `🏆 Personal best ${lapStr} (${sectorStr}s) — ₹5,000!`);
    } else {
      this.cb.toast(`⏱ Lap ${lapStr}  •  S ${sectorStr}s`, 3);
    }
    if (this.boardOpen) this.renderBoard();

    // re-arm immediately for the next lap
    this.lastLapMs = lapMs;
    this.lapStartMs = now;
    this.sectorStartMs = now;
    this.sectorSplits.length = 0;
    this.nextGate = 1;
  }

  private tickHud(): void {
    let text: string;
    if (this.lapActive) {
      text = formatLap(performance.now() - this.lapStartMs);
    } else {
      text = this.lastLapMs > 0 ? formatLap(this.lastLapMs) : '0:00.000';
    }
    const splits = [0, 1, 2].map((i) => {
      if (i < this.sectorSplits.length) return `S${i + 1} ${(this.sectorSplits[i] / 1000).toFixed(2)}`;
      if (i === this.sectorSplits.length && this.lapActive) {
        const cur = (performance.now() - this.sectorStartMs) / 1000;
        return `S${i + 1} ${cur.toFixed(2)}`;
      }
      return `S${i + 1} —`;
    });
    const best = this.bestLapMs > 0 ? formatLap(this.bestLapMs) : '—';
    const meta = `BEST <b>${best}</b>  •  LAPS ${this.lapsDone}`;
    const gate =
      this.nextGate === 0
        ? this.lapActive ? 'NEXT: START / FINISH' : 'CROSS THE START LINE TO BEGIN'
        : `NEXT GATE ${this.nextGate}/${CHECKPOINTS.length - 1}`;

    const key = `${text}|${splits.join('|')}|${meta}|${gate}|${this.lapActive}`;
    if (key === this.hudCache) return;
    this.hudCache = key;

    this.timeEl.textContent = text;
    this.timeEl.classList.toggle('live', this.lapActive);
    this.splitEls.forEach((el, i) => {
      el.textContent = splits[i];
    });
    this.metaEl.innerHTML = meta;
    this.gateEl.textContent = gate;
  }

  // ---- leaderboard ---------------------------------------------------------

  /** A peer finished a lap — merge into the room board. */
  public receiveLap(peerId: string, name: string, ms: number, sectors: number[]): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    const prev = this.roomBoard.get(peerId);
    if (!prev || ms < prev.ms) {
      this.roomBoard.set(peerId, { name, ms, sectors });
      if (this.boardOpen) this.renderBoard();
    }
  }

  /** A peer started a flying lap. */
  public receiveRaceStart(name: string): void {
    if (name === this.playerName) return;
    this.cb.toast(`🏁 ${name} started a flying lap!`, 2.2);
  }

  private renderBoard(): void {
    interface Row { n: string; ms: number; room: boolean; me: boolean }
    const rows: Row[] = [];
    const seenRoom = new Set<string>();
    for (const [, e] of this.roomBoard) {
      rows.push({ n: e.name, ms: e.ms, room: true, me: e.name === this.playerName });
      seenRoom.add(e.name);
    }
    for (const r of this.records) {
      // global record rows win a name tie against the live room copy
      if (seenRoom.has(r.n)) {
        const idx = rows.findIndex((x) => x.n === r.n && x.room);
        if (idx >= 0 && r.ms <= rows[idx].ms) rows[idx].room = false;
        continue;
      }
      rows.push({ n: r.n, ms: r.ms, room: false, me: r.n === this.playerName });
    }
    rows.sort((a, b) => a.ms - b.ms);
    const top = rows.slice(0, 10);
    if (top.length === 0) {
      this.boardBody.innerHTML = `<div class="empty">No laps yet — be the first!</div>`;
      return;
    }
    this.boardBody.innerHTML = top
      .map(
        (r, i) => `
        <div class="row${r.me ? ' me' : ''}">
          <span>${i + 1}. ${r.n}${r.room ? '<span class="tag">LIVE</span>' : ''}</span>
          <span class="t">${formatLap(r.ms)}</span>
        </div>`,
      )
      .join('');
  }

  public dispose(): void {
    this.disposed = true;
    this.group.removeFromParent();
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        (mesh.material as THREE.Material | THREE.Material[]) instanceof Array
          ? (mesh.material as THREE.Material[]).forEach((m) => m.dispose())
          : (mesh.material as THREE.Material).dispose();
      }
    });
    this.hudEl.remove();
    this.boardEl.remove();
    this.styleEl.remove();
  }
}
