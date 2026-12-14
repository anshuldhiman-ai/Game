import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { MaleCharacter, appearanceForId } from '../entities/MaleCharacter';
import { buildVehicleVisual, type VehicleVisual } from '../entities/vehicle/VehicleBuilders';
import { findVehicle, VEHICLE_SPAWNS } from '../entities/vehicle/VehicleCatalogue';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { STATIC_GROUPS } from '../physics/VehiclePhysics';
import type { PlayerNetState } from '../types';
import type { VoiceSignalEnvelope, VoiceSignalPayload } from './VoiceChat';

export const MAX_PLAYERS_PER_ROOM = 10;

const _remoteTargetQuat = new THREE.Quaternion();
const _steerQ = new THREE.Quaternion();
const _spinQ = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);

interface RemoteAvatar {
  character: MaleCharacter;
  vehicleGroup: THREE.Group;
  vehicleVisual: VehicleVisual | null;
  vehicleId: string | null;
  vehicleColor?: number;
  vehicleBody?: RAPIER.RigidBody;
  headlightL?: THREE.SpotLight;
  headlightR?: THREE.SpotLight;
  wheelSpin: number;
  predX: number;
  predY: number;
  predZ: number;
  predYaw: number;
  packetAge: number;
  label: THREE.Sprite;
  target: PlayerNetState;
}

function makeNameLabel(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
  ctx.beginPath();
  ctx.roundRect(12, 10, 360, 76, 32);
  ctx.fill();
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
  ctx.lineWidth = 3.5;
  ctx.stroke();

  ctx.font = '800 34px Inter, Segoe UI, sans-serif';
  ctx.fillStyle = '#fde047';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 16), 192, 49);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(4.0, 1.0, 1);
  sprite.renderOrder = 999;
  return sprite;
}

export function isSupabaseConfigured(): boolean {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return Boolean(url && key && !url.includes('your-project-id') && !key.includes('your-anon-key'));
}

const HELI_PASSENGER_SEATS: ReadonlyArray<[number, number, number]> = [
  [0.34, 0.72, 0.88],   // Seat 1: Co-pilot (front right)
  [-0.38, 0.68, -0.05], // Seat 2: Rear left
  [0.38, 0.68, -0.05],  // Seat 3: Rear right (max 4 total including pilot)
];
const BUS_PASSENGER_SEATS: ReadonlyArray<[number, number, number]> = [
  [0.62, 0.42, 1.2],
  [-0.62, 0.42, 1.2],
  [0.62, 0.42, -0.4],
  [-0.62, 0.42, -0.4],
];

function isMultiSeatVehicle(id?: string): boolean {
  return id === 'bus' || id === 'bus-v2' || id === 'helicopter' || id === 'chopper-rudra' || id === 'chopper-vip';
}

function isHelicopterVehicle(id?: string): boolean {
  return id === 'helicopter' || id === 'chopper-rudra' || id === 'chopper-vip';
}

export function getMultiSeatOffset(vehicleId: string | undefined, seatIndex: number): [number, number, number] {
  const list = isHelicopterVehicle(vehicleId) ? HELI_PASSENGER_SEATS : BUS_PASSENGER_SEATS;
  return list[Math.max(0, Math.min(list.length - 1, seatIndex - 1))] ?? list[0];
}

export interface MultiSeatTarget {
  id: string;
  name: string;
  dist: number;
  vehicleId: string;
  freeSeatIndex: number;
  full: boolean;
}

export class MultiplayerClient {
  public readonly localId = crypto.randomUUID();
  private supabase: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private remotes = new Map<string, RemoteAvatar>();
  private scene: THREE.Scene;
  private physics: PhysicsWorld | null = null;
  private onPlayerCountChange: (count: number, statusText: string) => void;
  private lastBroadcastAt = 0;
  private onSlapCallback?: (attackerName: string, dirX: number, dirZ: number, attackerId?: string) => void;
  private onVoiceSignalCallback?: (env: VoiceSignalEnvelope) => void;
  private onPeerLeftCallback?: (peerId: string) => void;
  private onWorldEnvCallback?: (timeOfDayIndex: number, monsoonActive?: boolean) => void;
  private onPeerJoinedCallback?: (peerId: string) => void;
  private onDemolishCallback?: (structureId: string) => void;
  private onPresenceSyncCallback?: (activePeerIds: string[]) => void;
  private onGrenadeCallback?: (px: number, py: number, pz: number, vx: number, vy: number, vz: number, fuse: number) => void;
  private onCarDamageCallback?: (spawnIndex: number, damageLevel: number) => void;
  private onResetCarsCallback?: () => void;

  constructor(
    scene: THREE.Scene,
    onPlayerCountChange: (count: number, statusText: string) => void,
    onSlap?: (attackerName: string, dirX: number, dirZ: number, attackerId?: string) => void,
    onVoiceSignal?: (env: VoiceSignalEnvelope) => void,
    onPeerLeft?: (peerId: string) => void,
    onWorldEnv?: (timeOfDayIndex: number, monsoonActive?: boolean) => void,
    onPeerJoined?: (peerId: string) => void,
    onDemolish?: (structureId: string) => void,
    onPresenceSync?: (activePeerIds: string[]) => void,
    onGrenade?: (px: number, py: number, pz: number, vx: number, vy: number, vz: number, fuse: number) => void,
    onCarDamage?: (spawnIndex: number, damageLevel: number) => void,
    onResetCars?: () => void,
  ) {
    this.scene = scene;
    this.onPlayerCountChange = onPlayerCountChange;
    this.onSlapCallback = onSlap;
    this.onVoiceSignalCallback = onVoiceSignal;
    this.onPeerLeftCallback = onPeerLeft;
    this.onWorldEnvCallback = onWorldEnv;
    this.onPeerJoinedCallback = onPeerJoined;
    this.onDemolishCallback = onDemolish;
    this.onPresenceSyncCallback = onPresenceSync;
    this.onGrenadeCallback = onGrenade;
    this.onCarDamageCallback = onCarDamage;
    this.onResetCarsCallback = onResetCars;
  }

  public setPhysicsWorld(physics: PhysicsWorld): void {
    this.physics = physics;
  }

  public async connect(roomCode: string, playerName: string): Promise<{ ok: boolean; error?: string }> {
    if (!isSupabaseConfigured()) {
      this.onPlayerCountChange(1, 'Offline Solo');
      return { ok: true };
    }

    const url = import.meta.env.VITE_SUPABASE_URL as string;
    const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
    this.supabase = createClient(url, key, {
      realtime: { params: { eventsPerSecond: 60 } },
    });

    const channel = this.supabase.channel(`room:${roomCode}`, {
      config: {
        presence: { key: this.localId },
        broadcast: { self: false },
      },
    });
    this.channel = channel;

    channel.on('broadcast', { event: 'state' }, ({ payload }) => {
      if (!isPlayerNetState(payload)) return;
      const state = payload;
      if (state.id === this.localId) return;
      this.upsertRemote(state);
    });

    channel.on('broadcast', { event: 'slap' }, ({ payload }) => {
      const data = payload as { targetId?: string; attackerName?: string; attackerId?: string; dirX?: number; dirZ?: number } | undefined;
      if (data?.targetId === this.localId) {
        this.onSlapCallback?.(data.attackerName || 'Another Player', data.dirX ?? 0, data.dirZ ?? 1, data.attackerId);
      }
    });

    channel.on('broadcast', { event: 'voice' }, ({ payload }) => {
      const env = payload as VoiceSignalEnvelope | undefined;
      if (env && env.from && env.signal) {
        this.onVoiceSignalCallback?.(env);
      }
    });

    channel.on('broadcast', { event: 'world_env' }, ({ payload }) => {
      const data = payload as { timeOfDayIndex?: number; monsoonActive?: boolean } | undefined;
      if (typeof data?.timeOfDayIndex === 'number') {
        this.onWorldEnvCallback?.(data.timeOfDayIndex, data.monsoonActive);
      }
    });

    channel.on('broadcast', { event: 'world_demolish' }, ({ payload }) => {
      const data = payload as { structureId?: string } | undefined;
      if (typeof data?.structureId === 'string') {
        this.onDemolishCallback?.(data.structureId);
      }
    });

    channel.on('broadcast', { event: 'world_grenade' }, ({ payload }) => {
      const d = payload as { px?: number; py?: number; pz?: number; vx?: number; vy?: number; vz?: number; fuse?: number } | undefined;
      if (
        d &&
        Number.isFinite(d.px) &&
        Number.isFinite(d.py) &&
        Number.isFinite(d.pz) &&
        Number.isFinite(d.vx) &&
        Number.isFinite(d.vy) &&
        Number.isFinite(d.vz) &&
        Number.isFinite(d.fuse)
      ) {
        this.onGrenadeCallback?.(d.px!, d.py!, d.pz!, d.vx!, d.vy!, d.vz!, d.fuse!);
      }
    });

    channel.on('broadcast', { event: 'world_car_damage' }, ({ payload }) => {
      const d = payload as { spawnIndex?: number; damageLevel?: number } | undefined;
      if (d && Number.isFinite(d.spawnIndex) && Number.isFinite(d.damageLevel)) {
        this.onCarDamageCallback?.(d.spawnIndex!, d.damageLevel!);
      }
    });

    channel.on('broadcast', { event: 'world_reset_cars' }, () => {
      this.onResetCarsCallback?.();
    });

    channel.on('presence', { event: 'leave' }, ({ leftPresences }) => {
      for (const p of leftPresences as Array<{ key?: string; presence_ref?: string }>) {
        if (p?.key && p.key !== this.localId) {
          this.removeRemote(p.key);
        }
      }
      const activeIds = Object.keys(channel.presenceState()).filter((id) => id !== this.localId);
      this.onPresenceSyncCallback?.(activeIds);
    });

    channel.on('presence', { event: 'sync' }, () => {
      const presence = channel.presenceState();
      const activeIds = Object.keys(presence);
      for (const existingId of Array.from(this.remotes.keys())) {
        if (!activeIds.includes(existingId)) {
          this.removeRemote(existingId);
        }
      }
      this.onPresenceSyncCallback?.(activeIds.filter((id) => id !== this.localId));
      this.onPlayerCountChange(Math.min(activeIds.length, MAX_PLAYERS_PER_ROOM), 'Online • 10P');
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
          resolve({ ok: false, error: 'Could not connect to multiplayer room.' });
        }
      });
    });

    if (!joinResult.ok) {
      await this.disconnect();
    }
    return joinResult;
  }

  private lastSentMode: string | null = null;
  private lastSentVehicleIdx: number | undefined = undefined;

  public broadcastState(state: Omit<PlayerNetState, 'id' | 'timestamp'>): void {
    if (!this.channel) return;
    const now = performance.now();
    const stateChanged =
      state.mode !== this.lastSentMode || state.vehicleSpawnIndex !== this.lastSentVehicleIdx;
    const isMoving = Math.abs(state.speed) > 0.15 || Math.abs(state.vy ?? 0) > 0.25;
    const minInterval = stateChanged ? 0 : isMoving ? 40 : 110;
    if (now - this.lastBroadcastAt < minInterval) return;
    this.lastBroadcastAt = now;
    this.lastSentMode = state.mode;
    this.lastSentVehicleIdx = state.vehicleSpawnIndex;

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

  public sendSlap(targetId: string, attackerName: string, dirX = 0, dirZ = 1): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'slap',
      payload: { targetId, attackerName, attackerId: this.localId, dirX, dirZ },
    });
  }

  public getRemoteSpectatePose(peerId: string): { pos: THREE.Vector3; yaw: number; driving: boolean } | null {
    const remote = this.remotes.get(peerId);
    if (!remote) return null;
    const driving = remote.target.mode === 'driving';
    const pos = driving ? remote.vehicleGroup.position.clone() : remote.character.group.position.clone();
    const yaw = driving ? remote.vehicleGroup.rotation.y : remote.character.group.rotation.y;
    return { pos, yaw, driving };
  }

  public sendWorldEnv(timeOfDayIndex: number, monsoonActive: boolean): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'world_env',
      payload: { timeOfDayIndex, monsoonActive },
    });
  }

  public sendDemolish(structureId: string): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'world_demolish',
      payload: { structureId },
    });
  }

  public sendGrenade(px: number, py: number, pz: number, vx: number, vy: number, vz: number, fuse: number): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'world_grenade',
      payload: { px, py, pz, vx, vy, vz, fuse },
    });
  }

  public sendCarDamage(spawnIndex: number, damageLevel: number): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'world_car_damage',
      payload: { spawnIndex, damageLevel },
    });
  }

  public sendResetCars(): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'world_reset_cars',
      payload: {},
    });
  }

  public sendVoiceSignal(toPeerId: string | undefined, signal: VoiceSignalPayload): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'voice',
      payload: {
        from: this.localId,
        to: toPeerId,
        signal,
      } satisfies VoiceSignalEnvelope,
    });
  }

  public getPeerIds(): string[] {
    const ids = new Set<string>(this.remotes.keys());
    if (this.channel) {
      for (const id of Object.keys(this.channel.presenceState())) {
        if (id !== this.localId) ids.add(id);
      }
    }
    return Array.from(ids);
  }

  public getRemoteMapPositions(): Array<{ name: string; x: number; z: number; driving: boolean }> {
    const out: Array<{ name: string; x: number; z: number; driving: boolean }> = [];
    for (const remote of this.remotes.values()) {
      const driving = remote.target.mode === 'driving';
      const pos = driving ? remote.vehicleGroup.position : remote.character.group.position;
      out.push({
        name: remote.target.name,
        x: pos.x,
        z: pos.z,
        driving,
      });
    }
    return out;
  }

  public getOccupiedVehicleIndices(): Set<number> {
    const occupied = new Set<number>();
    for (const remote of this.remotes.values()) {
      if (remote.target.mode === 'driving' && typeof remote.target.vehicleSpawnIndex === 'number') {
        occupied.add(remote.target.vehicleSpawnIndex);
      }
    }
    return occupied;
  }

  public findNearestRemotePlayer(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    range = 1.65,
  ): { id: string; name: string; hitPos: THREE.Vector3 } | null {
    let bestId: string | null = null;
    let bestDistSq = range * range;
    const hitPos = new THREE.Vector3();

    for (const [id, remote] of this.remotes.entries()) {
      if (remote.target.mode !== 'foot') continue;
      const rx = remote.character.group.position.x;
      const ry = remote.character.group.position.y;
      const rz = remote.character.group.position.z;
      const dx = rx - pos.x;
      const dz = rz - pos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > bestDistSq) continue;
      const dot = dx * fwd.x + dz * fwd.z;
      if (distSq > 0.35 && dot < 0.25) continue;
      bestDistSq = distSq;
      bestId = id;
      hitPos.set(rx, ry + 1.35, rz);
    }

    if (!bestId) return null;
    return { id: bestId, name: this.remotes.get(bestId)!.target.name, hitPos };
  }

  /** Strict crosshair ray-to-body intersection with zero auto-aim snapping. */
  public findRemotePlayerAlongRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist = 140,
  ): { id: string; name: string; hitPos: THREE.Vector3; headshot: boolean } | null {
    let bestId: string | null = null;
    let bestDist = maxDist;
    let bestHead = false;
    const hitPos = new THREE.Vector3();
    const toTarget = new THREE.Vector3();
    const closest = new THREE.Vector3();

    for (const [id, remote] of this.remotes.entries()) {
      if (remote.target.mode !== 'foot') continue;
      const rx = remote.character.group.position.x;
      const ry = remote.character.group.position.y;
      const rz = remote.character.group.position.z;
      toTarget.set(rx - origin.x, ry + 1.0 - origin.y, rz - origin.z);
      const proj = toTarget.dot(dir);
      if (proj <= 0 || proj > bestDist) continue;

      closest.copy(origin).addScaledVector(dir, proj);
      const horizDist = Math.hypot(closest.x - rx, closest.z - rz);
      const dy = closest.y - ry;
      if (horizDist < 0.42 && dy >= 0 && dy <= 1.95) {
        bestDist = proj;
        bestId = id;
        bestHead = dy >= 1.45;
        hitPos.copy(closest);
      }
    }

    if (!bestId) return null;
    return { id: bestId, name: this.remotes.get(bestId)!.target.name, hitPos, headshot: bestHead };
  }

  public findNearestRemoteMultiSeat(pos: THREE.Vector3): MultiSeatTarget | null {
    let best: MultiSeatTarget | null = null;
    for (const [id, remote] of this.remotes.entries()) {
      const vid = remote.target.vehicleId;
      if (remote.target.mode !== 'driving' || !isMultiSeatVehicle(vid)) continue;
      const dist = pos.distanceTo(remote.vehicleGroup.position);
      const maxRange = isHelicopterVehicle(vid) ? 6.2 : 6.8;
      if (dist < maxRange && (!best || dist < best.dist)) {
        const seats = isHelicopterVehicle(vid) ? HELI_PASSENGER_SEATS : BUS_PASSENGER_SEATS;
        const used = new Set<number>();
        for (const r of this.remotes.values()) {
          if (r.target.ridingVehiclePeerId === id && typeof r.target.ridingSeatIndex === 'number') {
            used.add(r.target.ridingSeatIndex);
          }
        }
        let freeSeatIndex = -1;
        for (let s = 1; s <= seats.length; s++) {
          if (!used.has(s)) {
            freeSeatIndex = s;
            break;
          }
        }
        best = {
          id,
          name: remote.target.name,
          dist,
          vehicleId: vid!,
          freeSeatIndex,
          full: freeSeatIndex === -1,
        };
      }
    }
    return best;
  }

  public getRemoteMultiSeatPose(
    id: string,
    seatIndex = 1,
  ): {
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    yaw: number;
    speed: number;
    vehicleId: string;
    seatLocal: [number, number, number];
  } | null {
    const remote = this.remotes.get(id);
    const vid = remote?.target.vehicleId;
    if (!remote || remote.target.mode !== 'driving' || !isMultiSeatVehicle(vid)) {
      return null;
    }
    return {
      pos: remote.vehicleGroup.position.clone(),
      quat: remote.vehicleGroup.quaternion.clone(),
      yaw: remote.vehicleGroup.rotation.y,
      speed: remote.target.speed,
      vehicleId: vid!,
      seatLocal: getMultiSeatOffset(vid, seatIndex),
    };
  }

  public findNearestRemoteBus(pos: THREE.Vector3): { id: string; name: string; dist: number } | null {
    const m = this.findNearestRemoteMultiSeat(pos);
    return m ? { id: m.id, name: m.name, dist: m.dist } : null;
  }

  public getRemoteBusPose(id: string): { pos: THREE.Vector3; yaw: number; speed: number } | null {
    const p = this.getRemoteMultiSeatPose(id, 1);
    return p ? { pos: p.pos, yaw: p.yaw, speed: p.speed } : null;
  }

  private upsertRemote(state: PlayerNetState): void {
    let remote = this.remotes.get(state.id);
    if (!remote) {
      const character = new MaleCharacter(undefined, appearanceForId(state.id));
      const vehicleGroup = new THREE.Group();
      vehicleGroup.position.set(state.rx, state.ry ?? 0, state.rz);
      if (
        Number.isFinite(state.rqx) &&
        Number.isFinite(state.rqy) &&
        Number.isFinite(state.rqz) &&
        Number.isFinite(state.rqw)
      ) {
        vehicleGroup.quaternion.set(state.rqx!, state.rqy!, state.rqz!, state.rqw!).normalize();
      } else {
        vehicleGroup.rotation.y = state.ryaw;
      }
      const label = makeNameLabel(state.name);

      character.group.position.set(state.px, state.py, state.pz);
      this.scene.add(vehicleGroup);
      this.scene.add(character.group);
      this.scene.add(label);

      const isDriving = state.mode === 'driving';
      remote = {
        character,
        vehicleGroup,
        vehicleVisual: null,
        vehicleId: null,
        wheelSpin: 0,
        predX: isDriving ? state.rx : state.px,
        predY: isDriving ? (state.ry ?? 0) : state.py,
        predZ: isDriving ? state.rz : state.pz,
        predYaw: isDriving ? state.ryaw : state.yaw,
        packetAge: 0,
        label,
        target: state,
      };
      this.remotes.set(state.id, remote);
      this.onPeerJoinedCallback?.(state.id);
    } else {
      if (state.timestamp < remote.target.timestamp) return;
      remote.target = state;
      const isDriving = state.mode === 'driving';
      remote.predX = isDriving ? state.rx : state.px;
      remote.predY = isDriving ? (state.ry ?? 0) : state.py;
      remote.predZ = isDriving ? state.rz : state.pz;
      remote.predYaw = isDriving ? state.ryaw : state.yaw;
      remote.packetAge = 0;
    }
  }

  private removeRemote(id: string): void {
    const remote = this.remotes.get(id);
    if (!remote) return;
    if (remote.vehicleBody && this.physics) {
      this.physics.world.removeRigidBody(remote.vehicleBody);
      remote.vehicleBody = undefined;
    }
    this.scene.remove(remote.character.group);
    this.scene.remove(remote.vehicleGroup);
    this.scene.remove(remote.label);
    this.remotes.delete(id);
    this.onPeerLeftCallback?.(id);
  }

  private ensureRemoteVehicle(remote: RemoteAvatar, vehicleId: string, vehicleColor?: number): void {
    if (
      remote.vehicleId === vehicleId &&
      remote.vehicleColor === vehicleColor &&
      remote.vehicleVisual
    ) {
      return;
    }

    if (remote.character.group.parent !== this.scene) {
      this.scene.add(remote.character.group);
    }
    remote.vehicleGroup.clear();

    const def = findVehicle(vehicleId);
    const visual = buildVehicleVisual(def.id, def.spec, vehicleColor);
    visual.root.position.y = visual.groundDropY ?? 0;
    remote.vehicleGroup.add(visual.root);

    if (!visual.wheelsAreInPlace) {
      for (const w of visual.wheels) {
        remote.vehicleGroup.add(w);
      }
    }

    remote.vehicleVisual = visual;
    remote.vehicleId = vehicleId;
    remote.vehicleColor = vehicleColor;

    // Real SpotLight headlights attached in vehicle-local space (+Z forward)
    const half = def.spec.half;
    const frontZ = half[2] * 0.96;
    const sideX = half[0] * 0.64;
    const lampY = def.id === 'bus' ? 1.05 : half[1] * 0.68;
    const hlL = new THREE.SpotLight(0xf4f8ff, 0, 85, Math.PI / 3.8, 0.72, 1.55);
    const hlR = new THREE.SpotLight(0xf4f8ff, 0, 85, Math.PI / 3.8, 0.72, 1.55);
    hlL.position.set(-sideX, lampY, frontZ);
    hlL.target.position.set(-sideX, lampY - 1.6, frontZ + 20);
    hlR.position.set(sideX, lampY, frontZ);
    hlR.target.position.set(sideX, lampY - 1.6, frontZ + 20);
    remote.vehicleGroup.add(hlL, hlL.target, hlR, hlR.target);
    remote.headlightL = hlL;
    remote.headlightR = hlR;

    if (this.physics) {
      if (remote.vehicleBody) {
        this.physics.world.removeRigidBody(remote.vehicleBody);
      }
      const pos = remote.vehicleGroup.position;
      const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, pos.y, pos.z);
      const body = this.physics.world.createRigidBody(bodyDesc);
      const colDesc = RAPIER.ColliderDesc.cuboid(def.spec.half[0], def.spec.half[1], def.spec.half[2])
        .setFriction(0.6)
        .setCollisionGroups(STATIC_GROUPS);
      this.physics.world.createCollider(colDesc, body);
      remote.vehicleBody = body;
    }
  }

  public updateRemotes(dt: number): void {
    const posAlpha = 1 - Math.exp(-16 * dt);
    const rotAlpha = 1 - Math.exp(-18 * dt);
    for (const remote of this.remotes.values()) {
      const t = remote.target;
      remote.packetAge += dt;

      // Dead-reckon along velocity between 25Hz network ticks so high-speed
      // vehicles & walking players glide smoothly without jitter.
      if (remote.packetAge < 0.25) {
        const { vx, vy, vz, yawRate } = t;
        if (
          typeof vx === 'number' &&
          Number.isFinite(vx) &&
          typeof vy === 'number' &&
          Number.isFinite(vy) &&
          typeof vz === 'number' &&
          Number.isFinite(vz)
        ) {
          remote.predX += vx * dt;
          remote.predY += vy * dt;
          remote.predZ += vz * dt;
        } else if (Math.abs(t.speed) > 0.15) {
          const heading = t.mode === 'driving' ? t.ryaw : t.yaw;
          remote.predX += Math.sin(heading) * t.speed * dt;
          remote.predZ += Math.cos(heading) * t.speed * dt;
        }
        if (typeof yawRate === 'number' && Number.isFinite(yawRate)) {
          remote.predYaw += yawRate * dt;
        }
      }

      if (t.mode === 'driving') {
        const vid = t.vehicleId ?? 'auto';
        const vColor =
          t.vehicleColor ??
          (typeof t.vehicleSpawnIndex === 'number' ? VEHICLE_SPAWNS[t.vehicleSpawnIndex]?.color : undefined);
        this.ensureRemoteVehicle(remote, vid, vColor);
        remote.vehicleGroup.visible = true;

        const def = findVehicle(vid);
        const fallbackY = Math.max(...def.spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1]));
        const targetY = Number.isFinite(t.vy) ? remote.predY : (t.ry ?? fallbackY);
        const distJump = Math.hypot(
          remote.predX - remote.vehicleGroup.position.x,
          remote.predZ - remote.vehicleGroup.position.z,
        );
        if (distJump > 25) {
          remote.vehicleGroup.position.set(remote.predX, targetY, remote.predZ);
        } else {
          remote.vehicleGroup.position.x = THREE.MathUtils.lerp(remote.vehicleGroup.position.x, remote.predX, posAlpha);
          remote.vehicleGroup.position.y = THREE.MathUtils.lerp(remote.vehicleGroup.position.y, targetY, posAlpha);
          remote.vehicleGroup.position.z = THREE.MathUtils.lerp(remote.vehicleGroup.position.z, remote.predZ, posAlpha);
        }
        if (
          Number.isFinite(t.rqx) &&
          Number.isFinite(t.rqy) &&
          Number.isFinite(t.rqz) &&
          Number.isFinite(t.rqw)
        ) {
          _remoteTargetQuat.set(t.rqx!, t.rqy!, t.rqz!, t.rqw!).normalize();
          remote.vehicleGroup.quaternion.slerp(_remoteTargetQuat, rotAlpha);
        } else {
          _remoteTargetQuat.setFromAxisAngle(_upAxis, remote.predYaw);
          remote.vehicleGroup.quaternion.slerp(_remoteTargetQuat, rotAlpha);
        }

        const vis = remote.vehicleVisual;
        if (vis) {
          const radius = def.spec.wheels[0]?.radius ?? 0.34;
          remote.wheelSpin += (t.speed * dt) / Math.max(0.15, radius);
          if (vis.wheelsAreInPlace && vis.inPlaceWheels) {
            for (let i = 0; i < vis.inPlaceWheels.length; i++) {
              const w = vis.inPlaceWheels[i];
              const specIdx = w.specIndex ?? i;
              const isFront = def.spec.wheels[specIdx]?.steer ?? false;
              _steerQ.setFromAxisAngle(w.up, isFront ? t.rsteer : 0);
              _spinQ.setFromAxisAngle(w.axle, remote.wheelSpin);
              w.object.quaternion.copy(w.rest).multiply(_steerQ).multiply(_spinQ);
            }
          } else {
            for (let i = 0; i < vis.wheels.length && i < def.spec.wheels.length; i++) {
              const w = def.spec.wheels[i];
              const wheelMesh = vis.wheels[i];
              wheelMesh.position.set(w.mount[0], w.mount[1] - w.suspensionRest, w.mount[2]);
              wheelMesh.rotation.order = 'YXZ';
              wheelMesh.rotation.set(remote.wheelSpin, w.steer ? t.rsteer : 0, 0);
            }
          }

          remote.character.isSeated = true;
          remote.character.steerInput = t.rsteer;
          if (remote.character.group.parent !== vis.seatAnchor) {
            vis.seatAnchor.add(remote.character.group);
            remote.character.group.position.set(0, 0, 0);
            remote.character.group.rotation.set(0, 0, 0);
            remote.character.group.scale.setScalar(1);
          }
          remote.character.playAnimation('Idle', dt);

          if (isHelicopterVehicle(vid)) {
            const mainRotor = vis.root.getObjectByName('heli-main-rotor');
            if (mainRotor) mainRotor.rotation.y += dt * 32;
            const tailRotor = vis.root.getObjectByName('heli-tail-rotor');
            if (tailRotor) tailRotor.rotation.x += dt * 42;
          }

          // Sync remote vehicle brake & reverse lights
          vis.brakeLightMat.emissiveIntensity = THREE.MathUtils.lerp(
            vis.brakeLightMat.emissiveIntensity,
            t.braking ? 4.2 : 0.45,
            Math.min(1, dt * 14),
          );
          if (vis.reverseLightMat) {
            vis.reverseLightMat.emissiveIntensity = THREE.MathUtils.lerp(
              vis.reverseLightMat.emissiveIntensity,
              t.reversing ? 3.8 : 0.0,
              Math.min(1, dt * 16),
            );
          }
        }

        // Sync remote vehicle headlights (0 = OFF, 1 = LOW BEAM, 2 = HIGH BEAM)
        const hlMode = t.headlightMode ?? 0;
        if (remote.headlightL && remote.headlightR) {
          const isHigh = hlMode === 2;
          const intensity = hlMode === 0 ? 0 : isHigh ? 360 : 155;
          const dist = isHigh ? 175 : 85;
          const angle = isHigh ? Math.PI / 5.4 : Math.PI / 3.8;
          const aimZ = def.spec.half[2] * 0.96 + (isHigh ? 44 : 18);
          const aimY = (def.id === 'bus' ? 1.05 : def.spec.half[1] * 0.68) + (isHigh ? -0.55 : -1.75);
          for (const spot of [remote.headlightL, remote.headlightR]) {
            spot.intensity = intensity;
            spot.distance = dist;
            spot.angle = angle;
            spot.decay = 2.0;
            spot.target.position.z = aimZ;
            spot.target.position.y = aimY;
          }
        }

        const gs = Math.max(1, t.giantScale ?? 1);
        remote.vehicleGroup.scale.setScalar(gs);

        if (remote.vehicleBody) {
          remote.vehicleBody.setEnabled(true);
          const q = remote.vehicleGroup.quaternion;
          remote.vehicleBody.setNextKinematicTranslation({
            x: remote.vehicleGroup.position.x,
            y: remote.vehicleGroup.position.y,
            z: remote.vehicleGroup.position.z,
          });
          remote.vehicleBody.setNextKinematicRotation({
            x: q.x,
            y: q.y,
            z: q.z,
            w: q.w,
          });
        }

        const labelHeight = (def.id === 'bus' || def.id === 'bus-v2' ? 4.2 : 2.55) * gs;
        remote.label.position.set(
          remote.vehicleGroup.position.x,
          remote.vehicleGroup.position.y + labelHeight,
          remote.vehicleGroup.position.z,
        );
      } else {
        remote.vehicleGroup.visible = false;
        if (remote.vehicleBody) {
          remote.vehicleBody.setEnabled(false);
        }
        const hostPeer = t.ridingVehiclePeerId ? this.remotes.get(t.ridingVehiclePeerId) : undefined;
        if (hostPeer && hostPeer.target.mode === 'driving' && isMultiSeatVehicle(hostPeer.target.vehicleId)) {
          remote.character.isSeated = true;
          if (remote.character.group.parent !== this.scene) {
            this.scene.add(remote.character.group);
          }
          const [sx, sy, sz] = getMultiSeatOffset(hostPeer.target.vehicleId, t.ridingSeatIndex ?? 1);
          const seatWorld = new THREE.Vector3(sx, sy - 0.38, sz).applyQuaternion(hostPeer.vehicleGroup.quaternion);
          remote.character.group.position.copy(hostPeer.vehicleGroup.position).add(seatWorld);
          remote.character.group.quaternion.copy(hostPeer.vehicleGroup.quaternion);
          remote.character.group.scale.setScalar(1);
          remote.character.playAnimation('Idle', dt);
          remote.label.position.set(
            remote.character.group.position.x,
            remote.character.group.position.y + 1.9,
            remote.character.group.position.z,
          );
          continue;
        }
        remote.character.isSeated = false;
        remote.character.isCrouching = Boolean(t.crouching);
        if (remote.character.group.parent !== this.scene) {
          // The avatar is a child of the seat while driving. Preserve its world
          // pose before detaching or it briefly appears at the world origin.
          remote.character.group.getWorldPosition(remote.character.group.position);
          remote.character.group.getWorldQuaternion(remote.character.group.quaternion);
          this.scene.add(remote.character.group);
        }
        const gs = Math.max(1, t.giantScale ?? 1);
        remote.character.group.scale.setScalar(gs);
        remote.character.group.position.x = THREE.MathUtils.lerp(remote.character.group.position.x, remote.predX, posAlpha);
        remote.character.group.position.y = THREE.MathUtils.lerp(remote.character.group.position.y, remote.predY, posAlpha);
        remote.character.group.position.z = THREE.MathUtils.lerp(remote.character.group.position.z, remote.predZ, posAlpha);
        remote.character.group.rotation.y = lerpAngle(remote.character.group.rotation.y, remote.predYaw, rotAlpha);
        const anim = t.crouching ? 'Crouch' : t.speed > 6.0 ? 'Run' : t.speed > 0.35 ? 'Walk' : 'Idle';
        remote.character.playAnimation(anim, dt);
        remote.label.position.set(
          remote.character.group.position.x,
          remote.character.group.position.y + 2.35 * gs,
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

function isPlayerNetState(value: unknown): value is PlayerNetState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<PlayerNetState>;
  if (
    typeof state.id !== 'string' ||
    typeof state.name !== 'string' ||
    (state.mode !== 'foot' && state.mode !== 'driving')
  ) {
    return false;
  }

  const requiredNumbers: Array<keyof PlayerNetState> = [
    'px',
    'py',
    'pz',
    'yaw',
    'speed',
    'rx',
    'rz',
    'ryaw',
    'rsteer',
    'timestamp',
  ];
  if (!requiredNumbers.every((key) => Number.isFinite(state[key]))) return false;

  const optionalNumbers: Array<keyof PlayerNetState> = [
    'ry',
    'rqx',
    'rqy',
    'rqz',
    'rqw',
    'vx',
    'vy',
    'vz',
    'yawRate',
    'vehicleColor',
    'vehicleSpawnIndex',
    'giantScale',
  ];
  return optionalNumbers.every((key) => state[key] === undefined || Number.isFinite(state[key]));
}
