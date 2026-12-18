import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { MaleCharacter, appearanceForId } from '../entities/MaleCharacter';
import { buildVehicleVisual, type VehicleVisual } from '../entities/vehicle/VehicleBuilders';
import { findVehicle, VEHICLE_SPAWNS } from '../entities/vehicle/VehicleCatalogue';
import type { VehicleDefinition } from '../entities/Vehicle';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { VEHICLE_SIZE_K } from '../physics/VehiclePhysics';
import { STATIC_GROUPS } from '../physics/VehiclePhysics';
import type { PlayerNetState } from '../types';
import type { CombatBotState } from '../game/CombatSystem';
import { UdpDataSync, type UdpSignalEnvelope, type UdpSignalPayload } from './UdpDataSync';
import type { VoiceSignalEnvelope, VoiceSignalPayload } from './VoiceChat';

export const MAX_PLAYERS_PER_ROOM = 10;

const _steerQ = new THREE.Quaternion();
const _spinQ = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _seatWorld = new THREE.Vector3();
const _remoteTorsoGeometry = new THREE.CapsuleGeometry(0.3, 0.65, 3, 6);
const _remoteHeadGeometry = new THREE.SphereGeometry(0.22, 8, 6);
const _remoteHitboxMaterial = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  colorWrite: false,
  depthWrite: false,
});

export interface PvPHitMessage {
  from: string;
  attackerName: string;
  targetId: string;
  targetName: string;
  damage: number;
  isHeadshot: boolean;
  weaponId: string;
  creatorName?: string;
}

/**
 * Playback slack (ms) behind the sender's clock. Interpolation runs on the
 * SENDER's timeline (corrected by a per-peer latency EMA), so this is pure
 * jitter buffer: one packet interval of margin absorbs bursty WebSocket
 * delivery without adding a flat delay on top of real network latency the way
 * the old arrival-time cursor (fixed 120ms) did.
 */
const PLAYOUT_MARGIN_MS = 70;
/** Snapshots kept per remote (~0.6s at 25Hz). Bounds memory: O(players × 16). */
const SNAP_KEEP = 16;
/** Longest glide past the newest packet (ms) before holding the last pose. */
const MAX_EXTRAP_MS = 450;
/** Beyond this error a remote is teleported instead of lerped (respawn/far move). */
const SNAP_DIST = 25;

/** One received state packet: local arrival time + sender-clock time. */
interface Snapshot {
  /** Local arrival clock — used for buffer eviction only. */
  t: number;
  /** Sender's `Date.now()` when the state was produced — interpolation axis. */
  st: number;
  seq: number;
  state: PlayerNetState;
}

interface RemoteAvatar {
  character: MaleCharacter;
  torsoHitbox: THREE.Mesh;
  headHitbox: THREE.Mesh;
  vehicleGroup: THREE.Group;
  vehicleVisual: VehicleVisual | null;
  vehicleId: string | null;
  vehicleColor?: number;
  vehicleBody?: RAPIER.RigidBody;
  /** Fake additive headlight beams (no real lights — keeps shader cost flat). */
  headBeam?: THREE.Group;
  headBeamMat?: THREE.MeshBasicMaterial;
  wheelSpin: number;
  /** Rendered pose, produced each frame by interpolation over `snaps`. */
  predX: number;
  predY: number;
  predZ: number;
  predYaw: number;
  /** Rendered orientation (slerped from snapshot quats, or yaw-built). */
  predQuat: THREE.Quaternion;
  /**
   * EMA of (senderClock − localArrival) ≈ latency + clock skew. Maps wall
   * time onto the sender's timeline so playback advances smoothly between
   * packets instead of stepping at the packet rate.
   */
  timeOffsetMs: number;
  timeOffsetInit: boolean;
  /** Catalogue definition, cached on vehicle ensure — no per-frame find. */
  vehicleDef: VehicleDefinition | null;
  /** Suspension rest height, cached on vehicle ensure — no per-frame map. */
  wheelRestY: number;
  /** Heli rotors, looked up once on build instead of every frame. */
  mainRotor?: THREE.Object3D;
  tailRotor?: THREE.Object3D;
  /** Arrival-ordered snapshot ring buffer (sequence-guarded on insert). */
  snaps: Snapshot[];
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
  [0.34, 0.46, 0.88],   // Seat 1: Co-pilot (front right)
  [-0.36, 0.42, -0.05], // Seat 2: Rear left
  [0.36, 0.42, -0.05],  // Seat 3: Rear right (max 4 total including pilot)
];
const RAFALE_PASSENGER_SEATS: ReadonlyArray<[number, number, number]> = [
  [0, 0.56, 1.35],      // Seat 1: Tandem rear WSO cockpit (max 2 total including pilot)
];
const B2_PASSENGER_SEATS: ReadonlyArray<[number, number, number]> = [
  [0.42, 0.30, 1.55],   // Seat 1: Co-pilot (front right)
  [-0.42, 0.30, 0.75],  // Seat 2: Rear left crew
  [0.42, 0.30, 0.75],   // Seat 3: Rear right crew (max 4 total including pilot)
];
const BUS_PASSENGER_SEATS: ReadonlyArray<[number, number, number]> = [
  [0.62, 0.42, 1.2],
  [-0.62, 0.42, 1.2],
  [0.62, 0.42, -0.4],
  [-0.62, 0.42, -0.4],
];

function isMultiSeatVehicle(id?: string): boolean {
  return (
    id === 'bus' ||
    id === 'bus-v2' ||
    id === 'scania' ||
    id === 'helicopter' ||
    id === 'chopper-rudra' ||
    id === 'chopper-vip' ||
    id === 'rafale' ||
    id === 'b2-bomber'
  );
}

function isHelicopterVehicle(id?: string): boolean {
  return id === 'helicopter' || id === 'chopper-rudra' || id === 'chopper-vip';
}

function getPassengerSeatList(id?: string): ReadonlyArray<[number, number, number]> {
  if (id === 'rafale') return RAFALE_PASSENGER_SEATS;
  if (id === 'b2-bomber') return B2_PASSENGER_SEATS;
  if (isHelicopterVehicle(id)) return HELI_PASSENGER_SEATS;
  return BUS_PASSENGER_SEATS;
}

export function getMultiSeatOffset(vehicleId: string | undefined, seatIndex: number): [number, number, number] {
  const list = getPassengerSeatList(vehicleId);
  const s = list[Math.max(0, Math.min(list.length - 1, seatIndex - 1))] ?? list[0];
  // seats are authored for unscaled vehicles — grow them with the fleet
  return [s[0] * VEHICLE_SIZE_K, s[1] * VEHICLE_SIZE_K, s[2] * VEHICLE_SIZE_K];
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
  private reliableChannel: RealtimeChannel | null = null;
  private activeRemotePeerCount = 0;
  private udpSync = new UdpDataSync(
    this.localId,
    (to: string, signal: UdpSignalPayload) => {
      if (!this.channel) return;
      void this.channel.send({
        type: 'broadcast',
        event: 'udp_sig',
        payload: { from: this.localId, to, signal } satisfies UdpSignalEnvelope,
      });
    },
    (rawJson: string) => {
      try {
        const parsed: unknown = JSON.parse(rawJson);
        if (!isPlayerNetState(parsed) || parsed.id === this.localId) return;
        this.upsertRemote(parsed);
      } catch {
        // Ignore malformed UDP frame
      }
    },
  );
  private remotes = new Map<string, RemoteAvatar>();
  private readonly remoteHitboxes: THREE.Object3D[] = [];
  private readonly remoteHitIntersections: THREE.Intersection[] = [];
  private readonly remoteHitRaycaster = new THREE.Raycaster();
  private activePeerIds: string[] = [];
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
  /** Soundboard clip played by a peer at (x, z); `act` is play or stop. */
  public onSfxCallback?: (clipId: string, act: 'play' | 'stop', x: number, z: number) => void;
  /** Peer fired a weapon at this world position. */
  public onShotCallback?: (x: number, y: number, z: number) => void;
  /** A player was knocked out (1th slap lands). */
  public onKoCallback?: (
    attackerName: string,
    victimName: string,
    x: number,
    z: number,
    weaponName?: string,
    headshot?: boolean,
    creatorName?: string,
  ) => void;
  public onPvPHitCallback?: (hit: PvPHitMessage) => void;
  public onBotStateCallback?: (states: CombatBotState[]) => void;
  /** Bystander witness: someone else got slapped (play it at the victim). */
  public onSlapWitnessCallback?: (targetId: string, attackerName: string) => void;
  /** A peer finished a Yas Marina lap — feeds the room-wide leaderboard. */
  public onLapTimeCallback?: (peerId: string, name: string, ms: number, sectors: number[]) => void;
  /** A peer started a flying lap on the circuit. */
  public onRaceStartCallback?: (name: string) => void;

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
    const reliableChannel = this.supabase.channel(`room:${roomCode}:reliable`, {
      config: { broadcast: { self: false, ack: true } },
    });
    this.reliableChannel = reliableChannel;

    channel.on('broadcast', { event: 'state' }, ({ payload }) => {
      if (!isPlayerNetState(payload)) return;
      const state = payload;
      if (state.id === this.localId) return;
      this.upsertRemote(state);
    });

    channel.on('broadcast', { event: 'slap' }, ({ payload }) => {
      const data = payload as { targetId?: string; attackerName?: string; attackerId?: string; dirX?: number; dirZ?: number } | undefined;
      if (!data?.targetId) return;
      if (data.targetId === this.localId) {
        this.onSlapCallback?.(data.attackerName || 'Another Player', data.dirX ?? 0, data.dirZ ?? 1, data.attackerId);
      } else {
        // Third party: let them hear the slap at the victim's position.
        this.onSlapWitnessCallback?.(data.targetId, data.attackerName || 'Another Player');
      }
    });

    channel.on('broadcast', { event: 'sfx' }, ({ payload }) => {
      const d = payload as
        | { from?: string; clipId?: string; act?: string; x?: number; z?: number }
        | undefined;
      if (!d || d.from === this.localId || typeof d.clipId !== 'string') return;
      if (d.act !== 'play' && d.act !== 'stop') return;
      if (d.act === 'play' && !Number.isFinite(d.x)) return;
      this.onSfxCallback?.(d.clipId, d.act, d.x ?? 0, d.z ?? 0);
    });

    channel.on('broadcast', { event: 'shot' }, ({ payload }) => {
      const d = payload as { from?: string; x?: number; y?: number; z?: number } | undefined;
      if (!d || d.from === this.localId) return;
      if (!Number.isFinite(d.x) || !Number.isFinite(d.z)) return;
      this.onShotCallback?.(d.x!, d.y ?? 1.2, d.z!);
    });

    reliableChannel.on('broadcast', { event: 'ko' }, ({ payload }) => {
      const d = payload as
        | {
            from?: string;
            attackerName?: string;
            victimName?: string;
            x?: number;
            z?: number;
            weaponName?: string;
            headshot?: boolean;
            creatorName?: string;
          }
        | undefined;
      if (!d || d.from === this.localId) return;
      this.onKoCallback?.(
        d.attackerName || 'Player',
        d.victimName || 'Player',
        Number.isFinite(d.x) ? d.x! : 0,
        Number.isFinite(d.z) ? d.z! : 0,
        typeof d.weaponName === 'string' ? d.weaponName.slice(0, 24) : undefined,
        Boolean(d.headshot),
        typeof d.creatorName === 'string' ? d.creatorName.slice(0, 24) : undefined,
      );
    });

    reliableChannel.on('broadcast', { event: 'pvp_hit' }, ({ payload }) => {
      const hit = payload as PvPHitMessage | undefined;
      if (
        !hit ||
        typeof hit.from !== 'string' ||
        hit.from === this.localId ||
        typeof hit.targetId !== 'string' ||
        typeof hit.attackerName !== 'string' ||
        typeof hit.targetName !== 'string' ||
        typeof hit.weaponId !== 'string' ||
        (hit.creatorName !== undefined && typeof hit.creatorName !== 'string') ||
        !Number.isFinite(hit.damage) ||
        hit.damage <= 0 ||
        hit.damage > 250 ||
        typeof hit.isHeadshot !== 'boolean'
      ) {
        return;
      }
      this.onPvPHitCallback?.(hit);
    });

    channel.on('broadcast', { event: 'bot_state' }, ({ payload }) => {
      const data = payload as { from?: string; states?: CombatBotState[] } | undefined;
      if (
        !data ||
        data.from !== this.roomHostId ||
        data.from === this.localId ||
        !Array.isArray(data.states) ||
        data.states.length > 32
      ) {
        return;
      }
      this.onBotStateCallback?.(data.states);
    });

    channel.on('broadcast', { event: 'voice' }, ({ payload }) => {
      const env = payload as VoiceSignalEnvelope | undefined;
      if (env && env.from && env.signal) {
        this.onVoiceSignalCallback?.(env);
      }
    });

    channel.on('broadcast', { event: 'udp_sig' }, ({ payload }) => {
      const env = payload as UdpSignalEnvelope | undefined;
      if (env && env.from && env.to === this.localId && env.signal) {
        void this.udpSync.handleSignal(env);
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

    channel.on('broadcast', { event: 'lap_time' }, ({ payload }) => {
      const d = payload as { from?: string; name?: string; ms?: number; sectors?: number[] } | undefined;
      if (!d || typeof d.from !== 'string' || typeof d.name !== 'string') return;
      if (!Number.isFinite(d.ms) || (d.ms as number) <= 0) return;
      const sectors = Array.isArray(d.sectors)
        ? d.sectors.filter((s): s is number => typeof s === 'number' && Number.isFinite(s)).slice(0, 4)
        : [];
      this.onLapTimeCallback?.(d.from, d.name, d.ms as number, sectors);
    });

    channel.on('broadcast', { event: 'race_start' }, ({ payload }) => {
      const d = payload as { name?: string } | undefined;
      if (d && typeof d.name === 'string') this.onRaceStartCallback?.(d.name);
    });

    channel.on('presence', { event: 'leave' }, ({ leftPresences }) => {
      for (const p of leftPresences as Array<{ key?: string; presence_ref?: string }>) {
        if (p?.key && p.key !== this.localId) {
          this.removeRemote(p.key);
        }
      }
      const activeIds = Object.keys(channel.presenceState()).filter((id) => id !== this.localId);
      this.activeRemotePeerCount = activeIds.length;
      this.udpSync.syncPeers(activeIds);
      this.onPresenceSyncCallback?.(activeIds);
    });

    channel.on('presence', { event: 'sync' }, () => {
      const presence = channel.presenceState();
      const activeIds = Object.keys(presence);
      this.activePeerIds = activeIds;
      for (const existingId of Array.from(this.remotes.keys())) {
        if (!activeIds.includes(existingId)) {
          this.removeRemote(existingId);
        }
      }
      const remoteIds = activeIds.filter((id) => id !== this.localId);
      this.activeRemotePeerCount = remoteIds.length;
      this.udpSync.syncPeers(remoteIds);
      this.onPresenceSyncCallback?.(remoteIds);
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
      return joinResult;
    }
    const reliableReady = await new Promise<boolean>((resolve) => {
      reliableChannel.subscribe((status) => {
        if (status === 'SUBSCRIBED') resolve(true);
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') resolve(false);
      });
    });
    if (!reliableReady) {
      await this.disconnect();
      return { ok: false, error: 'Could not connect to reliable combat channel.' };
    }
    return { ok: true };
  }

  private lastSentMode: string | null = null;
  private lastSentVehicleIdx: number | undefined = undefined;
  private lastSentMoving = false;
  private localSeq = 0;
  private sendFailCount = 0;

  public broadcastState(state: Omit<PlayerNetState, 'id' | 'timestamp' | 'seq'>): void {
    if (!this.channel) return;
    const now = performance.now();
    const stateChanged =
      state.mode !== this.lastSentMode || state.vehicleSpawnIndex !== this.lastSentVehicleIdx;
    const isMoving = Math.abs(state.speed) > 0.15 || Math.abs(state.vy ?? 0) > 0.25;
    // A start-of-motion edge sends immediately: without it a bus pulling away
    // can wait out the whole 110ms idle interval before its first moving
    // packet, which passengers feel as a late start.
    const motionChanged = isMoving !== this.lastSentMoving;
    const udpAllReady =
      this.activeRemotePeerCount > 0 && this.udpSync.openCount >= this.activeRemotePeerCount;
    // Keep the authoritative pose stream at the render tick when the direct
    // unordered channel is available. This gives passengers and nearby
    // vehicles a true 60 Hz stream instead of the old 30/25 Hz cadence. The
    // WebSocket fallback stays capped at 30 Hz so a temporarily unavailable
    // peer cannot flood Supabase while WebRTC negotiation is in progress.
    const minInterval = stateChanged || motionChanged ? 0 : udpAllReady ? 16 : isMoving ? 33 : 90;
    if (now - this.lastBroadcastAt < minInterval) return;
    this.lastBroadcastAt = now;
    this.lastSentMode = state.mode;
    this.lastSentVehicleIdx = state.vehicleSpawnIndex;
    this.lastSentMoving = isMoving;

    // Quantise floats before they hit the wire: 2dp ≈ cm precision, 3dp for
    // angles/quaternions. Cuts payload ~30% with no visible difference.
    const q2 = (v: number | undefined): number | undefined =>
      typeof v === 'number' ? Math.round(v * 100) / 100 : v;
    const q3 = (v: number | undefined): number | undefined =>
      typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;

    const netPayload: PlayerNetState = {
      ...state,
      px: q2(state.px)!,
      py: q2(state.py)!,
      pz: q2(state.pz)!,
      yaw: q3(state.yaw)!,
      speed: q2(state.speed)!,
      vx: q2(state.vx),
      vy: q2(state.vy),
      vz: q2(state.vz),
      yawRate: q3(state.yawRate),
      rx: q2(state.rx)!,
      ry: q2(state.ry),
      rz: q2(state.rz)!,
      ryaw: q3(state.ryaw)!,
      rqx: q3(state.rqx),
      rqy: q3(state.rqy),
      rqz: q3(state.rqz),
      rqw: q3(state.rqw),
      rsteer: q3(state.rsteer)!,
      id: this.localId,
      timestamp: Date.now(),
      seq: ++this.localSeq,
    };

    // Primary: unreliable/unordered WebRTC UDP DataChannel (no TCP head-of-line blocking)
    const sentAllUdp = this.udpSync.sendState(JSON.stringify(netPayload), this.activeRemotePeerCount);
    if (sentAllUdp) {
      this.sendFailCount = 0;
      return;
    }

    // Fallback: Supabase Realtime WebSocket for peers whose UDP channel is not open yet
    void this.channel
      .send({
        type: 'broadcast',
        event: 'state',
        payload: netPayload,
      })
      .then(() => {
        this.sendFailCount = 0;
      })
      .catch(() => {
        // Supabase realtime can drop under load; surface it instead of failing silently.
        this.sendFailCount++;
        if (this.sendFailCount === 5 || this.sendFailCount % 50 === 0) {
          console.warn(`[net] state broadcast failing (${this.sendFailCount} dropped)`);
        }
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

  /** Sync a soundboard clip: everyone in the room hears it at (x, z). */
  public sendSfx(clipId: string, act: 'play' | 'stop', x: number, z: number): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'sfx',
      payload: {
        from: this.localId,
        clipId,
        act,
        x: Math.round(x * 100) / 100,
        z: Math.round(z * 100) / 100,
      },
    });
  }

  /** Sync a gunshot so remote players hear it at the impact/shot point. */
  public sendShot(x: number, y: number, z: number): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'shot',
      payload: {
        from: this.localId,
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        z: Math.round(z * 100) / 100,
      },
    });
  }

  /** Sync a knockout so the attacker and bystanders get the takedown beat. */
  public sendKo(
    attackerName: string,
    victimName: string,
    x: number,
    z: number,
    weaponName?: string,
    headshot = false,
    creatorName?: string,
  ): void {
    if (!this.reliableChannel) return;
    void this.reliableChannel.send({
      type: 'broadcast',
      event: 'ko',
      payload: {
        from: this.localId,
        attackerName: attackerName.slice(0, 20),
        victimName: victimName.slice(0, 20),
        x: Math.round(x * 100) / 100,
        z: Math.round(z * 100) / 100,
        weaponName: weaponName?.slice(0, 24),
        headshot,
        creatorName: creatorName?.slice(0, 24),
      },
    });
  }

  public sendPvPHit(
    targetId: string,
    targetName: string,
    damage: number,
    isHeadshot: boolean,
    weaponId: string,
    attackerName: string,
    creatorName?: string,
  ): void {
    if (!this.reliableChannel || !targetId || !Number.isFinite(damage) || damage <= 0) return;
    void this.reliableChannel.send({
      type: 'broadcast',
      event: 'pvp_hit',
      payload: {
        from: this.localId,
        attackerName: attackerName.slice(0, 20),
        targetId,
        targetName: targetName.slice(0, 20),
        damage: Math.min(250, damage),
        isHeadshot,
        weaponId: weaponId.slice(0, 24),
        creatorName: creatorName?.slice(0, 24),
      } satisfies PvPHitMessage,
    });
  }

  public sendBotStates(states: CombatBotState[]): void {
    if (!this.channel || states.length > 32) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'bot_state',
      payload: { from: this.localId, states },
    });
  }

  public get isRoomHost(): boolean {
    return !this.channel || this.localId === this.roomHostId;
  }

  private get roomHostId(): string {
    const peers = this.activePeerIds.length ? this.activePeerIds : [this.localId, ...this.remotes.keys()];
    return [...peers].sort()[0] ?? this.localId;
  }

  /** World position of a remote player (foot or vehicle), if present. */
  public getRemotePosition(id: string): { x: number; y: number; z: number } | null {
    const remote = this.remotes.get(id);
    if (!remote) return null;
    const src = remote.target.mode === 'driving' ? remote.vehicleGroup.position : remote.character.group.position;
    return { x: src.x, y: src.y, z: src.z };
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

  /** Finished Yas Marina lap → room-wide leaderboard. */
  public sendLapTime(lapMs: number, sectors: number[], name: string): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'lap_time',
      payload: { from: this.localId, name, ms: lapMs, sectors },
    });
  }

  /** Started a flying lap — peers get a toast. */
  public sendRaceStart(name: string): void {
    if (!this.channel) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'race_start',
      payload: { name },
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

  /**
   * Buffers reused across calls (refilled in place) — read synchronously,
   * never retain. Saves an array + one object per remote per frame; this runs
   * in the hot loop twice (landmarks + minimap).
   */
  private readonly mapPosBuffer: Array<{ name: string; x: number; z: number; driving: boolean }> = [];
  private readonly mapPosPool: Array<{ name: string; x: number; z: number; driving: boolean }> = [];

  public getRemoteMapPositions(): Array<{ name: string; x: number; z: number; driving: boolean }> {
    const out = this.mapPosBuffer;
    out.length = 0;
    let i = 0;
    for (const remote of this.remotes.values()) {
      const driving = remote.target.mode === 'driving';
      const pos = driving ? remote.vehicleGroup.position : remote.character.group.position;
      let entry = this.mapPosPool[i];
      if (!entry) {
        entry = { name: '', x: 0, z: 0, driving: false };
        this.mapPosPool[i] = entry;
      }
      entry.name = remote.target.name;
      entry.x = pos.x;
      entry.z = pos.z;
      entry.driving = driving;
      out.push(entry);
      i++;
    }
    return out;
  }

  /**
   * Vehicle slots peers currently hold a claim on → authoritative pose.
   *
   * A claim exists while they drive AND through the enter/exit animation
   * (their `activeIndex` stays set until the door swing completes, and
   * `rx/ry/rz` keep tracking the real vehicle the whole time — the render
   * group would be following the on-foot player instead, so state fields are
   * the freshest parked pose available). GameApp hides its local copy while
   * `driving`, rides along during the animation, and restores the copy at the
   * final pose when the claim clears — without this a landed helicopter
   * vanished and its heliport spawn reappeared instead.
   */
  public getVehicleClaims(
    out: Map<number, { x: number; y: number; z: number; yaw: number; driving: boolean }>,
  ): void {
    out.clear();
    for (const remote of this.remotes.values()) {
      const t = remote.target;
      const idx = t.vehicleSpawnIndex;
      if (typeof idx !== 'number' || idx < 0) continue;
      out.set(idx, {
        x: t.rx,
        y: typeof t.ry === 'number' ? t.ry : remote.vehicleGroup.position.y,
        z: t.rz,
        yaw: t.ryaw,
        driving: t.mode === 'driving',
      });
    }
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
    if (this.remoteHitboxes.length === 0) return null;
    for (const remote of this.remotes.values()) remote.character.group.updateMatrixWorld(true);
    this.remoteHitRaycaster.set(origin, dir);
    this.remoteHitRaycaster.near = 0;
    this.remoteHitRaycaster.far = maxDist;
    this.remoteHitIntersections.length = 0;
    this.remoteHitRaycaster.intersectObjects(this.remoteHitboxes, false, this.remoteHitIntersections);
    for (const hit of this.remoteHitIntersections) {
      const id = hit.object.userData.peerId as string | undefined;
      const remote = id ? this.remotes.get(id) : undefined;
      if (!id || !remote || remote.target.mode !== 'foot') continue;
      return {
        id,
        name: remote.target.name,
        hitPos: hit.point.clone(),
        headshot: Boolean(hit.object.userData.headshot),
      };
    }
    return null;
  }

  public findNearestRemoteMultiSeat(pos: THREE.Vector3): MultiSeatTarget | null {
    let best: MultiSeatTarget | null = null;
    for (const [id, remote] of this.remotes.entries()) {
      const vid = remote.target.vehicleId;
      if (remote.target.mode !== 'driving' || !isMultiSeatVehicle(vid)) continue;
      const dist = pos.distanceTo(remote.vehicleGroup.position);
      const maxRange = isHelicopterVehicle(vid) || vid === 'rafale' || vid === 'b2-bomber' ? 7.8 : 6.8;
      if (dist < maxRange && (!best || dist < best.dist)) {
        const seats = getPassengerSeatList(vid);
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
      const torsoHitbox = new THREE.Mesh(_remoteTorsoGeometry, _remoteHitboxMaterial);
      torsoHitbox.position.y = 1.0;
      torsoHitbox.userData.peerId = state.id;
      torsoHitbox.userData.headshot = false;
      character.group.add(torsoHitbox);
      const headHitbox = new THREE.Mesh(_remoteHeadGeometry, _remoteHitboxMaterial);
      headHitbox.position.y = 1.6;
      headHitbox.userData.peerId = state.id;
      headHitbox.userData.headshot = true;
      character.group.add(headHitbox);
      this.remoteHitboxes.push(torsoHitbox, headHitbox);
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

      const isDriving = state.mode === 'driving';
      character.group.position.set(state.px, state.py, state.pz);
      this.scene.add(vehicleGroup);
      this.scene.add(character.group);
      this.scene.add(label);

      const predQuat = new THREE.Quaternion();
      if (
        isDriving &&
        Number.isFinite(state.rqx) &&
        Number.isFinite(state.rqy) &&
        Number.isFinite(state.rqz) &&
        Number.isFinite(state.rqw)
      ) {
        predQuat.set(state.rqx!, state.rqy!, state.rqz!, state.rqw!).normalize();
      } else {
        predQuat.setFromAxisAngle(_upAxis, isDriving ? state.ryaw : state.yaw);
      }

      remote = {
        character,
        torsoHitbox,
        headHitbox,
        vehicleGroup,
        vehicleVisual: null,
        vehicleId: null,
        wheelSpin: 0,
        predX: isDriving ? state.rx : state.px,
        predY: isDriving ? (state.ry ?? 0) : state.py,
        predZ: isDriving ? state.rz : state.pz,
        predYaw: isDriving ? state.ryaw : state.yaw,
        predQuat,
        timeOffsetMs: 0,
        timeOffsetInit: false,
        vehicleDef: null,
        wheelRestY: 0.34,
        snaps: [],
        label,
        target: state,
      };
      this.remotes.set(state.id, remote);
      this.pushSnapshot(remote, state);
      this.onPeerJoinedCallback?.(state.id);
    } else {
      // Sequence-guarded ordering: drops duplicates & reorders regardless of
      // wall-clock skew between peers (timestamp is only a fallback now).
      const last = remote.snaps[remote.snaps.length - 1];
      if (last) {
        if (typeof state.seq === 'number' && typeof last.seq === 'number') {
          if (state.seq <= last.seq) return;
        } else if (state.timestamp < last.state.timestamp) {
          return;
        }
      } else if (state.timestamp < remote.target.timestamp) {
        return;
      }
      remote.target = state;
      this.pushSnapshot(remote, state);
    }
  }

  /** Append a snapshot, evicting stale/overflow entries — O(1) amortised. */
  private pushSnapshot(remote: RemoteAvatar, state: PlayerNetState): void {
    const t = performance.now();
    const snaps = remote.snaps;
    // Sender-clock time is the interpolation axis; fall back to arrival time
    // only if a peer ever ships a malformed timestamp.
    const st = Number.isFinite(state.timestamp) ? state.timestamp : t;
    snaps.push({ t, st, seq: state.seq ?? 0, state });
    while (snaps.length > SNAP_KEEP) snaps.shift();
    const newest = snaps[snaps.length - 1].t;
    while (snaps.length > 1 && newest - snaps[0].t > 800) snaps.shift();
  }

  private removeRemote(id: string): void {
    this.udpSync.closePeer(id);
    const remote = this.remotes.get(id);
    if (!remote) return;
    if (remote.vehicleBody && this.physics) {
      this.physics.world.removeRigidBody(remote.vehicleBody);
      remote.vehicleBody = undefined;
    }
    this.scene.remove(remote.character.group);
    const torsoHitboxIndex = this.remoteHitboxes.indexOf(remote.torsoHitbox);
    if (torsoHitboxIndex >= 0) this.remoteHitboxes.splice(torsoHitboxIndex, 1);
    const headHitboxIndex = this.remoteHitboxes.indexOf(remote.headHitbox);
    if (headHitboxIndex >= 0) this.remoteHitboxes.splice(headHitboxIndex, 1);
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
    // Cached here so the per-frame update never re-scans the catalogue or
    // re-maps the wheel list (both allocated a fresh array every frame).
    remote.vehicleDef = def;
    remote.wheelRestY = Math.max(
      ...def.spec.wheels.map((w) => w.suspensionRest + w.radius - w.mount[1]),
    );
    remote.mainRotor = visual.root.getObjectByName('heli-main-rotor') ?? undefined;
    remote.tailRotor = visual.root.getObjectByName('heli-tail-rotor') ?? undefined;

    // Fake headlight beams instead of real SpotLights: 10 remotes × 2 spots
    // used to put ~20 extra dynamic lights into every shader. Two additive
    // cones cost ~nothing and scale to any player count.
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xf4f8ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    const beams = new THREE.Group();
    const beamLen = 16;
    const half = def.spec.half;
    const lampY = def.id === 'bus' ? 1.05 : half[1] * 0.68;
    const lampZ = half[2] * 0.96;
    const lampX = half[0] * 0.5;
    for (const side of [-1, 1]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.35, beamLen, 10, 1, true), beamMat);
      // Apex (+Y) maps to -Z so the tip sits on the lamp and the cone opens forward.
      cone.rotation.x = -Math.PI / 2;
      cone.position.set(side * lampX, lampY - 0.2, lampZ + beamLen / 2);
      beams.add(cone);
    }
    beams.visible = false;
    remote.vehicleGroup.add(beams);
    remote.headBeam = beams;
    remote.headBeamMat = beamMat;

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

  /**
   * Interpolate a remote's rendered pose from its snapshot buffer.
   *
   * Playback runs on the SENDER's clock: a per-peer EMA of (senderTime −
   * arrivalTime) maps local wall time onto the timeline the packets were
   * produced on, and the cursor advances at real-time rate between packets.
   * That is what kills the stutter the old arrival-time cursor had — when a
   * WebSocket delivers a burst of packets at once, arrival timestamps cluster
   * and the pose used to jump through them in a few milliseconds; sender
   * timestamps stay evenly spaced no matter how the network delivers them.
   *
   * If the cursor runs past the newest packet (sender stalled / tab
   * throttled) the pose dead-reckons along its arc — velocity rotated by yaw
   * rate, so a turning bus does not overshoot on a tangent — for up to
   * MAX_EXTRAP_MS. Complexity: O(k) scan of a ≤16-entry ring per remote.
   */
  private sampleRemotePose(remote: RemoteAvatar, now: number, dt: number): void {
    const snaps = remote.snaps;
    if (snaps.length === 0) return;
    const newest = snaps[snaps.length - 1];

    // Latency + clock-skew sync, updated from the newest packet only so a
    // burst of late arrivals cannot bias it; exponential smoothing means a
    // latency spike eases playback instead of snapping it.
    const offsetSample = newest.st - newest.t;
    if (!remote.timeOffsetInit) {
      remote.timeOffsetMs = offsetSample;
      remote.timeOffsetInit = true;
    } else {
      remote.timeOffsetMs += (offsetSample - remote.timeOffsetMs) * (1 - Math.exp(-8 * dt));
    }

    // Playback cursor in sender time: wall time mapped onto their clock,
    // held PLAYOUT_MARGIN_MS behind what they have produced.
    const target = now + remote.timeOffsetMs - PLAYOUT_MARGIN_MS;

    let a = snaps[0];
    let b = newest;
    if (target >= newest.st) {
      a = b = newest;
    } else if (target <= snaps[0].st) {
      a = b = snaps[0];
    } else {
      for (let i = snaps.length - 1; i >= 1; i--) {
        if (snaps[i - 1].st <= target) {
          a = snaps[i - 1];
          b = snaps[i];
          break;
        }
      }
    }

    const sa = a.state;
    const sb = b.state;
    const drivingA = sa.mode === 'driving';
    const drivingB = sb.mode === 'driving';
    const ax = drivingA ? sa.rx : sa.px;
    const ay = drivingA ? (sa.ry ?? 0) : sa.py;
    const az = drivingA ? sa.rz : sa.pz;
    const ayaw = drivingA ? sa.ryaw : sa.yaw;
    const bx = drivingB ? sb.rx : sb.px;
    const by = drivingB ? (sb.ry ?? 0) : sb.py;
    const bz = drivingB ? sb.rz : sb.pz;
    const byaw = drivingB ? sb.ryaw : sb.yaw;

    if (a === b && target > newest.st) {
      // Sender stalled: glide along the newest packet's arc, clamped.
      const over = Math.min(target - newest.st, MAX_EXTRAP_MS) / 1000;
      const yawRate =
        typeof sa.yawRate === 'number' && Number.isFinite(sa.yawRate) ? sa.yawRate : 0;
      let dx = 0;
      let dz = 0;
      const vx = sa.vx;
      const vz = sa.vz;
      if (typeof vx === 'number' && Number.isFinite(vx) && typeof vz === 'number' && Number.isFinite(vz)) {
        const speed = Math.hypot(vx, vz);
        if (speed > 0.05) {
          // Arc midpoint heading: integrating a rotating velocity this way
          // keeps a turning vehicle on its curve instead of flying tangent.
          const mid = Math.atan2(vx, vz) + yawRate * over * 0.5;
          dx = Math.sin(mid) * speed * over;
          dz = Math.cos(mid) * speed * over;
        }
      } else if (Math.abs(sa.speed) > 0.15) {
        const mid = ayaw + yawRate * over * 0.5;
        dx = Math.sin(mid) * sa.speed * over;
        dz = Math.cos(mid) * sa.speed * over;
      }
      remote.predX = ax + dx;
      remote.predY =
        ay + (typeof sa.vy === 'number' && Number.isFinite(sa.vy) ? sa.vy : 0) * over;
      remote.predZ = az + dz;
      remote.predYaw = ayaw + yawRate * over;
      if (
        drivingA &&
        Number.isFinite(sa.rqx) &&
        Number.isFinite(sa.rqy) &&
        Number.isFinite(sa.rqz) &&
        Number.isFinite(sa.rqw)
      ) {
        remote.predQuat.set(sa.rqx!, sa.rqy!, sa.rqz!, sa.rqw!).normalize();
        _spinQ.setFromAxisAngle(_upAxis, yawRate * over);
        remote.predQuat.multiply(_spinQ);
      } else {
        remote.predQuat.setFromAxisAngle(_upAxis, remote.predYaw);
      }
      return;
    }

    const span = b.st - a.st;
    const alpha = span > 0 ? Math.min(1, Math.max(0, (target - a.st) / span)) : 1;
    remote.predX = ax + (bx - ax) * alpha;
    remote.predY = ay + (by - ay) * alpha;
    remote.predZ = az + (bz - az) * alpha;
    remote.predYaw = lerpAngle(ayaw, byaw, alpha);

    // Orientation interpolates from the SAME bracket as position. The old
    // code slerped toward the latest raw packet here, so a helicopter's
    // bank/pitch stepped at the packet rate while its position glided —
    // that mismatch is the jitter passengers felt.
    const quatA =
      drivingA &&
      Number.isFinite(sa.rqx) &&
      Number.isFinite(sa.rqy) &&
      Number.isFinite(sa.rqz) &&
      Number.isFinite(sa.rqw);
    const quatB =
      drivingB &&
      Number.isFinite(sb.rqx) &&
      Number.isFinite(sb.rqy) &&
      Number.isFinite(sb.rqz) &&
      Number.isFinite(sb.rqw);
    if (quatA && quatB) {
      _qa.set(sa.rqx!, sa.rqy!, sa.rqz!, sa.rqw!).normalize();
      _qb.set(sb.rqx!, sb.rqy!, sb.rqz!, sb.rqw!).normalize();
      remote.predQuat.copy(_qa).slerp(_qb, alpha);
    } else {
      remote.predQuat.setFromAxisAngle(_upAxis, remote.predYaw);
    }
  }

  public updateRemotes(
    dt: number,
    localVehicle?: { group: THREE.Object3D; vehicleId: string } | null,
  ): void {
    const now = performance.now();
    // Fast follow: the interpolation cursor is already smooth, so this pass
    // only has to absorb micro-corrections and teleports — a tight time
    // constant keeps the passenger from riding a permanent ~40ms lag behind
    // the vehicle they are sitting in.
    const posAlpha = 1 - Math.exp(-40 * dt);
    const rotAlpha = 1 - Math.exp(-32 * dt);
    for (const remote of this.remotes.values()) {
      const t = remote.target;
      this.sampleRemotePose(remote, now, dt);

      if (t.mode === 'driving') {
        const vid = t.vehicleId ?? 'auto';
        const vColor =
          t.vehicleColor ??
          (typeof t.vehicleSpawnIndex === 'number' ? VEHICLE_SPAWNS[t.vehicleSpawnIndex]?.color : undefined);
        this.ensureRemoteVehicle(remote, vid, vColor);
        remote.vehicleGroup.visible = true;

        const def = remote.vehicleDef ?? (remote.vehicleDef = findVehicle(vid));
        const fallbackY = remote.wheelRestY;
        const targetY = Number.isFinite(t.vy) ? remote.predY : (t.ry ?? fallbackY);
        const distJump = Math.hypot(
          remote.predX - remote.vehicleGroup.position.x,
          remote.predZ - remote.vehicleGroup.position.z,
        );
        if (distJump > SNAP_DIST) {
          remote.vehicleGroup.position.set(remote.predX, targetY, remote.predZ);
        } else {
          remote.vehicleGroup.position.x = THREE.MathUtils.lerp(remote.vehicleGroup.position.x, remote.predX, posAlpha);
          remote.vehicleGroup.position.y = THREE.MathUtils.lerp(remote.vehicleGroup.position.y, targetY, posAlpha);
          remote.vehicleGroup.position.z = THREE.MathUtils.lerp(remote.vehicleGroup.position.z, remote.predZ, posAlpha);
        }
        // predQuat was interpolated from the same snapshot bracket as the
        // position above — one coherent pose, no position/rotation skew.
        remote.vehicleGroup.quaternion.slerp(remote.predQuat, rotAlpha);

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
            const isF1 = vid.startsWith('f1-');
            remote.character.group.position.set(0, isF1 ? -0.28 : -0.14, isF1 ? -0.05 : 0);
            remote.character.group.rotation.set(0, 0, 0);
            const tightSeat =
              isF1 ||
              vid === 'supercar' ||
              vid === 'rafale' ||
              vid === 'b2-bomber';
            remote.character.group.scale.setScalar(isF1 ? 0.48 : tightSeat ? 0.58 : 0.62);
          }
          remote.character.playAnimation('Idle', dt);

          if (isHelicopterVehicle(vid)) {
            // Cached at build time — getObjectByName walked the whole heli
            // subtree every frame for every remote chopper before.
            if (remote.mainRotor) remote.mainRotor.rotation.y += dt * 32;
            if (remote.tailRotor) remote.tailRotor.rotation.x += dt * 42;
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
        // via the fake additive beams — no real lights, no shader recompiles.
        const hlMode = t.headlightMode ?? 0;
        if (remote.headBeam && remote.headBeamMat) {
          const targetOpacity = hlMode === 0 ? 0 : hlMode === 2 ? 0.24 : 0.13;
          remote.headBeamMat.opacity += (targetOpacity - remote.headBeamMat.opacity) * Math.min(1, dt * 10);
          remote.headBeam.visible = remote.headBeamMat.opacity > 0.012;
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
        const isRidingLocal =
          t.ridingVehiclePeerId === this.localId && Boolean(localVehicle);
        const hostPeer = t.ridingVehiclePeerId ? this.remotes.get(t.ridingVehiclePeerId) : undefined;
        if (isRidingLocal && localVehicle) {
          // Attach passenger directly to our local aircraft/vehicle group so
          // the pilot sees them in 0-lag lockstep with zero network interpolation delay.
          remote.character.isSeated = true;
          if (remote.character.group.parent !== localVehicle.group) {
            localVehicle.group.add(remote.character.group);
          }
          const [sx, sy, sz] = getMultiSeatOffset(localVehicle.vehicleId, t.ridingSeatIndex ?? 1);
          const tightSeat =
            localVehicle.vehicleId === 'rafale' || localVehicle.vehicleId === 'b2-bomber';
          remote.character.group.position.set(sx, sy - 0.44, sz);
          remote.character.group.quaternion.identity();
          remote.character.group.scale.setScalar(tightSeat ? 0.58 : 0.62);
          remote.character.playAnimation('Idle', dt);
          remote.character.group.getWorldPosition(_seatWorld);
          remote.label.position.set(_seatWorld.x, _seatWorld.y + 1.75, _seatWorld.z);
          continue;
        }
        if (hostPeer && hostPeer.target.mode === 'driving' && isMultiSeatVehicle(hostPeer.target.vehicleId)) {
          remote.character.isSeated = true;
          if (remote.character.group.parent !== this.scene) {
            this.scene.add(remote.character.group);
          }
          const hostVid = hostPeer.target.vehicleId;
          const [sx, sy, sz] = getMultiSeatOffset(hostVid, t.ridingSeatIndex ?? 1);
          const tightSeat = hostVid === 'rafale' || hostVid === 'b2-bomber';
          const seatWorld = _seatWorld.set(sx, sy - 0.44, sz).applyQuaternion(hostPeer.vehicleGroup.quaternion);
          remote.character.group.position.copy(hostPeer.vehicleGroup.position).add(seatWorld);
          remote.character.group.quaternion.copy(hostPeer.vehicleGroup.quaternion);
          remote.character.group.scale.setScalar(tightSeat ? 0.58 : 0.62);
          remote.character.playAnimation('Idle', dt);
          remote.label.position.set(
            remote.character.group.position.x,
            remote.character.group.position.y + 1.75,
            remote.character.group.position.z,
          );
          continue;
        }
        remote.character.isSeated = false;
        remote.character.isCrouching = Boolean(t.crouching);
        remote.character.setBattleMode(Boolean(t.battle));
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
    this.udpSync.dispose();
    this.activeRemotePeerCount = 0;
    this.activePeerIds = [];
    for (const id of Array.from(this.remotes.keys())) {
      this.removeRemote(id);
    }
    if (this.channel) {
      await this.channel.unsubscribe();
      this.channel = null;
    }
    if (this.reliableChannel) {
      await this.reliableChannel.unsubscribe();
      this.reliableChannel = null;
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
