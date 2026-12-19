import type { GameMode } from '../state/GameState';

export interface SpawnHubOption {
  id: 'motor-plaza' | 'clock-tower' | 'airport' | 'chowk';
  label: string;
  desc: string;
  x: number;
  y: number;
  z: number;
}

export const SPAWN_HUBS: readonly SpawnHubOption[] = [
  { id: 'motor-plaza', label: 'Motor Plaza', desc: 'Supercars & C-17', x: 255, y: 0.25, z: 62 },
  { id: 'clock-tower', label: 'Clock Tower', desc: 'Combat & Houses', x: -535, y: 0.25, z: 0 },
  { id: 'airport', label: 'Airport 2KM', desc: 'Jets & Helipads', x: 135, y: 0.25, z: 24 },
  { id: 'chowk', label: 'City Chowk', desc: 'Ram Mandir & Town', x: 0, y: 0.25, z: 48 },
];

export interface LobbySelection {
  mode: GameMode;
  hub: SpawnHubOption;
}

/**
 * Original Mini India 3D lobby mode & spawn-hub selector.
 * Keeps Step 1 clean and distinct from standard BR clones by highlighting
 * Indian landmark hubs alongside Free Roam, Battle Royale, and Yas Marina GP.
 */
export class LobbyUI {
  public mode: GameMode = 'freeroam';
  public hub: SpawnHubOption = SPAWN_HUBS[0];

  private modeBtns: HTMLButtonElement[] = [];
  private hubWrap: HTMLElement | null = null;
  private hubBtns: HTMLButtonElement[] = [];

  constructor() {
    const savedMode = localStorage.getItem('mi_selected_mode') as GameMode | null;
    if (savedMode === 'freeroam' || savedMode === 'br' || savedMode === 'race') {
      this.mode = savedMode;
    }
    const savedHubId = localStorage.getItem('mi_selected_hub');
    const foundHub = SPAWN_HUBS.find((h) => h.id === savedHubId);
    if (foundHub) this.hub = foundHub;

    this.mount();
  }

  public getSelection(): LobbySelection {
    return { mode: this.mode, hub: this.hub };
  }

  private mount(): void {
    const step1 = document.getElementById('lobby-step-1');
    const nextBtn = document.getElementById('step1-next-btn');
    if (!step1 || !nextBtn) return;

    const style = document.createElement('style');
    style.textContent = `
      .mi-lobby-panel { display: flex; flex-direction: column; gap: 10px; margin: 10px 0 14px; }
      .mi-lobby-label { font: 700 10px/1 system-ui,sans-serif; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(255,255,255,0.62); }
      .mi-mode-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
      .mi-mode-card {
        display: flex; flex-direction: column; align-items: flex-start; gap: 3px;
        padding: 10px 11px; border-radius: 12px; cursor: pointer; text-align: left;
        background: rgba(15,23,42,0.58); border: 1.5px solid rgba(255,255,255,0.12);
        color: #e2e8f0; transition: border-color .15s, background .15s, transform .15s;
      }
      .mi-mode-card:hover { transform: translateY(-1px); border-color: rgba(255,153,51,0.5); }
      .mi-mode-card.active {
        background: linear-gradient(135deg, rgba(255,153,51,0.22), rgba(34,197,94,0.14));
        border-color: #ff9933; color: #fff; box-shadow: 0 6px 18px rgba(255,153,51,0.18);
      }
      .mi-mode-title { font: 800 12px/1.15 system-ui,sans-serif; }
      .mi-mode-sub { font: 500 10px/1.2 system-ui,sans-serif; opacity: 0.72; }
      .mi-hub-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
      .mi-hub-chip {
        padding: 7px 6px; border-radius: 9px; cursor: pointer; text-align: center;
        background: rgba(15,23,42,0.5); border: 1px solid rgba(255,255,255,0.12);
        color: #cbd5e1; font: 700 10px/1.2 system-ui,sans-serif; transition: all .15s;
      }
      .mi-hub-chip.active { border-color: #38bdf8; background: rgba(56,189,248,0.18); color: #fff; }
      @media (max-width: 600px) {
        .mi-mode-grid { grid-template-columns: 1fr; }
        .mi-hub-row { grid-template-columns: repeat(2, 1fr); }
      }
    `;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'mi-lobby-panel';

    const modeLabel = document.createElement('div');
    modeLabel.className = 'mi-lobby-label';
    modeLabel.textContent = 'Experience Mode';
    wrap.appendChild(modeLabel);

    const modeGrid = document.createElement('div');
    modeGrid.className = 'mi-mode-grid';
    const modes: Array<{ id: GameMode; icon: string; title: string; sub: string }> = [
      { id: 'freeroam', icon: '🇮🇳', title: 'Bharat Roam', sub: 'Open world, jets & cars' },
      { id: 'br', icon: '🪂', title: 'Battle Royale', sub: 'Dropship, loot & zone' },
      { id: 'race', icon: '🏎️', title: 'Yas Marina GP', sub: 'F1 time-trial circuit' },
    ];
    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mi-mode-card';
      btn.dataset.mode = m.id;
      btn.innerHTML = `<span class="mi-mode-title">${m.icon} ${m.title}</span><span class="mi-mode-sub">${m.sub}</span>`;
      btn.addEventListener('click', () => {
        this.mode = m.id;
        localStorage.setItem('mi_selected_mode', m.id);
        this.sync();
      });
      modeGrid.appendChild(btn);
      this.modeBtns.push(btn);
    }
    wrap.appendChild(modeGrid);

    const hubWrap = document.createElement('div');
    hubWrap.style.display = 'flex';
    hubWrap.style.flexDirection = 'column';
    hubWrap.style.gap = '6px';
    const hubLabel = document.createElement('div');
    hubLabel.className = 'mi-lobby-label';
    hubLabel.textContent = 'Spawn Landmark';
    hubWrap.appendChild(hubLabel);

    const hubRow = document.createElement('div');
    hubRow.className = 'mi-hub-row';
    for (const h of SPAWN_HUBS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mi-hub-chip';
      btn.dataset.hub = h.id;
      btn.textContent = h.label;
      btn.title = h.desc;
      btn.addEventListener('click', () => {
        this.hub = h;
        localStorage.setItem('mi_selected_hub', h.id);
        this.sync();
      });
      hubRow.appendChild(btn);
      this.hubBtns.push(btn);
    }
    hubWrap.appendChild(hubRow);
    wrap.appendChild(hubWrap);
    this.hubWrap = hubWrap;

    step1.insertBefore(wrap, nextBtn);
    this.sync();
  }

  private sync(): void {
    for (const btn of this.modeBtns) {
      btn.classList.toggle('active', btn.dataset.mode === this.mode);
    }
    for (const btn of this.hubBtns) {
      btn.classList.toggle('active', btn.dataset.hub === this.hub.id);
    }
    if (this.hubWrap) {
      this.hubWrap.style.display = this.mode === 'freeroam' ? 'flex' : 'none';
    }
  }
}
