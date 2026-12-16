import './style.css';
import { injectSpeedInsights } from '@vercel/speed-insights';
import { preloadAllAssets } from './entities/vehicle/VehicleBuilders';
import { GameApp } from './game/GameApp';
import type { PostQuality } from './game/PostFX';
import { isSupabaseConfigured } from './net/MultiplayerClient';

declare const __APP_BUILD_ID__: string;

// This is a Vite app, not Next.js, so the `<SpeedInsights />` component does not
// exist here. The vanilla build injects the same beacon.
injectSpeedInsights();

const appEl = document.getElementById('app')!;
const lobbyOverlay = document.getElementById('lobby-overlay')!;
const hudEl = document.getElementById('hud')!;
const joinForm = document.getElementById('join-form') as HTMLFormElement;
const nameInput = document.getElementById('player-name') as HTMLInputElement;
const roomInput = document.getElementById('room-code') as HTMLInputElement;
const joinBtn = document.getElementById('join-btn') as HTMLButtonElement;
const lobbyError = document.getElementById('lobby-error')!;
const hintEl = document.getElementById('connection-hint')!;
const hudRoomEl = document.getElementById('hud-room')!;
const leaveBtn = document.getElementById('leave-btn')!;
const installLobbyBtn = document.getElementById('btn-install-app') as HTMLButtonElement | null;
const installHudBtn = document.getElementById('hud-install-btn') as HTMLButtonElement | null;
const lobbyFxSelect = document.getElementById('lobby-fx-select') as HTMLSelectElement | null;
const lobbyProgressEl = document.getElementById('lobby-progress');
const lobbyProgressFill = document.getElementById('lobby-progress-fill');
const lobbyProgressLabel = document.getElementById('lobby-progress-label');
const lobbyProgressPct = document.getElementById('lobby-progress-pct');

const controlsModal = document.getElementById('controls-modal');
const lobbyControlsBtn = document.getElementById('lobby-controls-btn');
const hudControlsBtn = document.getElementById('hud-controls-btn');
const controlsCloseBtn = document.getElementById('controls-close-btn');

const isMobileDevice =
  'ontouchstart' in window ||
  navigator.maxTouchPoints > 0 ||
  window.matchMedia('(pointer: coarse)').matches;
const savedQuality = localStorage.getItem('mi_fx_quality') as Exclude<PostQuality, 'off'> | null;
const defaultQuality: Exclude<PostQuality, 'off'> =
  savedQuality && ['performance', 'balanced', 'high', 'quality'].includes(savedQuality)
    ? savedQuality
    : isMobileDevice
      ? 'performance'
      : 'balanced';
if (lobbyFxSelect) {
  lobbyFxSelect.value = defaultQuality;
  lobbyFxSelect.addEventListener('change', () => {
    localStorage.setItem('mi_fx_quality', lobbyFxSelect.value);
  });
}

function toggleControlsModal(force?: boolean): void {
  if (!controlsModal) return;
  const nextHidden = force !== undefined ? !force : !controlsModal.hidden;
  controlsModal.hidden = nextHidden;
}

lobbyControlsBtn?.addEventListener('click', () => toggleControlsModal(true));
hudControlsBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  (hudControlsBtn as HTMLButtonElement).blur();
  toggleControlsModal();
});
controlsCloseBtn?.addEventListener('click', () => toggleControlsModal(false));
controlsModal?.addEventListener('click', (e) => {
  if (e.target === controlsModal) toggleControlsModal(false);
});

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  const isTyping =
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.tagName === 'SELECT' ||
    target?.isContentEditable;
  if (isTyping) return;
  if (e.code === 'KeyH' && !e.repeat) {
    toggleControlsModal();
  } else if (e.code === 'Escape' && controlsModal && !controlsModal.hidden) {
    toggleControlsModal(false);
  }
});

let activeGame: GameApp | null = null;
let deferredInstallPrompt: { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } | null = null;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as unknown as typeof deferredInstallPrompt;
  if (installLobbyBtn) installLobbyBtn.hidden = false;
  if (installHudBtn) installHudBtn.hidden = false;
});

const handleInstallClick = async () => {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice.catch(() => {});
  deferredInstallPrompt = null;
  if (installLobbyBtn) installLobbyBtn.hidden = true;
  if (installHudBtn) installHudBtn.hidden = true;
};
installLobbyBtn?.addEventListener('click', () => { void handleInstallClick(); });
installHudBtn?.addEventListener('click', () => { void handleInstallClick(); });

if (isSupabaseConfigured()) {
  hintEl.textContent = 'Online Multiplayer Ready (10 Players)';
} else {
  hintEl.textContent = 'Offline Solo Mode';
}

const updateProgress = (pct: number, label: string) => {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (lobbyProgressFill) lobbyProgressFill.style.width = `${clamped}%`;
  if (lobbyProgressPct) lobbyProgressPct.textContent = `${clamped}%`;
  if (lobbyProgressLabel) lobbyProgressLabel.textContent = label;
};

let preloadDone = false;
let userClickedJoin = false;
const assetPreloadPromise = preloadAllAssets((pct, label) => {
  if (!userClickedJoin) {
    updateProgress(pct, label);
  } else {
    updateProgress(pct * 0.55, label);
  }
}).then(() => {
  preloadDone = true;
});

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  userClickedJoin = true;
  const playerName = nameInput.value.trim() || 'Player';
  const roomCode = roomInput.value.trim() || 'india-1';

  lobbyError.hidden = true;
  joinBtn.disabled = true;
  joinBtn.textContent = preloadDone ? 'Entering World...' : 'Downloading Models...';
  if (lobbyProgressEl) lobbyProgressEl.hidden = false;

  if (!preloadDone) {
    await assetPreloadPromise;
  }

  joinBtn.textContent = 'Building World...';
  updateProgress(56, 'Initializing engine...');

  const selectedQuality = (lobbyFxSelect?.value || defaultQuality) as Exclude<PostQuality, 'off'>;
  const game = new GameApp(appEl, playerName, selectedQuality);
  const res = await game.start(roomCode, (pct, label) => {
    updateProgress(56 + pct * 0.44, label);
  });

  if (!res.ok) {
    await game.dispose();
    lobbyError.textContent = res.error || 'Could not join room.';
    lobbyError.hidden = false;
    joinBtn.disabled = false;
    joinBtn.textContent = 'Enter World';
    userClickedJoin = false;
    return;
  }

  activeGame = game;
  // Dev-only handle so automated smoke tests can teleport/drive the player.
  if (import.meta.env.DEV) {
    (window as unknown as { __game?: GameApp }).__game = game;
  }
  hudRoomEl.textContent = roomCode;
  lobbyOverlay.hidden = true;
  if (lobbyProgressEl) lobbyProgressEl.hidden = true;
  hudEl.hidden = false;

  // On mobile phones, auto-enter fullscreen landscape for seamless play
  const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  if (isTouch) {
    void document.documentElement.requestFullscreen?.().catch(() => {});
    const orient = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    void orient?.lock?.('landscape')?.catch(() => {});
  }

  joinBtn.disabled = false;
  joinBtn.textContent = 'Enter World';
});

leaveBtn.addEventListener('click', async () => {
  if (activeGame) {
    await activeGame.dispose();
    activeGame = null;
  }
  delete (window as unknown as { __game?: GameApp }).__game;
  hudEl.hidden = true;
  lobbyOverlay.hidden = false;
});

window.addEventListener('pagehide', () => {
  if (activeGame) {
    void activeGame.dispose();
    activeGame = null;
  }
});

// Poll /version.json every 30s so players get a live "Update Now" banner
// after any new commit deploys, triggering a cache-busted hard reload.
const updateBanner = document.getElementById('update-banner');
const updateNowBtn = document.getElementById('update-now-btn') as HTMLButtonElement | null;

updateNowBtn?.addEventListener('click', async () => {
  updateNowBtn.disabled = true;
  updateNowBtn.textContent = 'Updating...';
  if (activeGame) {
    await activeGame.dispose().catch(() => {});
    activeGame = null;
  }
  if ('caches' in window) {
    const keys = await caches.keys().catch(() => [] as string[]);
    await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
  }
  const url = new URL(window.location.href);
  url.searchParams.set('_v', String(Date.now()));
  window.location.replace(url.toString());
});

async function checkForLiveUpdate(): Promise<void> {
  if (import.meta.env.DEV || !updateBanner) return;
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { buildId?: string };
    if (data?.buildId && data.buildId !== __APP_BUILD_ID__) {
      updateBanner.hidden = false;
    }
  } catch {
    // Ignore transient network errors
  }
}

window.setInterval(() => {
  void checkForLiveUpdate();
}, 30000);
