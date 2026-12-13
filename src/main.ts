import './style.css';
import { injectSpeedInsights } from '@vercel/speed-insights';
import { GameApp } from './game/GameApp';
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
  hintEl.textContent = 'Supabase Realtime detected: multiplayer rooms (up to 10 players) are active.';
} else {
  hintEl.textContent =
    'No Supabase keys in .env yet — you will launch in Offline Solo Mode. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable 10-player online rooms.';
}

joinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const playerName = nameInput.value.trim() || 'Player';
  const roomCode = roomInput.value.trim() || 'india-1';

  lobbyError.hidden = true;
  joinBtn.disabled = true;
  joinBtn.textContent = 'Connecting...';

  const game = new GameApp(appEl, playerName);
  const res = await game.start(roomCode);

  if (!res.ok) {
    await game.dispose();
    lobbyError.textContent = res.error || 'Could not join room.';
    lobbyError.hidden = false;
    joinBtn.disabled = false;
    joinBtn.textContent = 'Join World';
    return;
  }

  activeGame = game;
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
  joinBtn.textContent = 'Join World';
});

leaveBtn.addEventListener('click', async () => {
  if (activeGame) {
    await activeGame.dispose();
    activeGame = null;
  }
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
