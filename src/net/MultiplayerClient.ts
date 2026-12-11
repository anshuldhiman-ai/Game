import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import * as THREE from 'three';
import { AutoRickshaw } from '../entities/AutoRickshaw';
import { MaleCharacter, appearanceForId } from '../entities/MaleCharacter';
import type { PlayerNetState } from '../types';

export const MAX_PLAYERS_PER_ROOM = 5;

interface RemoteAvatar {
  character: MaleCharacter;
  rickshaw: AutoRickshaw;
  label: THREE.Sprite;
  target: PlayerNetState;
}

function makeNameLabel(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = 'rgba(10, 14, 22, 0.82)';
  ctx.beginPath();
  ctx.roundRect(16, 10, 224, 44, 22);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 153, 51, 0.65)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.font = '600 22px Inter, Segoe UI, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 16), 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.2, 0.55, 1);
  return sprite;
}

export function isSupabaseConfigured(): boolean {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return Boolean(url && key && !url.includes('your-project-id') && !key.includes('your-anon-key'));
}

export class MultiplayerClient {
  public readonly localId = crypto.randomUUID();
  private supabase: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private remotes = new Map<string, RemoteAvatar>();
  private scene: THREE.Scene;
  private onPlayerCountChange: (count: number, statusText: string) => void;
  private lastBroadcastAt = 0;

  constructor(
    scene: THREE.Scene,
    onPlayerCountChange: (count: number, statusText: string) => void,
  ) {
    this.scene = scene;
    this.onPlayerCountChange = onPlayerCountChange;
  }

  public async connect(roomCode: string, playerName: string): Promise<{ ok: boolean; error?: string }> {
    if (!isSupabaseConfigured()) {
      this.onPlayerCountChange(1, 'Offline Solo');
      return { ok: true };
    }

    const url = import.meta.env.VITE_SUPABASE_URL as string;
    const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
    this.supabase = createClient(url, key, {
      realtime: { params: { eventsPerSecond: 20 } },
    });

    const channel = this.supabase.channel(`room:${roomCode}`, {
      config: {
        presence: { key: this.localId },
        broadcast: { self: false },
      },
    });
    this.channel = channel;

    channel.on('broadcast', { event: 'state' }, ({ payload }) => {
      const state = payload as PlayerNetState;
      if (!state || state.id === this.localId) return;
      this.upsertRemote(state);
    });

    channel.on('presence', { event: 'sync' }, () => {
      const presence = channel.presenceState();
      const activeIds = Object.keys(presence);
      for (const existingId of Array.from(this.remotes.keys())) {
        if (!activeIds.includes(existingId)) {
          this.removeRemote(existingId);
        }
      }
      this.onPlayerCountChange(Math.min(activeIds.length, MAX_PLAYERS_PER_ROOM), 'Live • Supabase');
    });

    const joinResult = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      channel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          const currentPresence = channel.presenceState();
          const currentCount = Object.keys(currentPresence).length;
          if (currentCount >= MAX_PLAYERS_PER_ROOM) {
            await channel.unsubscribe();
            resolve({ ok: false, error: `Room "${roomCode}" is full (max ${MAX_PLAYERS_PER_ROOM} players).` });
            return;
          }
          await channel.track({ name: playerName, joinedAt: Date.now() });
          resolve({ ok: true });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          resolve({ ok: false, error: 'Failed to connect to Supabase Realtime.' });
        }
      });
    });

    if (!joinResult.ok) {
      await this.disconnect();
    }
    return joinResult;
  }

  public broadcastState(state: Omit<PlayerNetState, 'id' | 'timestamp'>): void {
    if (!this.channel) return;
    const now = performance.now();
    if (now - this.lastBroadcastAt < 50) return;
    this.lastBroadcastAt = now;

    void this.channel.send({
      type: 'broadcast',
      event: 'state',
      payload: {
        ...state,
        id: this.localId,
        timestamp: Date.now(),
      } satisfies PlayerNetState,
    });
  }

  private upsertRemote(state: PlayerNetState): void {
    let remote = this.remotes.get(state.id);
    if (!remote) {
      const character = new MaleCharacter(undefined, appearanceForId(state.id));
      const rickshaw = new AutoRickshaw(state.rx, state.rz);
      const label = makeNameLabel(state.name);

      character.group.position.set(state.px, state.py, state.pz);
      this.scene.add(rickshaw.group);
      this.scene.add(character.group);
      this.scene.add(label);

      remote = { character, rickshaw, label, target: state };
      this.remotes.set(state.id, remote);
    } else {
      remote.target = state;
    }
  }

  private removeRemote(id: string): void {
    const remote = this.remotes.get(id);
    if (!remote) return;
    this.scene.remove(remote.character.group);
    this.scene.remove(remote.rickshaw.group);
    this.scene.remove(remote.label);
    this.remotes.delete(id);
  }

  public updateRemotes(dt: number): void {
    const alpha = Math.min(1, dt * 12);
    for (const remote of this.remotes.values()) {
      const t = remote.target;

      remote.rickshaw.group.position.x = THREE.MathUtils.lerp(remote.rickshaw.group.position.x, t.rx, alpha);
      remote.rickshaw.group.position.z = THREE.MathUtils.lerp(remote.rickshaw.group.position.z, t.rz, alpha);
      remote.rickshaw.group.rotation.y = lerpAngle(remote.rickshaw.group.rotation.y, t.ryaw, alpha);
      remote.rickshaw.steerAngle = THREE.MathUtils.lerp(remote.rickshaw.steerAngle, t.rsteer, alpha);
      remote.rickshaw.speed = t.mode === 'driving' ? t.speed : 0;
      remote.rickshaw.applyVisualWheels(dt);

      if (t.mode === 'driving') {
        remote.character.isSeated = true;
        if (remote.character.group.parent !== remote.rickshaw.seatAnchor) {
          remote.rickshaw.seatAnchor.add(remote.character.group);
          remote.character.group.position.set(0, 0, 0);
          remote.character.group.rotation.set(0, 0, 0);
        }
        remote.character.playAnimation('Idle', dt);
        remote.label.position.set(remote.rickshaw.group.position.x, 2.55, remote.rickshaw.group.position.z);
      } else {
        remote.character.isSeated = false;
        if (remote.character.group.parent !== this.scene) {
          this.scene.add(remote.character.group);
        }
        remote.character.group.position.x = THREE.MathUtils.lerp(remote.character.group.position.x, t.px, alpha);
        remote.character.group.position.y = THREE.MathUtils.lerp(remote.character.group.position.y, t.py, alpha);
        remote.character.group.position.z = THREE.MathUtils.lerp(remote.character.group.position.z, t.pz, alpha);
        remote.character.group.rotation.y = lerpAngle(remote.character.group.rotation.y, t.yaw, alpha);
        const anim = t.speed > 6.0 ? 'Run' : t.speed > 0.35 ? 'Walk' : 'Idle';
        remote.character.playAnimation(anim, dt);
        remote.label.position.set(
          remote.character.group.position.x,
          remote.character.group.position.y + 2.35,
          remote.character.group.position.z,
        );
      }
    }
  }

  public async disconnect(): Promise<void> {
    for (const id of Array.from(this.remotes.keys())) {
      this.removeRemote(id);
    }
    if (this.channel) {
      await this.channel.unsubscribe();
      this.channel = null;
    }
    this.supabase = null;
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
