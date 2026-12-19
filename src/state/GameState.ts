export type GamePhase = 'lobby' | 'loading' | 'playing' | 'result';
export type GameMode = 'freeroam' | 'br' | 'race';
export type ControlContext = 'foot' | 'combat' | 'vehicle' | 'aircraft' | 'passenger';

/**
 * Single source of truth for top-level phase, active mode, and HUD context.
 * Mirrors state onto `#hud[data-phase]` and `#hud[data-ctx]` so overlapping
 * panels (e.g. speedometer while on foot, weapon hotbar while flying) are
 * prevented in CSS without scattered imperative toggles.
 */
export class GameState {
  public phase: GamePhase = 'lobby';
  public mode: GameMode = 'freeroam';
  public context: ControlContext = 'foot';

  private hudEl: HTMLElement | null = null;
  private listeners = new Set<(state: GameState) => void>();

  public bindHud(hudEl: HTMLElement | null): void {
    this.hudEl = hudEl;
    this.syncDom();
  }

  public setPhase(phase: GamePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.syncDom();
    this.emit();
  }

  public setMode(mode: GameMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.syncDom();
    this.emit();
  }

  public setContext(context: ControlContext): void {
    if (this.context === context) return;
    this.context = context;
    this.syncDom();
    this.emit();
  }

  public subscribe(listener: (state: GameState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private syncDom(): void {
    if (!this.hudEl) return;
    this.hudEl.dataset.phase = this.phase;
    this.hudEl.dataset.mode = this.mode;
    this.hudEl.dataset.ctx = this.context;
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this);
  }
}
