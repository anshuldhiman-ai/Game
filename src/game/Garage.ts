import type { Vehicle } from '../entities/Vehicle';

/**
 * Garage / vehicle customizer with a persistent wallet-backed progression:
 * unlocked paint colors, nitro upgrade stages, and neon underglow are saved
 * to localStorage (`mi_garage`) so they survive across sessions. Purchases
 * debit the GameApp wallet through the `spend` callback.
 */
const STORE_KEY = 'mi_garage';

interface GarageState {
  owned: number[]; // indices into PAINTS
  paint: number | null; // selected paint hex (null = factory spawn colors)
  nitro: number; // highest owned NITRO stage index
  neonOwned: boolean;
  neonOn: boolean;
  neonColor: number;
}

interface PaintDef { name: string; hex: number; price: number }
interface NitroDef { name: string; boost: number; price: number }

const PAINTS: PaintDef[] = [
  { name: 'Factory White', hex: 0xf8fafc, price: 0 },
  { name: 'Midnight Black', hex: 0x111827, price: 0 },
  { name: 'Racing Blue', hex: 0x2563eb, price: 0 },
  { name: 'Saffron', hex: 0xf59e0b, price: 25000 },
  { name: 'Crimson', hex: 0xdc2626, price: 25000 },
  { name: 'Emerald', hex: 0x059669, price: 25000 },
  { name: 'Neon Cyan', hex: 0x22d3ee, price: 25000 },
  { name: 'Royal Purple', hex: 0x9333ea, price: 25000 },
  { name: 'Hot Pink', hex: 0xec4899, price: 25000 },
  { name: 'Chrome Gold', hex: 0xeab308, price: 50000 },
];

const NITRO: NitroDef[] = [
  { name: 'Stock (×1.55)', boost: 1.55, price: 0 },
  { name: 'Stage 1 (×1.80)', boost: 1.8, price: 75000 },
  { name: 'Stage 2 (×2.15)', boost: 2.15, price: 200000 },
];

const NEON_PRICE = 40000;
const NEON_COLORS: Array<{ name: string; hex: number }> = [
  { name: 'Cyan', hex: 0x22d3ee },
  { name: 'Magenta', hex: 0xe879f9 },
  { name: 'Lime', hex: 0xa3e635 },
  { name: 'Orange', hex: 0xfb923c },
];

function loadState(): GarageState {
  const fallback: GarageState = {
    owned: [0, 1, 2],
    paint: null,
    nitro: 0,
    neonOwned: false,
    neonOn: false,
    neonColor: NEON_COLORS[0].hex,
  };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<GarageState>;
    return {
      owned: Array.isArray(p.owned) ? p.owned.filter((i) => Number.isInteger(i) && i >= 0 && i < PAINTS.length) : fallback.owned,
      paint: typeof p.paint === 'number' ? p.paint : null,
      nitro: Number.isInteger(p.nitro) ? Math.min(Math.max(0, p.nitro as number), NITRO.length - 1) : 0,
      neonOwned: Boolean(p.neonOwned),
      neonOn: Boolean(p.neonOn),
      neonColor: typeof p.neonColor === 'number' ? p.neonColor : NEON_COLORS[0].hex,
    };
  } catch {
    return fallback;
  }
}

export interface GarageCallbacks {
  toast(msg: string, durationSec?: number): void;
  /** Debit the wallet; returns false when funds are insufficient. */
  spend(amount: number): boolean;
  /** Paint/nitro/neon changed — re-apply to every vehicle. */
  applyAll(): void;
}

export class Garage {
  private state: GarageState = loadState();
  private readonly cb: GarageCallbacks;
  private readonly styleEl: HTMLStyleElement;
  private readonly btn: HTMLButtonElement;
  private readonly panel: HTMLDivElement;
  private open = false;
  private cache = '';

  constructor(cb: GarageCallbacks) {
    this.cb = cb;

    this.styleEl = document.createElement('style');
    this.styleEl.id = 'garage-styles';
    this.styleEl.textContent = `
      #garage-panel {
        position: fixed; top: 118px; left: 12px; width: 320px; display: none;
        background: rgba(9,13,22,.96); border: 1px solid rgba(250,204,21,.45);
        border-radius: 12px; padding: 12px 14px; z-index: 47;
        color: #e2e8f0; font-family: ui-sans-serif, system-ui, sans-serif;
        box-shadow: 0 12px 40px rgba(0,0,0,.55); max-height: 72vh; overflow-y: auto;
      }
      #garage-panel.open { display: block; }
      #garage-panel h3 { margin: 0 0 4px; font-size: 15px; color: #facc15; }
      #garage-panel h4 {
        margin: 12px 0 6px; font-size: 11px; letter-spacing: 1.2px;
        color: #94a3b8; text-transform: uppercase;
      }
      #garage-panel .wallet { font-size: 12px; color: #fde047; font-weight: 800; margin-bottom: 6px; }
      #garage-panel .grid { display: flex; flex-wrap: wrap; gap: 6px; }
      #garage-panel .swatch {
        width: 42px; height: 42px; border-radius: 8px; cursor: pointer;
        border: 2px solid rgba(148,163,184,.4); position: relative; padding: 0;
        font-size: 9px; font-weight: 800; color: rgba(255,255,255,.92);
        text-shadow: 0 1px 3px rgba(0,0,0,.9); overflow: hidden;
      }
      #garage-panel .swatch.selected { border-color: #facc15; box-shadow: 0 0 10px rgba(250,204,21,.5); }
      #garage-panel .swatch.locked::after {
        content: '🔒'; position: absolute; inset: 0; display: flex;
        align-items: center; justify-content: center; background: rgba(0,0,0,.55);
      }
      #garage-panel .row {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px; padding: 7px 9px; margin-bottom: 6px; border-radius: 8px;
        background: rgba(30,41,59,.5); border: 1px solid rgba(148,163,184,.25);
        font-size: 12.5px;
      }
      #garage-panel .row.owned { border-color: rgba(34,197,94,.45); }
      #garage-panel .row .nm { font-weight: 700; color: #f8fafc; }
      #garage-panel .row .pr { color: #fde047; font-weight: 700; font-size: 11.5px; }
      #garage-panel button.act {
        cursor: pointer; font-size: 11.5px; font-weight: 800; border-radius: 6px;
        border: 1px solid rgba(250,204,21,.5); background: rgba(133,77,14,.45);
        color: #fef3c7; padding: 4px 10px; font-family: inherit; white-space: nowrap;
      }
      #garage-panel button.act.on { border-color: #22c55e; background: rgba(21,128,61,.4); color: #dcfce7; }
      #garage-panel button.act:disabled { opacity: .45; cursor: default; }
      #garage-panel .note { font-size: 11px; color: #64748b; margin-top: 8px; line-height: 1.5; }
      #garage-panel .neon-row { display: flex; gap: 6px; margin-top: 6px; }
      #garage-panel .neon-dot {
        width: 26px; height: 26px; border-radius: 50%; cursor: pointer; padding: 0;
        border: 2px solid rgba(148,163,184,.4);
      }
      #garage-panel .neon-dot.selected { border-color: #facc15; box-shadow: 0 0 8px rgba(250,204,21,.6); }
    `;
    document.head.appendChild(this.styleEl);

    this.btn = document.createElement('button');
    this.btn.id = 'hud-garage-btn';
    this.btn.type = 'button';
    this.btn.className = 'pill mic-btn';
    this.btn.title = 'Garage — paint, nitro & neon (J)';
    this.btn.textContent = '🔧 Garage (J)';
    const topLeft = document.querySelector('.hud-top-left');
    topLeft?.insertBefore(this.btn, topLeft.querySelector('#hud-controls-btn'));
    this.btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.btn.blur();
      this.toggle();
    });

    this.panel = document.createElement('div');
    this.panel.id = 'garage-panel';
    document.body.appendChild(this.panel);

    window.addEventListener('keydown', this.onKey);
    window.addEventListener('mi-panel-open', this.onOtherPanel as EventListener);
  }

  private onOtherPanel = (e: Event): void => {
    const detail = (e as CustomEvent<string>).detail;
    if (detail !== 'garage' && this.open) this.toggle(false);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'KeyJ' || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA') return;
    this.toggle();
  };

  public toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    this.panel.classList.toggle('open', this.open);
    if (this.open) {
      window.dispatchEvent(new CustomEvent('mi-panel-open', { detail: 'garage' }));
      this.render(true);
    }
  }

  // ---- getters used by GameApp / Vehicle spawns -----------------------------

  get paintColor(): number | null {
    return this.state.paint;
  }

  get nitroBoost(): number {
    return NITRO[this.state.nitro].boost;
  }

  get neonEnabled(): boolean {
    return this.state.neonOwned && this.state.neonOn;
  }

  get neonColor(): number {
    return this.state.neonColor;
  }

  /** Apply current customization to a freshly spawned (or existing) vehicle. */
  public applyToVehicle(v: Vehicle): void {
    v.boostMultiplier = this.nitroBoost;
    if (this.state.paint !== null) v.applyPaint(this.state.paint);
    v.setNeon(this.neonEnabled, this.neonColor);
  }

  // ---- purchases ------------------------------------------------------------

  private save(): void {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(this.state));
    } catch { /* private mode */ }
  }

  private buyPaint(i: number): void {
    const def = PAINTS[i];
    if (this.state.owned.includes(i)) {
      this.state.paint = def.hex;
      this.save();
      this.cb.applyAll();
      this.render(true);
      return;
    }
    if (def.price > 0 && !this.cb.spend(def.price)) return;
    this.state.owned.push(i);
    this.state.paint = def.hex;
    this.save();
    this.cb.applyAll();
    this.cb.toast(`🎨 Unlocked & applied ${def.name} — ₹${def.price.toLocaleString('en-IN')}`);
    this.render(true);
  }

  private buyNitro(level: number): void {
    if (level <= this.state.nitro) {
      this.state.nitro = level;
      this.save();
      this.cb.applyAll();
      this.render(true);
      return;
    }
    if (level !== this.state.nitro + 1) {
      this.cb.toast('⚡ Buy the previous nitro stage first!', 2.4);
      return; // stages must be bought in order
    }
    const def = NITRO[level];
    if (!this.cb.spend(def.price)) return;
    this.state.nitro = level;
    this.save();
    this.cb.applyAll();
    this.cb.toast(`⚡ Nitro ${def.name} installed — ₹${def.price.toLocaleString('en-IN')}`);
    this.render(true);
  }

  private toggleNeon(): void {
    if (!this.state.neonOwned) {
      if (!this.cb.spend(NEON_PRICE)) return;
      this.state.neonOwned = true;
      this.state.neonOn = true;
      this.save();
      this.cb.applyAll();
      this.cb.toast(`🟢 Neon underglow installed — ₹${NEON_PRICE.toLocaleString('en-IN')}`);
      this.render(true);
      return;
    }
    this.state.neonOn = !this.state.neonOn;
    this.save();
    this.cb.applyAll();
    this.render(true);
  }

  private setNeonColor(hex: number): void {
    if (!this.state.neonOwned) return;
    this.state.neonColor = hex;
    this.save();
    this.cb.applyAll();
    this.render(true);
  }

  // ---- panel ----------------------------------------------------------------

  private render(force: boolean): void {
    const parts: string[] = [];
    parts.push(`<h3>🔧 Garage</h3>`);
    const wallet = document.getElementById('hud-money')?.textContent ?? '₹0';
    parts.push(`<div class="wallet">Wallet: ${wallet}</div>`);

    parts.push('<h4>Paint</h4><div class="grid">');
    PAINTS.forEach((p, i) => {
      const owned = this.state.owned.includes(i);
      const selected = this.state.paint === p.hex;
      const cssHex = `#${p.hex.toString(16).padStart(6, '0')}`;
      parts.push(
        `<button type="button" class="swatch${selected ? ' selected' : ''}${owned ? '' : ' locked'}" ` +
          `data-act="paint" data-i="${i}" title="${p.name}${owned ? '' : ` — ₹${p.price.toLocaleString('en-IN')}`}" ` +
          `style="background:${cssHex}">${owned ? '' : `₹${Math.round(p.price / 1000)}k`}</button>`,
      );
    });
    parts.push('</div>');

    parts.push('<h4>Nitro Upgrade</h4>');
    NITRO.forEach((n, i) => {
      const owned = i <= this.state.nitro;
      const active = i === this.state.nitro;
      parts.push(`
        <div class="row${owned ? ' owned' : ''}">
          <span class="nm">${n.name}</span>
          <span class="pr">${owned ? (active ? 'EQUIPPED' : 'OWNED') : `₹${n.price.toLocaleString('en-IN')}`}</span>
          <button type="button" class="act${active ? ' on' : ''}" data-act="nitro" data-i="${i}"${active ? ' disabled' : ''}>
            ${active ? '✔' : owned ? 'Equip' : 'Buy'}
          </button>
        </div>`);
    });

    parts.push('<h4>Neon Underglow</h4>');
    parts.push(`
      <div class="row${this.state.neonOwned ? ' owned' : ''}">
        <span class="nm">${this.state.neonOwned ? (this.state.neonOn ? 'Neon: ON' : 'Neon: OFF') : 'Neon Underglow'}</span>
        <span class="pr">${this.state.neonOwned ? 'OWNED' : `₹${NEON_PRICE.toLocaleString('en-IN')}`}</span>
        <button type="button" class="act${this.state.neonOwned && this.state.neonOn ? ' on' : ''}" data-act="neon">
          ${this.state.neonOwned ? (this.state.neonOn ? 'Turn Off' : 'Turn On') : 'Buy'}
        </button>
      </div>`);
    if (this.state.neonOwned) {
      parts.push('<div class="neon-row">');
      for (const c of NEON_COLORS) {
        const cssHex = `#${c.hex.toString(16).padStart(6, '0')}`;
        parts.push(
          `<button type="button" class="neon-dot${this.state.neonColor === c.hex ? ' selected' : ''}" ` +
            `data-act="neon-color" data-hex="${c.hex}" title="${c.name}" style="background:${cssHex}"></button>`,
        );
      }
      parts.push('</div>');
    }

    parts.push(
      `<div class="note">Paint, nitro &amp; neon are saved to this device and applied to every car you drive — including to friends in your room.</div>`,
    );

    const html = parts.join('');
    if (!force && html === this.cache) return;
    this.cache = html;
    this.panel.innerHTML = html;
    this.panel.querySelectorAll('[data-act]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const t = e.currentTarget as HTMLElement;
        const act = t.dataset.act;
        if (act === 'paint') this.buyPaint(Number(t.dataset.i));
        else if (act === 'nitro') this.buyNitro(Number(t.dataset.i));
        else if (act === 'neon') this.toggleNeon();
        else if (act === 'neon-color') this.setNeonColor(Number(t.dataset.hex));
      });
    });
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('mi-panel-open', this.onOtherPanel as EventListener);
    this.btn.remove();
    this.panel.remove();
    this.styleEl.remove();
  }
}
