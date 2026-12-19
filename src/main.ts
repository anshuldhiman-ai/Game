import './style.css';
import { injectSpeedInsights } from '@vercel/speed-insights';
import { preloadAllAssets } from './entities/vehicle/VehicleBuilders';
import { GameApp } from './game/GameApp';
import type { PostQuality } from './game/PostFX';
import { isSupabaseConfigured } from './net/MultiplayerClient';
import { LobbyUI } from './ui/LobbyUI';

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
const step1El = document.getElementById('lobby-step-1') as HTMLElement | null;
const step2El = document.getElementById('lobby-step-2') as HTMLElement | null;
const step3El = document.getElementById('lobby-step-3') as HTMLElement | null;
const step1NextBtn = document.getElementById('step1-next-btn') as HTMLButtonElement | null;
const step2BackBtn = document.getElementById('step2-back-btn') as HTMLButtonElement | null;
const step3BackBtn = document.getElementById('step3-back-btn') as HTMLButtonElement | null;
const stepLineFill1 = document.getElementById('step-line-fill') as HTMLElement | null;
const stepLineFill2 = document.getElementById('step-line-fill-2') as HTMLElement | null;
const stepIndicators = Array.from(document.querySelectorAll<HTMLElement>('[data-step-indicator]'));
const qualityCards = Array.from(document.querySelectorAll<HTMLButtonElement>('.quality-card'));

const lobbyProgressFill = document.getElementById('lobby-progress-fill');
const lobbyProgressLabel = document.getElementById('lobby-progress-label');
const lobbyProgressPct = document.getElementById('lobby-progress-pct');
const lobbyEtaEl = document.getElementById('lobby-eta');
const lobbyProgressStatusEl = document.querySelector<HTMLElement>('.lobby-progress-status');

const controlsModal = document.getElementById('controls-modal');
const lobbyControlsBtn = document.getElementById('lobby-controls-btn');
const lobbyUi = new LobbyUI();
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
let selectedQuality: Exclude<PostQuality, 'off'> = defaultQuality;
const syncQualityCards = (q: Exclude<PostQuality, 'off'>) => {
  selectedQuality = q;
  for (const card of qualityCards) {
    const isMatch = card.dataset.quality === q;
    card.classList.toggle('selected', isMatch);
    card.setAttribute('aria-checked', String(isMatch));
  }
};
syncQualityCards(defaultQuality);
for (const card of qualityCards) {
  card.addEventListener('click', () => {
    const q = card.dataset.quality as Exclude<PostQuality, 'off'> | undefined;
    if (!q) return;
    syncQualityCards(q);
    localStorage.setItem('mi_fx_quality', q);
  });
}

let currentStep = 1;
let stepAnimTimer: number | null = null;
const goToStep = (nextStep: 1 | 2 | 3) => {
  if (nextStep === currentStep) return;
  if (stepAnimTimer !== null) {
    window.clearTimeout(stepAnimTimer);
    stepAnimTimer = null;
  }
  const isForward = nextStep > currentStep;
  const prevStep = currentStep;
  currentStep = nextStep;
  const steps = [step1El, step2El, step3El];
  const prevEl = steps[prevStep - 1] ?? null;
  const nextEl = steps[nextStep - 1] ?? null;

  stepIndicators.forEach((ind) => {
    const num = Number(ind.dataset.stepIndicator || 1);
    ind.classList.toggle('active', num === nextStep);
    ind.classList.toggle('done', num < nextStep);
  });
  if (stepLineFill1) stepLineFill1.style.width = nextStep >= 2 ? '100%' : '0%';
  if (stepLineFill2) stepLineFill2.style.width = nextStep >= 3 ? '100%' : '0%';

  const enterClass = isForward ? 'enter-forward' : 'enter-back';
  const exitClass = isForward ? 'exit-forward' : 'exit-back';

  const showNext = () => {
    steps.forEach((el, idx) => {
      if (!el) return;
      el.classList.remove('enter-forward', 'enter-back', 'exit-forward', 'exit-back');
      el.hidden = idx + 1 !== nextStep;
    });
    if (nextEl) {
      nextEl.hidden = false;
      void nextEl.offsetWidth;
      nextEl.classList.add(enterClass);
    }
  };

  if (prevEl && !prevEl.hidden) {
    prevEl.classList.remove('enter-forward', 'enter-back', 'exit-forward', 'exit-back');
    prevEl.classList.add(exitClass);
    stepAnimTimer = window.setTimeout(showNext, 180);
  } else {
    showNext();
  }
};

step1NextBtn?.addEventListener('click', () => {
  if (!nameInput.value.trim()) {
    nameInput.focus();
    nameInput.reportValidity?.();
    return;
  }
  goToStep(2);
});

const handleStep1Enter = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && currentStep === 1) {
    e.preventDefault();
    step1NextBtn?.click();
  }
};
nameInput.addEventListener('keydown', handleStep1Enter);
roomInput.addEventListener('keydown', handleStep1Enter);

step2BackBtn?.addEventListener('click', () => goToStep(1));
step3BackBtn?.addEventListener('click', () => {
  lobbyError.hidden = true;
  if (step3BackBtn) step3BackBtn.hidden = true;
  goToStep(2);
});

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
  if ((e.code === 'F1' || e.code === 'Slash') && !e.repeat) {
    e.preventDefault();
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
  hintEl.textContent = 'Online Multiplayer Ready • (10 Players)';
} else {
  hintEl.textContent = 'Offline Solo Mode';
}

// Autofill & persist player name and map code in localStorage for instant entry
const savedPlayerName = localStorage.getItem('mi_player_name');
if (savedPlayerName) nameInput.value = savedPlayerName;
const savedRoomCode = localStorage.getItem('mi_room_code');
if (savedRoomCode) roomInput.value = savedRoomCode;
nameInput.addEventListener('input', () => {
  const v = nameInput.value.trim();
  if (v) localStorage.setItem('mi_player_name', v);
});
roomInput.addEventListener('input', () => {
  const v = roomInput.value.trim();
  if (v) localStorage.setItem('mi_room_code', v);
});

const formatEta = (etaSec: number | null): string => {
  if (etaSec === null) return 'Expected time to start: calculating...';
  if (etaSec <= 1) return 'Expected time to start: almost ready...';
  if (etaSec < 60) return `Expected time to start: ~${etaSec}s`;
  const m = Math.floor(etaSec / 60);
  const s = etaSec % 60;
  return `Expected time to start: ~${m}m ${s.toString().padStart(2, '0')}s`;
};

const updateProgress = (pct: number, heading: string, etaText?: string, statusText?: string) => {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (lobbyProgressFill) lobbyProgressFill.style.width = `${clamped}%`;
  if (lobbyProgressPct) lobbyProgressPct.textContent = `${clamped}%`;
  if (lobbyProgressLabel) lobbyProgressLabel.textContent = heading;
  if (lobbyEtaEl && etaText !== undefined) lobbyEtaEl.textContent = etaText;
  if (lobbyProgressStatusEl && statusText !== undefined) lobbyProgressStatusEl.textContent = statusText;
};

let preloadDone = false;
let latestPreloadPct = 0;
let latestEtaText = 'Expected time to start: calculating...';
const assetPreloadPromise = preloadAllAssets((info) => {
  latestPreloadPct = info.pct;
  latestEtaText = formatEta(info.etaSec);
  if (currentStep === 3) {
    // Download takes 0% -> 82% of the total launch bar
    updateProgress(
      info.pct * 0.82,
      'Downloading models and files...',
      latestEtaText,
      'Downloading game assets',
    );
  }
}).then(() => {
  preloadDone = true;
  latestPreloadPct = 100;
});

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const playerName = nameInput.value.trim() || 'Player';
  const roomCode = roomInput.value.trim() || 'india-1';
  localStorage.setItem('mi_player_name', playerName);
  localStorage.setItem('mi_room_code', roomCode);

  lobbyError.hidden = true;
  if (step3BackBtn) step3BackBtn.hidden = true;
  joinBtn.disabled = true;
  goToStep(3);

  if (!preloadDone) {
    // Cap blocking download wait to 2.2s so launch ALWAYS completes in <= 5s;
    // remaining models continue streaming silently in the background.
    updateProgress(
      Math.max(12, latestPreloadPct * 0.55),
      'Downloading models and files...',
      'Expected time to start: ~3s',
      'Downloading game assets',
    );
    await Promise.race([
      assetPreloadPromise,
      new Promise<void>((resolve) => window.setTimeout(resolve, 2200)),
    ]);
  }

  updateProgress(62, 'Downloading models and files...', 'Expected time to start: ~2s', 'Preparing world');

  const game = new GameApp(appEl, playerName, selectedQuality);
  const res = await game.start(
    roomCode,
    (pct) => {
      const mapped = 62 + pct * 0.38;
      const remSec = Math.max(1, Math.ceil(((100 - pct) / 100) * 2));
      updateProgress(
        mapped,
        pct >= 90 ? 'Entering world...' : 'Downloading models and files...',
        pct >= 95 ? 'Expected time to start: almost ready...' : `Expected time to start: ~${remSec}s`,
        pct >= 90 ? 'Connecting to room' : 'Initializing world',
      );
    },
    lobbyUi.getSelection(),
  );

  if (!res.ok) {
    await game.dispose();
    lobbyError.textContent = res.error || 'Could not join room.';
    lobbyError.hidden = false;
    if (step3BackBtn) step3BackBtn.hidden = false;
    joinBtn.disabled = false;
    return;
  }

  activeGame = game;
  // Dev-only handle so automated smoke tests can teleport/drive the player.
  if (import.meta.env.DEV) {
    (window as unknown as { __game?: GameApp }).__game = game;
  }
  hudRoomEl.textContent = roomCode;
  lobbyOverlay.hidden = true;
  hudEl.hidden = false;

  // On mobile phones, auto-enter fullscreen landscape for seamless play
  const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  if (isTouch) {
    void document.documentElement.requestFullscreen?.().catch(() => {});
    const orient = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    void orient?.lock?.('landscape')?.catch(() => {});
  }

  joinBtn.disabled = false;
});

leaveBtn.addEventListener('click', async () => {
  if (activeGame) {
    await activeGame.dispose();
    activeGame = null;
  }
  delete (window as unknown as { __game?: GameApp }).__game;
  hudEl.hidden = true;
  lobbyOverlay.hidden = false;
  goToStep(1);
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
