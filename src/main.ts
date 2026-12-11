import './style.css';
import { injectSpeedInsights } from '@vercel/speed-insights';
import { GameApp } from './game/GameApp';
import { isSupabaseConfigured } from './net/MultiplayerClient';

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

let activeGame: GameApp | null = null;

if (isSupabaseConfigured()) {
  hintEl.textContent = 'Supabase Realtime detected: multiplayer rooms (up to 5 players) are active.';
} else {
  hintEl.textContent =
    'No Supabase keys in .env yet — you will launch in Offline Solo Mode. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable 5-player online rooms.';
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
