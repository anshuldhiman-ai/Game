import * as THREE from 'three';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { SoundManager, SOUNDBOARD_CLIPS } from '../audio/SoundManager';
import { YouTubePlayer } from '../audio/YouTubePlayer';
import { MaleCharacter } from '../entities/MaleCharacter';
import { PedestrianCrowd, type VehicleProbe } from '../entities/PedestrianCrowd';
import { Vehicle, type VehicleDefinition } from '../entities/Vehicle';
import { buildVehicleVisual, configureVehicleLoaders, awaitAllVehicleModels } from '../entities/vehicle/VehicleBuilders';
import { findVehicle, VEHICLE_CATALOGUE, VEHICLE_SPAWNS } from '../entities/vehicle/VehicleCatalogue';
import { InputManager } from '../input/InputManager';
import { MAX_PLAYERS_PER_ROOM, MultiplayerClient } from '../net/MultiplayerClient';
import { VoiceChat } from '../net/VoiceChat';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import type { PlayerMode } from '../types';
import { CityLandmarks } from '../world/CityLandmarks';
import { CloudLayer } from '../world/CloudLayer';
import { IndiaWorld, type DestructibleStructure } from '../world/IndiaWorld';
import { MonsoonWeather } from '../world/MonsoonWeather';
import { SkyAtmosphere } from '../world/SkyAtmosphere';
import { WetSurfaces } from '../world/WetSurfaces';
import { DriftMarks } from './DriftMarks';
import { TireWaterSplash } from './TireWaterSplash';
import { BattleRoyaleManager } from './BattleRoyale';
import { GameState } from '../state/GameState';
import type { LobbySelection } from '../ui/LobbyUI';
import { CombatSystem, PlayerCombatState } from './CombatSystem';
import { BehaviorScore } from './BehaviorScore';
import { CustomWeaponSystem } from './CustomWeaponSystem';
import { GtaSystems, type TeleportSpot } from './GtaSystems';
import { Garage } from './Garage';
import { Missions } from './Missions';
import { YasRace } from './YasRace';
import { PostFX, type PostQuality } from './PostFX';
import { createGameBackend } from '../net/GameBackend';
import { AuctionClient } from '../net/AuctionClient';

const FIXED_DT = 1 / 60;

/** Audio profile the engine synth uses, chosen by vehicle class. */
type EngineProfile = 'rickshaw' | 'car' | 'bus' | 'f1' | null;

function engineProfileFor(v: Vehicle | null): EngineProfile {
  if (!v) return null;
  if (v.definition.id.startsWith('f1-')) return 'f1';
  if (v.definition.id === 'auto' || v.definition.id === 'minitruck') return 'rickshaw';
  if (v.definition.id === 'bus' || v.definition.id === 'bus-v2' || v.definition.id === 'scania' || v.definition.id === 'bulldozer') return 'bus';
  return 'car';
}

/** Shape the AI traffic loop needs — currently visual-only cars (no physics). */
interface AiMesh {
  group: THREE.Group;
  yaw: number;
  speed: number;
  applyVisualWheels(dt: number): void;
}

export class GameApp {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sunLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private sky!: Sky;
  /** Kept alive so the environment probe can be re-baked when the sun moves. */
  private pmrem!: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envSky!: Sky;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private clouds!: CloudLayer;
  private skyAtmosphere!: SkyAtmosphere;
  private sunDirection = new THREE.Vector3();
  private headlightMode: 0 | 1 | 2 = 0; // 0: OFF, 1: LOW BEAM, 2: HIGH BEAM
  private headlightL!: THREE.SpotLight;
  private headlightR!: THREE.SpotLight;
  private headBounceLight!: THREE.PointLight;
  private readonly hlFwd = new THREE.Vector3();
  private readonly hlRight = new THREE.Vector3();
  private readonly _scratchVecA = new THREE.Vector3();
  private readonly _scratchVecB = new THREE.Vector3();
  private readonly _scratchVecC = new THREE.Vector3();
  private readonly _worldPlayerPos = new THREE.Vector3();
  private readonly _camTarget = new THREE.Vector3();
  private readonly _camFwd = new THREE.Vector3();
  private readonly _camDesired = new THREE.Vector3();
  private readonly _camLookAt = new THREE.Vector3();
  private readonly _camDir = new THREE.Vector3();
  private readonly _camOffset = new THREE.Vector3();
  private timeOfDayIndex = 0; // 0: Morning East, 1: Noon South, 2: Sunset West, 3: Night North
  private sound = new SoundManager();
  private aiTraffic: Array<{
    mesh: AiMesh;
    progress: number;
    speed: number;
    baseSpeed: number;
    route: 'inner' | 'outer' | 'rajpath';
    knockTimer: number;
    vx: number;
    vy: number;
    vz: number;
    vYaw: number;
  }> = [];
  private aiTrafficAccum = 0;
  private crowdAccum = 0;
  private physics!: PhysicsWorld;
  private world!: IndiaWorld;
  private landmarks!: CityLandmarks;
  private monsoon!: MonsoonWeather;
  private crowd!: PedestrianCrowd;
  private gta!: GtaSystems;
  private player!: MaleCharacter;
  private postfx: PostFX;
  /** Rain response for the world's opaque surfaces. */
  private wet = new WetSurfaces();
  private driftMarks!: DriftMarks;
  private tireSplashes!: TireWaterSplash;

  /** Every drivable vehicle in the world. */
  private vehicles: Vehicle[] = [];
  /** Index into `vehicles` of the car being driven, or -1 on foot. */
  private activeIndex = -1;
  private speedCheatEnabled = false;
  private speedCheatTuning = { accelerationMps2: 700 / 3.6, maxSpeedMps: 2000 / 3.6 };
  private wastedTimer = 0;
  private slapHitsReceived = 0;
  private lastSlapHitAt = 0;
  private spectatingAttackerId: string | null = null;
  private cameraViewIndex = 0; // 0: Chase, 1: Close, 2: Hood/Cockpit, 3: Top-Down
  private input: InputManager;
  private mp: MultiplayerClient;
  private voice!: VoiceChat;

  private mode: PlayerMode = 'foot';
  private battleMode = false;
  private playerName: string;
  private animFrameId = 0;
  private lastTime = performance.now();
  private physicsAccumulator = 0;
  private disposed = false;

  // FPS tracking
  private fpsFrames = 0;
  private fpsLastUpdate = performance.now();
  private crosshairGap = 7;
  private prevCamYaw = 0;
  private prevCamPitch = 0.24;
  private visionOffsetX = 0;
  private visionOffsetY = 0;
  private smoothedCamDist = 6.5;

  // Entry / exit transition
  private transitionStartPos = new THREE.Vector3();
  private transitionDoorPos = new THREE.Vector3();
  private transitionSeatPos = new THREE.Vector3();
  private transitionStartYaw = 0;
  private transitionEndYaw = 0;
  private transitionVehicle: Vehicle | null = null;
  private transitionDoorSide = 1;
  private doorClosed = false;
  private crouchToggled = false;
  private ridingBusRemoteId: string | null = null;
  /** Vehicle slots peers hold a claim on (driving or mid enter/exit) → pose. */
  private readonly peerVehicleClaims = new Map<
    number,
    { x: number; y: number; z: number; yaw: number; driving: boolean }
  >();
  /** Last known pose of each peer-claimed slot, applied when the claim clears. */
  private readonly pendingParkPose = new Map<number, { x: number; y: number; z: number; yaw: number }>();
  /** Pooled collision probes rebuilt each frame (see resolvePedestrianHits). */
  private readonly probeList: VehicleProbe[] = [];
  private readonly probePool: VehicleProbe[] = [];
  private readonly trainProbePos = new THREE.Vector3();
  private ridingSeatIndex = 1;
  private missileCooldown = 0;
  private missiles: Array<{
    mesh: THREE.Group;
    pos: THREE.Vector3;
    vx: number;
    vy: number;
    vz: number;
    age: number;
    isBomb: boolean;
    blastRadius: number;
    ownerVehicle?: Vehicle | null;
  }> = [];
  private c17CargoVehicles = new Map<
    Vehicle,
    { carrier: Vehicle; localOffset: THREE.Vector3; localYaw: number }
  >();
  private hudRefuelBtn = document.getElementById('hud-refuel-btn') as HTMLButtonElement | null;
  private hudRampBtn = document.getElementById('hud-ramp-btn') as HTMLButtonElement | null;
  private refuelPromptEl = document.getElementById('refuel-prompt');
  private refuelPromptDescEl = document.getElementById('refuel-prompt-desc');
  private refuelPayBtn = document.getElementById('refuel-pay-btn') as HTMLButtonElement | null;
  private refuelCancelBtn = document.getElementById('refuel-cancel-btn') as HTMLButtonElement | null;
  private slapEffects: Array<{ ring: THREE.Mesh; age: number }> = [];
  private grenadeCooking = false;
  private grenadeFuse = 0;
  private grenades: Array<{
    mesh: THREE.Group;
    vx: number;
    vy: number;
    vz: number;
    fuse: number;
    age: number;
  }> = [];
  private fireballs: Array<{ mesh: THREE.Mesh; age: number }> = [];
  private banTimer = 0;
  private fireCooldown = 0;
  private fuelStationCooldown = 0;
  private emaFrameMs = 16.6;
  private elapsedTime = 0;
  private spatialCells = new Map<string, DestructibleStructure[]>();
  private allDestructibles: DestructibleStructure[] = [];
  private lastSpatialCellKey = '';
  private lastSpatialAirborne = false;
  /** Cash earned by destroying things; spent on FASTag tolls & fuel refills.
   *  Persisted to localStorage (`mi_wallet`) so progression survives reloads. */
  private money = (() => {
    try {
      const raw = localStorage.getItem('mi_wallet');
      if (raw !== null) {
        const v = Number(raw);
        if (Number.isFinite(v) && v >= 0) return Math.floor(v);
      }
    } catch { /* private mode */ }
    return 2500000;
  })();
  private moneyCache = -1;
  private tollChargeCooldown = 0;
  private hudMoneyEl = document.getElementById('hud-money');
  private ytPlayer!: YouTubePlayer;
  private ytStatusEl = document.getElementById('yt-status');
  private banOverlayEl = document.getElementById('ban-overlay');
  private banReasonEl = document.getElementById('ban-reason');
  private banCountdownEl = document.getElementById('ban-countdown');
  /** Ram Mandir protection: non-blocking warnings; the 10th triggers a 10s timeout. */
  private ramWarnings = 0;
  private ramWarningEl = document.getElementById('ram-warning');
  private ramWarningTextEl = document.getElementById('ram-warning-text');
  private ramWarningCountEl = document.getElementById('ram-warning-count');
  private ramWarningHideTimer: number | null = null;
  private grenadeHudEl = document.getElementById('grenade-hud');
  private grenadeTimerEl = document.getElementById('grenade-timer');
  private aimLine!: THREE.Line;
  private aimRing!: THREE.Mesh;
  private debrisList: Array<{
    mesh: THREE.Mesh;
    vx: number;
    vy: number;
    vz: number;
    rx: number;
    ry: number;
    age: number;
  }> = [];

  private giantTimer = 0;
  private currentGiantScale = 1;

  // Flip recovery
  private flipTimer = 0;

  private hudModeEl = document.getElementById('hud-mode')!;
  private hudSpeedEl = document.getElementById('hud-speed')!;
  private hudFpsEl = document.getElementById('hud-fps')!;
  private hudGearEl = document.getElementById('hud-gear');
  /** Last values written to the HUD — skip DOM writes when unchanged. */
  private hudSpeedCache = -1;
  private hudModeCache = '';
  private hudGearCache = '';
  private hudArcCache = '';
  /** Same-value guards for styles/text written from the frame loop. */
  private crosshairStyleCache = '';
  private headlightBadgeCache = '';
  private brPromptCache = '';
  private brAliveCache = -1;
  private brKillsCache = -1;
  private brWeaponCache = '';
  private brZoneCache = '';
  private brHpCache = -1;
  private brArmorCache = -1;
  private brHpWidthCache = '';
  private brArmorWidthCache = '';
  private touchDescendBtn = document.getElementById('touch-descend');
  private hudNitroEl = document.getElementById('hud-nitro');
  private hudRpmBarEl = document.getElementById('hud-rpm-bar');
  private hudFuelWrapEl = document.getElementById('hud-fuel-wrap');
  private hudFuelBarEl = document.getElementById('hud-fuel-bar');
  private hudFuelValEl = document.getElementById('hud-fuel-val');
  private lowFuelWarned = false;
  private outOfFuelWarned = false;
  private baseDpr = Math.min(window.devicePixelRatio || 1, 1.25);
  private drsScale = 1.0;
  private drsFrames = 0;
  private drsLastEval = 0;
  private speedArcEl = document.getElementById('speed-arc') as SVGPathElement | null;
  private minimapAccum = 0;
  private interactPromptEl = document.getElementById('interact-prompt')!;
  private crosshairEl = document.getElementById('crosshair');
  private minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement | null;
  private minimapCtx = this.minimapCanvas ? this.minimapCanvas.getContext('2d') : null;
  /** Fullscreen explore map — click the minimap to open, wheel to zoom, drag to pan. */
  private bigMapOpen = false;
  private bigMapCanvas = document.getElementById('bigmap') as HTMLCanvasElement | null;
  private bigMapCtx = this.bigMapCanvas ? this.bigMapCanvas.getContext('2d') : null;
  private bigMapZoom = 1;
  private bigMapCX = 0;
  private bigMapCZ = 0;
  private bigMapDrag: { x: number; y: number; cx: number; cz: number } | null = null;
  private hudPlayersEl = document.getElementById('hud-players')!;
  private hudNetStatusEl = document.getElementById('hud-net-status')!;
  private hudFxEl = document.getElementById('hud-fx');
  private hudMicBtn = document.getElementById('hud-mic-btn') as HTMLButtonElement | null;
  private hudBeamBadge = document.getElementById('hud-beam-badge');
  private hudAudioBtn = document.getElementById('hud-audio-btn') as HTMLButtonElement | null;
  private audioMixerPanel = document.getElementById('audio-mixer-panel');
  private volGameInput = document.getElementById('vol-game') as HTMLInputElement | null;
  private volMicInput = document.getElementById('vol-mic') as HTMLInputElement | null;
  private volFriendsInput = document.getElementById('vol-friends') as HTMLInputElement | null;
  private volGameVal = document.getElementById('vol-game-val');
  private volMicVal = document.getElementById('vol-mic-val');
  private volFriendsVal = document.getElementById('vol-friends-val');
  private speedCheatPanel = document.getElementById('speed-cheat-panel');
  private speedCheatAccelerationInput = document.getElementById('speed-cheat-accel') as HTMLInputElement | null;
  private speedCheatMaxSpeedInput = document.getElementById('speed-cheat-max') as HTMLInputElement | null;
  private speedCheatAccelerationValue = document.getElementById('speed-cheat-accel-value');
  private speedCheatMaxSpeedValue = document.getElementById('speed-cheat-max-value');
  private br!: BattleRoyaleManager;
  private readonly gameState = new GameState();
  private cameraRecoilPitch = 0;
  private tracerPool: Array<{
    line: THREE.Line;
    positions: Float32Array;
    age: number;
    active: boolean;
  }> = [];
  private tracerCursor = 0;
  private combat!: CombatSystem;
  private readonly combatState = new PlayerCombatState();
  private behaviorScore!: BehaviorScore;
  private gameBackend: SupabaseClient | null = null;
  private customWeaponSystem!: CustomWeaponSystem;
  private auctionClient!: AuctionClient;
  private botSyncTimer = 0;
  private appliedWeaponSlot: 1 | 2 | 3 | 4 = 1;
  private brHudEl = document.getElementById('br-hud');
  private brAliveEl = document.getElementById('br-alive');
  private brKillsEl = document.getElementById('br-kills');
  private brZoneEl = document.getElementById('br-zone');
  private brWeaponEl = document.getElementById('br-weapon');
  private brHpFillEl = document.getElementById('br-hp-fill');
  private brHpValEl = document.getElementById('br-hp-val');
  private brArmorFillEl = document.getElementById('br-armor-fill');
  private brArmorValEl = document.getElementById('br-armor-val');
  private brPromptEl = document.getElementById('br-prompt');
  private sniperScopeEl = document.getElementById('sniper-scope');
  private brResultModal = document.getElementById('br-result-modal');
  private brResultShown = false;
  private lastAdsHeld = false;

  // Gameplay-loop systems: F1 time-trial, missions/wanted/stunts, garage.
  private yasRace!: YasRace;
  private missions!: Missions;
  private garage!: Garage;

  private hudToastEl = document.getElementById('hud-toast');
  private hudToastTimer = 0;
  private shadowFrameCounter = 0;

  constructor(container: HTMLElement, playerName: string, initialQuality?: Exclude<PostQuality, 'off'>) {
    this.playerName = playerName;
    this.gameBackend = createGameBackend();
    this.behaviorScore = new BehaviorScore(this.gameBackend);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.baseDpr = Math.min(window.devicePixelRatio || 1, 1.1);
    this.renderer.setPixelRatio(this.baseDpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    // KTX2/Meshopt car GLBs need the renderer to pick a transcode path.
    configureVehicleLoaders(this.renderer);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xc7dce8, 0.0038);
    this.driftMarks = new DriftMarks();
    this.scene.add(this.driftMarks.group);
    this.tireSplashes = new TireWaterSplash();
    this.scene.add(this.tireSplashes.group);

    // near=0.5 (was 0.1): the depth buffer's precision at 300-800m scales with
    // near², so a tighter near plane kills the long-range z-fighting between
    // coplanar-ish ground layers (sand/grass/roads) without clipping anything —
    // the third-person camera never gets closer than ~2m to geometry.
    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.5, 2600);
    this.camera.updateProjectionMatrix();
    this.setupSkyAndLighting();

    // Built after the sky so the first frame already has the full chain.
    const isMobileDevice =
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.matchMedia('(pointer: coarse)').matches;
    const startQuality = initialQuality ?? (isMobileDevice ? 'performance' : 'balanced');
    this.postfx = new PostFX(this.renderer, this.scene, this.camera, startQuality);
    this.postfx.setSize(window.innerWidth, window.innerHeight);
    this.updateFxHud();
    this.initHdrDetection();

    this.gta = new GtaSystems((spot) => this.teleportTo(spot));
    this.input = new InputManager(this.renderer.domElement);
    this.input.setBattleMode(false);
    this.setupBigMap();
    const mouseModeBtn = document.getElementById('hud-mouse-btn');
    mouseModeBtn?.addEventListener('click', () => void this.input.toggleMouseMode());
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.renderer.domElement;
      mouseModeBtn?.classList.toggle('live', locked);
      if (mouseModeBtn) mouseModeBtn.textContent = locked ? '🖱 Mouse On (Esc)' : '🖱 Mouse Mode';
    });
    this.mp = new MultiplayerClient(
      this.scene,
      (count, statusText) => {
        this.hudPlayersEl.textContent = `${count}/${MAX_PLAYERS_PER_ROOM}`;
        this.hudNetStatusEl.textContent = statusText;
      },
      (attackerName, dirX, dirZ, attackerId) => {
        if (this.wastedTimer > 0) return;
        const now = performance.now();
        if (now - this.lastSlapHitAt > 15000) this.slapHitsReceived = 0;
        this.lastSlapHitAt = now;
        this.slapHitsReceived++;
        this.sound.playSlap();

        if (this.slapHitsReceived < 10) {
          if (this.mode === 'foot') {
            this.player.launch(dirX * 3.8, 2.8, dirZ * 3.8);
          }
          this.gta.triggerBloodFlash(`SLAPPED BY ${attackerName.toUpperCase()} (${this.slapHitsReceived}/10)!`);
          return;
        }

        // 10th slap triggers full knockout + smooth attacker POV spectator mode
        this.slapHitsReceived = 0;
        if (this.mode === 'driving') this.beginExit();
        this.ridingBusRemoteId = null;
        this.player.isSeated = false;
        this.wastedTimer = 6.0;
        this.spectatingAttackerId = attackerId ?? null;
        this.player.launch(dirX * 9.5, 8.8, dirZ * 9.5);
        this.gta.triggerBloodFlash(`KNOCKED OUT! SPECTATING ${attackerName.toUpperCase()}`);
        this.gta.triggerWasted();
        // Room-wide takedown beat: attacker + bystanders hear it and see a toast.
        this.mp.sendKo(
          attackerName,
          this.playerName,
          this.player.group.position.x,
          this.player.group.position.z,
        );
      },
      (env) => {
        void this.voice?.handleSignal(env);
      },
      (peerId) => {
        this.voice?.removePeer(peerId);
      },
      (timeOfDayIndex, monsoonActive) => {
        this.timeOfDayIndex = ((timeOfDayIndex % 4) + 4) % 4;
        this.headlightMode = this.timeOfDayIndex >= 2 ? (this.headlightMode || 1) : 0;
        this.applyTimeOfDay();
        if (typeof monsoonActive === 'boolean' && monsoonActive !== this.monsoon.active) {
          this.applyMonsoonState(monsoonActive);
        }
      },
      (peerId) => {
        this.voice?.onPeerJoined(peerId);
        this.mp.sendWorldEnv(this.timeOfDayIndex, this.monsoon.active);
      },
      (structureId) => {
        this.demolishStructure(structureId, false);
      },
      (activePeerIds) => {
        this.voice?.syncActivePeers(activePeerIds);
      },
      (px, py, pz, vx, vy, vz, fuse) => {
        this.spawnThrownGrenade(px, py, pz, vx, vy, vz, fuse);
      },
      (spawnIndex, damageLevel) => {
        this.vehicles[spawnIndex]?.setDamageLevel(damageLevel);
      },
      () => {
        this.resetAllCars(false);
      },
    );

    // ---- Live room audio: everyone hears these at the event's world position
    this.mp.onSfxCallback = (clipId, act, x, z) => {
      if (act === 'stop') {
        this.sound.stopClip(clipId);
        return;
      }
      void this.sound.playClip(clipId, this.spatialOpts(x, 1.4, z));
    };
    this.mp.onShotCallback = (x, y, z) => {
      this.sound.playGunshot(this.spatialOpts(x, y, z));
    };
    this.mp.onKoCallback = (attackerName, victimName, x, z, weaponName, headshot, creatorName) => {
      this.sound.playSlap(this.spatialOpts(x, 1.3, z, 1.5));
      this.showHudToast(`${victimName.toUpperCase()} KNOCKED OUT BY ${attackerName.toUpperCase()}!`, 3.5);
      if (weaponName) {
        this.combat.pushKillFeed(attackerName, weaponName, victimName, Boolean(headshot), creatorName);
      }
    };
    this.mp.onPvPHitCallback = (hit) => {
      if (hit.targetId !== this.mp.localId) return;
      const died = this.combat.applyIncomingDamage(hit.damage, hit.attackerName);
      const attackerPos = this.mp.getRemotePosition(hit.from);
      if (attackerPos) {
        let relative = Math.atan2(
          attackerPos.x - this.player.group.position.x,
          attackerPos.z - this.player.group.position.z,
        ) - this.player.yaw;
        while (relative > Math.PI) relative -= Math.PI * 2;
        while (relative < -Math.PI) relative += Math.PI * 2;
        const from = Math.abs(relative) < Math.PI / 4
          ? 'FRONT'
          : Math.abs(relative) > Math.PI * 3 / 4
            ? 'BEHIND'
            : relative > 0
              ? 'RIGHT'
              : 'LEFT';
        this.gta.triggerBloodFlash(`${from} • HIT BY ${hit.attackerName.toUpperCase()}`);
      }
      if (died) {
        const weaponName = hit.weaponId.toUpperCase();
        this.combat.pushKillFeed(hit.attackerName, weaponName, this.playerName, hit.isHeadshot, hit.creatorName);
        this.mp.sendKo(
          hit.attackerName,
          this.playerName,
          this.player.group.position.x,
          this.player.group.position.z,
          weaponName,
          hit.isHeadshot,
          hit.creatorName,
        );
      }
    };
    this.mp.onBotStateCallback = (states) => this.combat.applyBotStates(states);
    this.mp.onSlapWitnessCallback = (targetId) => {
      const pos = this.mp.getRemotePosition(targetId);
      if (pos) this.sound.playSlap(this.spatialOpts(pos.x, pos.y + 1.2, pos.z));
    };

    this.voice = new VoiceChat(
      this.mp.localId,
      (toPeerId, signal) => this.mp.sendVoiceSignal(toPeerId, signal),
      () => this.mp.getPeerIds(),
      (enabled, label) => {
        if (!this.hudMicBtn) return;
        this.hudMicBtn.textContent = `🎤 ${label}`;
        this.hudMicBtn.classList.toggle('live', enabled);
      },
    );
    this.hudMicBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hudMicBtn?.blur();
      void this.voice.toggle();
    });

    this.hudAudioBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hudAudioBtn?.blur();
      const settingsPanel = document.getElementById('settings-panel');
      if (settingsPanel) settingsPanel.hidden = true;
      if (this.audioMixerPanel) {
        this.audioMixerPanel.hidden = !this.audioMixerPanel.hidden;
      }
    });
    this.setupMobileSettingsPanel();
    this.setupYouTubeAndBattleUi();
    document.getElementById('hud-reset-cars-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      if (this.mode === 'driving' && this.activeVehicle) {
        this.resetCurrentCar();
      } else {
        this.resetAllCars(true);
      }
    });
    this.hudRefuelBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.openRefuelPrompt();
    });
    this.refuelPayBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.executePaidRefuel();
    });
    this.refuelCancelBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.refuelPromptEl) this.refuelPromptEl.hidden = true;
    });
    this.hudRampBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleNearestC17Ramp();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyK' && !e.repeat) {
        const t = e.target as HTMLElement | null;
        if (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA') return;
        this.toggleNearestC17Ramp();
      }
    });
    this.volGameInput?.addEventListener('input', () => {
      const pct = Number(this.volGameInput!.value);
      this.sound.setMasterVolume(pct / 100);
      this.ytPlayer?.setVolume(pct);
      if (this.volGameVal) this.volGameVal.textContent = `${pct}%`;
    });
    this.volMicInput?.addEventListener('input', () => {
      const pct = Number(this.volMicInput!.value);
      this.voice.setMicGain(pct / 100);
      if (this.volMicVal) this.volMicVal.textContent = `${pct}%`;
    });
    this.volFriendsInput?.addEventListener('input', () => {
      const pct = Number(this.volFriendsInput!.value);
      this.voice.setRemoteVolume(pct / 100);
      if (this.volFriendsVal) this.volFriendsVal.textContent = `${pct}%`;
    });
    const volSbInput = document.getElementById('vol-sb') as HTMLInputElement | null;
    const volSbVal = document.getElementById('vol-sb-val');
    volSbInput?.addEventListener('input', () => {
      const pct = Number(volSbInput.value);
      this.sound.setSbVolume(pct / 100);
      if (volSbVal) volSbVal.textContent = `${pct}%`;
    });
    this.speedCheatAccelerationInput?.addEventListener('input', () => {
      const value = Number(this.speedCheatAccelerationInput!.value);
      this.speedCheatTuning.accelerationMps2 = value / 3.6;
      if (this.speedCheatAccelerationValue) this.speedCheatAccelerationValue.textContent = `${value} km/h/s`;
    });
    this.speedCheatMaxSpeedInput?.addEventListener('input', () => {
      const value = Number(this.speedCheatMaxSpeedInput!.value);
      this.speedCheatTuning.maxSpeedMps = value / 3.6;
      if (this.speedCheatMaxSpeedValue) this.speedCheatMaxSpeedValue.textContent = `${value} km/h`;
    });

    this.br = new BattleRoyaleManager(this.scene, {
      onToast: (msg) => this.showHudToast(msg, 3.0),
      onHitFlash: (msg) => this.gta.triggerBloodFlash(msg),
      onBotShot: (pos) => {
        this.sound.playGunshot();
        this.spawnSlapEffect(pos.clone().add(new THREE.Vector3(0, 1.2, 0)));
      },
      onRefuelNearby: () => {
        if (this.activeVehicle) {
          this.activeVehicle.refuel();
          return true;
        }
        return false;
      },
    }, this.combatState);
    this.combat = new CombatSystem(this.scene, {
      onToast: (msg) => this.showHudToast(msg, 2.4),
      onBotShot: (pos) => {
        this.sound.playGunshot();
        this.spawnSlapEffect(pos.clone().add(new THREE.Vector3(0, 1.2, 0)));
      },
      onPlayerDamaged: (_dmg, attackerName) => {
        this.gta.triggerBloodFlash(`HIT BY ${attackerName}`);
        if (this.combat.hp <= 0) {
          if (this.br.phase === 'playing' || this.br.phase === 'skydiving') {
            this.br.eliminateByPlayer(attackerName);
          } else if (this.wastedTimer === 0) {
            this.wastedTimer = 3.2;
            this.gta.triggerBloodFlash('ELIMINATED!');
            this.gta.triggerWasted();
          }
        }
      },
      onRewardMoney: (amt) => this.addMoney(amt),
    }, this.combatState, this.physics);
    document.getElementById('hud-br-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.startBattleRoyaleMatch();
    });
    document.getElementById('br-play-again-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.startBattleRoyaleMatch();
    });
    document.getElementById('br-free-roam-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.br.stopMatch();
      this.brResultShown = false;
      this.wastedTimer = 0;
      this.slapHitsReceived = 0;
      this.spectatingAttackerId = null;
      this.player.teleport(12, 0.5, 112);
      if (this.brResultModal) this.brResultModal.hidden = true;
      if (this.brHudEl) this.brHudEl.hidden = true;
      if (this.brPromptEl) this.brPromptEl.hidden = true;
      if (this.sniperScopeEl) this.sniperScopeEl.hidden = true;
    });

    window.addEventListener('resize', this.onResize);

    // ---- Gameplay-loop systems: wallet-backed garage, missions, F1 race ----
    this.garage = new Garage({
      toast: (msg, dur) => this.showHudToast(msg, dur),
      spend: (amount) => {
        if (this.money < amount) {
          this.showHudToast(`⛔ Need ₹${amount.toLocaleString('en-IN')} — earn cash first!`, 3);
          return false;
        }
        this.addMoney(-amount);
        return true;
      },
      applyAll: () => this.applyGarageToVehicles(),
    });

    this.missions = new Missions(this.scene, {
      toast: (msg, dur) => this.showHudToast(msg, dur),
      award: (amount, msg) => {
        this.addMoney(amount);
        this.showHudToast(msg, 3.4);
      },
      reportCrime: (intensity) => this.gta.reportCrash(intensity),
      policeBump: (fromX, fromZ) => {
        const av = this.activeVehicle;
        if (this.mode !== 'driving' || !av) return;
        const dx = av.group.position.x - fromX;
        const dz = av.group.position.z - fromZ;
        const dist = Math.hypot(dx, dz) || 1;
        const m = av.mass;
        av.physics.body.applyImpulse({ x: (dx / dist) * m * 5.5, y: m * 1.2, z: (dz / dist) * m * 5.5 }, true);
        this.sound.playCrash(0.7, 'metal');
        // Deliberately NOT reportCrash(): a cop ramming you is their crime,
        // not yours — reporting it reset the decay timer and made wanted
        // heat impossible to clear once interceptors reached you.
      },
      copDestroyed: (x, z) => {
        // The cop is already removed from the list, so this cannot recurse.
        this.triggerExplosion(new THREE.Vector3(x, 1.1, z), 9);
      },
      clearWanted: () => this.gta.clearWanted(),
    });

    this.yasRace = new YasRace(this.scene, this.playerName, {
      toast: (msg, dur) => this.showHudToast(msg, dur),
      reward: (amount, msg) => {
        this.addMoney(amount);
        this.showHudToast(msg, 3.6);
      },
      sendLap: (lapMs, sectors, name) => this.mp.sendLapTime(lapMs, sectors, name),
      sendRaceStart: (name) => this.mp.sendRaceStart(name),
    });
    this.mp.onLapTimeCallback = (peerId, name, ms, sectors) => this.yasRace.receiveLap(peerId, name, ms, sectors);
    this.mp.onRaceStartCallback = (name) => this.yasRace.receiveRaceStart(name);

    // Audio is the one subsystem a test cannot see in a screenshot, so expose
    // its state for a browser harness to assert on.
    (window as unknown as { __audio?: () => unknown; __voice?: () => unknown }).__audio = () =>
      this.sound.debugState();
    (window as unknown as { __voice?: () => unknown }).__voice = () => this.voice.debugState();
  }

  private setupSkyAndLighting(): void {
    this.sky = new Sky();
    this.sky.scale.setScalar(2400);
    this.scene.add(this.sky);

    // Inside the sky box (half-extent 1200) and inside the camera's 2600 far
    // plane, with room for the deck to curve down to the horizon below cruise altitude.
    this.clouds = new CloudLayer(1150);
    this.scene.add(this.clouds.mesh);

    const skyUniforms = this.sky.material.uniforms;
    skyUniforms['turbidity'].value = 3.6;
    skyUniforms['rayleigh'].value = 2.4;
    skyUniforms['mieCoefficient'].value = 0.005;
    skyUniforms['mieDirectionalG'].value = 0.82;

    const phi = THREE.MathUtils.degToRad(90 - 36);
    const theta = THREE.MathUtils.degToRad(135);
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    skyUniforms['sunPosition'].value.copy(this.sunDirection);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envSky = new Sky();
    this.envSky.scale.setScalar(2400);
    this.envScene.add(this.envSky);

    this.hemiLight = new THREE.HemisphereLight(0xfff5e4, 0x566447, 0.65);
    this.scene.add(this.hemiLight);

    // Crisp 1536x1536 shadow map with tight frustum for sharp ground shadows at 120+ FPS
    this.sunLight = new THREE.DirectionalLight(0xfff0d4, 2.25);
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(100);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1536, 1536);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 155;
    const d = 24;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.015;
    this.sunLight.shadow.radius = 1.1;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Realistic Sun corona, cratered Moon & drifting 3D clouds
    this.skyAtmosphere = new SkyAtmosphere(this.scene);

    // Dual Real Vehicle LED White Headlights (real SpotLights only, no fake cone meshes)
    this.headlightL = new THREE.SpotLight(0xf4f8ff, 0, 85, Math.PI / 3.8, 0.72, 1.55);
    this.headlightR = new THREE.SpotLight(0xf4f8ff, 0, 85, Math.PI / 3.8, 0.72, 1.55);
    this.headBounceLight = new THREE.PointLight(0xe6f0ff, 0, 34, 1.5);
    this.scene.add(this.headlightL, this.headlightL.target, this.headlightR, this.headlightR.target, this.headBounceLight);
  }

  /**
   * Re-bake the environment probe from the current sky.
   *
   * `scene.environment` is what every PBR material reads for its reflections.
   * Baking it once at startup and never again means a night scene keeps
   * reflecting a midday probe, so the scene stays bright after dark and a
   * mirror-like wet road glows white instead of picking up lamps and
   * headlights. Re-baking on each sun change is a few milliseconds behind a
   * key press, which is affordable; per frame it would not be.
   */
  private refreshEnvironment(): void {
    const from = this.sky.material.uniforms;
    const to = this.envSky.material.uniforms;
    to['turbidity'].value = from['turbidity'].value;
    to['rayleigh'].value = from['rayleigh'].value;
    to['mieCoefficient'].value = from['mieCoefficient'].value;
    to['mieDirectionalG'].value = from['mieDirectionalG'].value;
    to['sunPosition'].value.copy(from['sunPosition'].value);

    const target = this.pmrem.fromScene(this.envScene);
    this.envTarget?.dispose();
    this.envTarget = target;
    this.scene.environment = target.texture;
  }

  /** Freeze static world/landmark matrices to eliminate per-frame matrix recomputation overhead. */
  private freezeStaticMatrices(root: THREE.Object3D, excludes?: Set<THREE.Object3D>): void {
    const visit = (obj: THREE.Object3D) => {
      if (excludes?.has(obj)) return;
      obj.updateMatrix();
      obj.matrixAutoUpdate = false;
      for (const child of obj.children) {
        visit(child);
      }
    };
    visit(root);
  }

  private showHudToast(message: string, durationSec = 2.6): void {
    if (!this.hudToastEl) return;
    this.hudToastEl.textContent = message;
    this.hudToastEl.hidden = false;
    this.hudToastTimer = durationSec;
  }

  public async start(
    roomCode: string,
    onProgress?: (pct: number, label: string) => void,
    selection?: LobbySelection,
  ): Promise<{ ok: boolean; error?: string }> {
    const yieldFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

    onProgress?.(15, 'Initializing Rapier physics...');
    await yieldFrame();
    this.physics = await PhysicsWorld.create();
    this.mp.setPhysicsWorld(this.physics);

    onProgress?.(35, 'Building India & Rajasthan world...');
    await yieldFrame();
    this.world = new IndiaWorld(this.physics, this.scene);
    this.scene.add(this.world.group);
    this.applyTimeOfDay();

    onProgress?.(55, 'Placing monuments, airport & weather...');
    await yieldFrame();
    this.landmarks = new CityLandmarks(this.physics);
    this.scene.add(this.landmarks.group);
    this.monsoon = new MonsoonWeather(this.scene);

    // Collect every surface tagged as rain-reactive. Static world geometry, so
    // one pass at startup is enough; vehicles and pedestrians change per frame
    // and keep their own materials.
    this.wet.scan(this.world.group);
    this.wet.scan(this.landmarks.group);

    // Freeze static world & landmark meshes for higher FPS across all presets
    const lm = this.landmarks as unknown as {
      metroTrain?: THREE.Object3D;
      expressTrain?: THREE.Object3D;
      tollLanes?: Array<{ pivot: THREE.Object3D }>;
      tollPlazas?: Array<{ lanes: Array<{ pivot: THREE.Object3D }> }>;
      fatakBarriers?: THREE.Object3D[];
    };
    const landmarkExcludes = new Set<THREE.Object3D>();
    if (lm.metroTrain) landmarkExcludes.add(lm.metroTrain);
    if (lm.expressTrain) landmarkExcludes.add(lm.expressTrain);
    lm.tollLanes?.forEach((l) => landmarkExcludes.add(l.pivot));
    lm.tollPlazas?.forEach((p) => p.lanes.forEach((l) => landmarkExcludes.add(l.pivot)));
    lm.fatakBarriers?.forEach((b) => landmarkExcludes.add(b));
    this.freezeStaticMatrices(this.world.group);
    this.freezeStaticMatrices(this.landmarks.group, landmarkExcludes);

    onProgress?.(72, 'Spawning vehicles, aircraft & crowd...');
    await yieldFrame();
    this.crowd = new PedestrianCrowd();
    this.scene.add(this.crowd.group);

    const spawnX = selection?.mode === 'race' ? 0 : selection?.hub.x ?? 255;
    const spawnY = selection?.mode === 'race' ? 1.5 : selection?.hub.y ?? 0.25;
    const spawnZ = selection?.mode === 'race' ? -520 : selection?.hub.z ?? 62;
    this.player = new MaleCharacter(this.physics);
    this.player.teleport(spawnX, spawnY, spawnZ);
    this.camera.position.set(spawnX, spawnY + 4.0, spawnZ - 10);
    this.camera.lookAt(spawnX, spawnY + 1.0, spawnZ);
    this.scene.add(this.player.group);
    void this.loadBattleWeapon();

    this.spawnVehicles();
    // AI auto-moving traffic disabled per user request
    void this.spawnAITraffic;
    this.buildSpatialCullingIndex();

    // Keep Step 3 launch fast & crash-free: decode only up to 400ms before
    // entering the world; remaining GLBs stream in 1-by-1 in the background.
    onProgress?.(76, 'Preparing vehicles...');
    await Promise.race([
      awaitAllVehicleModels((done, total) => {
        const pct = 76 + Math.round((done / Math.max(1, total)) * 8);
        onProgress?.(pct, `Preparing vehicles (${done}/${total})...`);
      }),
      new Promise<void>((r) => window.setTimeout(r, 400)),
    ]);

    onProgress?.(88, 'Connecting to room...');
    await yieldFrame();
    const res = await this.mp.connect(roomCode, this.playerName);
    if (!res.ok) {
      return res;
    }

    // Quick 1-frame pre-warm (keeps total launch <= 5s)
    onProgress?.(96, 'Entering world...');
    this.postfx.render(FIXED_DT);
    await yieldFrame();

    onProgress?.(100, 'Entering world!');
    if (selection?.mode === 'br') {
      this.gameState.setMode('br');
      this.startBattleRoyaleMatch();
    } else if (selection?.mode === 'race') {
      this.gameState.setMode('race');
      this.showHudToast('Yas Marina F1 Circuit — grab a Vayu F1 to race!');
    } else if (selection?.hub) {
      this.gameState.setMode('freeroam');
      this.showHudToast(`Spawned at ${selection.hub.label}`);
    }
    this.addMoney(0); // paint the starting balance into the HUD pill
    this.sound.unlock(); // join click is a user gesture — resume audio & warm caches
    this.lastTime = performance.now();
    this.fpsLastUpdate = this.lastTime;
    this.drsLastEval = this.lastTime;
    this.drsFrames = 0;
    this.loop();
    return { ok: true };
  }

  private spawnAITraffic(): void {
    // A full mixed fleet on three loops — cars replace the old auto-rickshaws.
    const configs: Array<{
      route: 'inner' | 'outer' | 'rajpath';
      progress: number;
      speed: number;
      defId: string;
      color: number;
    }> = [
      // Inner city perimeter
      { route: 'inner', progress: 0.08, speed: 11, defId: 'hatchback', color: 0xef4444 },
      { route: 'inner', progress: 0.32, speed: 13, defId: 'sedan', color: 0x1e3a8a },
      { route: 'inner', progress: 0.58, speed: 10, defId: 'scorpio', color: 0xf8fafc },
      { route: 'inner', progress: 0.81, speed: 12, defId: 'hatchback', color: 0x16a34a },
      // Outer ring expressway
      { route: 'outer', progress: 0.06, speed: 16, defId: 'sedan', color: 0x111827 },
      { route: 'outer', progress: 0.31, speed: 15, defId: 'fortuner', color: 0x7c3aed },
      { route: 'outer', progress: 0.55, speed: 17, defId: 'hatchback', color: 0xf59e0b },
      { route: 'outer', progress: 0.79, speed: 14, defId: 'boxy-suv', color: 0x0891b2 },
      // Rajpath loop
      { route: 'rajpath', progress: 0.12, speed: 12, defId: 'sedan', color: 0x9f1239 },
      { route: 'rajpath', progress: 0.37, speed: 11, defId: 'hatchback', color: 0x4b5563 },
      { route: 'rajpath', progress: 0.62, speed: 13, defId: 'premium-suv', color: 0xb45309 },
      { route: 'rajpath', progress: 0.86, speed: 12, defId: 'sedan', color: 0x065f46 },
    ];
    for (const cfg of configs) {
      const mesh = this.makeAiCar(cfg.defId, cfg.color);
      this.scene.add(mesh.group);
      this.aiTraffic.push({
        mesh,
        progress: cfg.progress,
        speed: cfg.speed,
        baseSpeed: cfg.speed,
        route: cfg.route,
        knockTimer: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        vYaw: 0,
      });
    }
  }

  /**
   * Visual-only traffic car: full vehicle meshes from the shared builder with
   * rolling wheels and no Rapier body — the AI loop drives the group directly.
   */
  private makeAiCar(defId: string, color: number): AiMesh {
    const def = findVehicle(defId);
    const visual = buildVehicleVisual(def.id, def.spec, color);
    visual.root.position.y = visual.groundDropY ?? 0;
    const holder = new THREE.Group();
    holder.add(visual.root);
    if (!visual.wheelsAreInPlace) {
      for (const w of visual.wheels) holder.add(w);
    }
    const radius = def.spec.wheels[0]?.radius ?? 0.33;
    const state = { yaw: 0, speed: 0, wheelSpin: 0 };
    const axleQ = new THREE.Quaternion();
    return {
      group: holder,
      get yaw() {
        return state.yaw;
      },
      set yaw(v: number) {
        state.yaw = v;
      },
      get speed() {
        return state.speed;
      },
      set speed(v: number) {
        state.speed = v;
      },
      applyVisualWheels(dt: number): void {
        state.wheelSpin += (state.speed / Math.max(0.15, radius)) * dt;
        if (visual.wheelsAreInPlace && visual.inPlaceWheels) {
          for (const w of visual.inPlaceWheels) {
            axleQ.setFromAxisAngle(w.axle, state.wheelSpin);
            w.object.quaternion.copy(w.rest).multiply(axleQ);
          }
        } else {
          for (let i = 0; i < visual.wheels.length && i < def.spec.wheels.length; i++) {
            const spec = def.spec.wheels[i];
            const wm = visual.wheels[i];
            wm.position.set(spec.mount[0], spec.mount[1] - spec.suspensionRest, spec.mount[2]);
            wm.rotation.order = 'YXZ';
            wm.rotation.set(state.wheelSpin, 0, 0);
          }
        }
      },
    };
  }

  private spawnVehicles(): void {
    const VehicleCtor = Vehicle as unknown as new (
      physics: PhysicsWorld,
      definition: VehicleDefinition,
      x: number,
      z: number,
      yaw?: number,
      color?: number,
      spawnY?: number,
    ) => Vehicle;
    for (const spawn of VEHICLE_SPAWNS) {
      const def = VEHICLE_CATALOGUE.find((v: VehicleDefinition) => v.id === spawn.id);
      if (!def) continue;
      const vehicle = new VehicleCtor(this.physics, def, spawn.x, spawn.z, spawn.yaw, spawn.color, spawn.y);
      this.vehicles.push(vehicle);
      this.scene.add(vehicle.group);
      this.garage.applyToVehicle(vehicle);
    }
  }

  /** Paint / nitro / neon changed in the garage — re-apply to every car. */
  private applyGarageToVehicles(): void {
    for (const v of this.vehicles) this.garage.applyToVehicle(v);
  }

  private get activeVehicle(): Vehicle | null {
    return this.activeIndex >= 0 ? this.vehicles[this.activeIndex] ?? null : null;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.animFrameId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const frameDt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.elapsedTime += frameDt;

    // FPS counter
    this.fpsFrames++;
    if (now - this.fpsLastUpdate >= 500) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastUpdate));
      this.hudFpsEl.textContent = String(fps);
      this.fpsFrames = 0;
      this.fpsLastUpdate = now;
    }

    // EMA Frame-Time Governor (smooth, oscillation-free GPU load balancing)
    this.emaFrameMs = THREE.MathUtils.lerp(this.emaFrameMs, frameDt * 1000, 0.08);
    this.drsFrames++;
    const drsElapsed = now - this.drsLastEval;
    if (drsElapsed >= 800) {
      this.drsFrames = 0;
      this.drsLastEval = now;
      let nextDrs = this.drsScale;
      if (this.emaFrameMs > 18.8) {
        // deeper floor (0.72) so weak GPUs shed resolution instead of lagging
        nextDrs = Math.max(0.72, Math.round((this.drsScale - 0.04) * 100) / 100);
      } else if (this.emaFrameMs < 17.0 && this.drsScale < 1.0) {
        nextDrs = Math.min(1.0, Math.round((this.drsScale + 0.03) * 100) / 100);
      }
      if (nextDrs !== this.drsScale) {
        this.drsScale = nextDrs;
        this.renderer.setPixelRatio(this.baseDpr * this.drsScale);
        this.postfx.setSize(window.innerWidth, window.innerHeight);
      }
    }

    if (this.banTimer > 0) {
      this.banTimer = Math.max(0, this.banTimer - frameDt);
      if (this.banCountdownEl) {
        this.banCountdownEl.textContent = String(Math.ceil(this.banTimer));
      }
      if (this.banTimer === 0) {
        if (this.banOverlayEl) this.banOverlayEl.hidden = true;
        this.player.teleport(0, 0.5, 14);
      }
      this.postfx.render(frameDt);
      return;
    }

    const sampled = this.input.sample();
    if (sampled.ytTogglePressed) {
      const ytPanel = document.getElementById('yt-panel');
      if (ytPanel) ytPanel.hidden = !ytPanel.hidden;
    }
    if (sampled.speedCheatTogglePressed) {
      this.speedCheatEnabled = !this.speedCheatEnabled;
      if (this.speedCheatPanel) this.speedCheatPanel.hidden = !this.speedCheatEnabled;
    }
    if (sampled.battleTogglePressed) {
      this.toggleBattleMode();
    }
    if (sampled.weaponSlotPressed && this.mode === 'foot') {
      if (sampled.weaponSlotPressed === 5) {
        this.combat.startMedkit();
      } else {
        this.combat.selectSlot(sampled.weaponSlotPressed);
        this.player.triggerWeaponSwap(this.combat.activeWeapon.equipSec);
        this.applyBattleWeaponVisual(sampled.weaponSlotPressed);
        if (!this.battleMode) this.toggleBattleMode();
      }
    }
    if (sampled.radioPressed && this.mode === 'foot' && this.battleMode) {
      if (this.combat.startReload()) {
        this.player.triggerReload(this.combat.activeWeapon.reloadSec);
      }
    }
    if (this.fireCooldown > 0) this.fireCooldown = Math.max(0, this.fireCooldown - frameDt);
    this.lastAdsHeld = Boolean(sampled.adsHeld);
    if ((sampled.firePressed || sampled.fireHeld) && this.fireCooldown === 0 && this.wastedTimer === 0 && this.battleMode && this.mode === 'foot' && this.player.transitionMode === 'none') {
      if (this.combat.canFire()) {
        const cooldown = this.br.phase === 'playing'
          ? this.br.getWeaponSpec().cooldown
          : this.combat.activeWeapon.cooldown;
        this.fireCooldown = cooldown * this.customWeaponSystem.getCooldownMultiplier(this.combat.activeWeapon.id);
        this.combat.consumeShot();
        this.fireBattleShot();
      }
    }
    if (sampled.cameraSwitchPressed) {
      this.cameraViewIndex = (this.cameraViewIndex + 1) % 4;
    }
    if (sampled.crouchTogglePressed && this.mode === 'foot' && !this.ridingBusRemoteId && this.player.transitionMode === 'none') {
      this.crouchToggled = !this.crouchToggled;
    }
    if (this.mode !== 'foot' || sampled.jump) {
      this.crouchToggled = false;
    }
    if (sampled.timeTogglePressed) {
      this.timeOfDayIndex = (this.timeOfDayIndex + 1) % 4;
      this.headlightMode = this.timeOfDayIndex >= 2 ? (this.headlightMode || 1) : 0;
      this.applyTimeOfDay();
      this.mp.sendWorldEnv(this.timeOfDayIndex, this.monsoon.active);
    }
    if (sampled.headlightTogglePressed && this.mode === 'driving') {
      this.headlightMode = ((this.headlightMode + 1) % 3) as 0 | 1 | 2;
      this.sound.unlock();
    }
    if (sampled.voiceTogglePressed) {
      void this.voice.toggle();
    }
    if (sampled.slapPressed && this.mode === 'foot' && !this.ridingBusRemoteId && this.player.transitionMode === 'none') {
      this.sound.unlock();
      this.player.triggerSlap();
      const fwd = this._scratchVecA.set(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw));
      const hitPos = this._scratchVecB.set(0, 0, 0);

      if (this.crowd.slapNearest(this.player.group.position, fwd, hitPos)) {
        this.sound.playSlap();
        this.spawnSlapEffect(hitPos);
        this.gta.triggerBloodFlash('SLAP! KNOCKOUT');
        this.gta.reportCrash(0.45);
      } else {
        const remoteTarget = this.mp.findNearestRemotePlayer(this.player.group.position, fwd);
        if (remoteTarget) {
          this.mp.sendSlap(remoteTarget.id, this.playerName, fwd.x, fwd.z);
          this.sound.playSlap();
          this.spawnSlapEffect(remoteTarget.hitPos);
          this.gta.triggerBloodFlash(`SLAPPED ${remoteTarget.name.toUpperCase()}!`);
        } else {
          // Slap any nearby vehicle within close reach (1.65m)
          const nv = this.findNearestVehicle();
          if (nv && nv.dist < 1.65) {
            const vPos = nv.vehicle.group.position;
            hitPos.set(
              (this.player.group.position.x + vPos.x) * 0.5,
              this.player.group.position.y + 1.15,
              (this.player.group.position.z + vPos.z) * 0.5,
            );
            this.sound.playCrash(0.28, 'metal');
            this.spawnSlapEffect(hitPos);
            nv.vehicle.physics.body.applyImpulse({ x: fwd.x * 420, y: 80, z: fwd.z * 420 }, true);
          }
        }
      }
    }
    if (sampled.postQualityPressed) {
      this.postfx.cycleQuality();
      this.updateFxHud();
    this.initHdrDetection();
    }
    if (sampled.resetCarsPressed) {
      if (this.mode === 'driving' && this.activeVehicle) {
        this.resetCurrentCar();
      } else {
        this.resetAllCars(true);
      }
    }
    if (sampled.weatherTogglePressed) {
      const raining = !this.monsoon.active;
      this.applyMonsoonState(raining);
      this.mp.sendWorldEnv(this.timeOfDayIndex, raining);
    }
    if (sampled.hornPressed && this.mode === 'driving') {
      this.sound.playHorn(engineProfileFor(this.activeVehicle));
    }
    if (sampled.forward || sampled.backward || sampled.interactPressed) {
      this.sound.unlock();
    }

    if (this.missileCooldown > 0) this.missileCooldown = Math.max(0, this.missileCooldown - frameDt);
    const avCheck = this.activeVehicle;
    if (
      this.mode === 'driving' &&
      avCheck &&
      (avCheck.definition.id === 'rafale' || avCheck.definition.id === 'b2-bomber') &&
      (sampled.firePressed || sampled.grenadeHeld) &&
      this.missileCooldown === 0
    ) {
      this.fireAircraftMissile(avCheck);
    }

    // Advance remote interpolation BEFORE the physics/interaction pass: bus
    // and helicopter passengers read the host's pose inside the fixed-step
    // loop below, so sampling remotes first removes a full frame of lag
    // between the vehicle you are riding and your own camera.
    const localHost =
      this.mode === 'driving' && avCheck
        ? { group: avCheck.group, vehicleId: avCheck.definition.id }
        : null;
    this.mp.updateRemotes(frameDt, localHost);

    // Nearest drivable vehicle, measured to its door rather than its centre.
    const nearest = this.findNearestVehicle();
    // `dist` is now measured to the body surface, so this is the gap you may
    // stand off the paintwork and still reach a door.
    const nearVehicle = nearest && nearest.dist < 2.2 ? nearest.vehicle : null;

    const nearBus = this.mp.findNearestRemoteMultiSeat(this.player.group.position);

    if (this.wastedTimer > 0) {
      this.wastedTimer = Math.max(0, this.wastedTimer - frameDt);
      if (this.wastedTimer === 0) {
        this.spectatingAttackerId = null;
        this.player.teleport(0, 0.15, -10);
        if (this.br.phase === 'idle' && this.combat.hp <= 0) this.combat.resetLoadout();
      }
    }

    if (sampled.interactPressed && this.player.transitionMode === 'none' && this.wastedTimer === 0) {
      if (this.ridingBusRemoteId) {
        const busPose = this.mp.getRemoteMultiSeatPose(this.ridingBusRemoteId, this.ridingSeatIndex);
        this.ridingBusRemoteId = null;
        this.behaviorScore.recordSportsmanship();
        this.player.isSeated = false;
        this.player.setPhysicsEnabled(true);
        this.player.group.scale.setScalar(this.currentGiantScale);
        this.player.group.quaternion.set(0, 0, 0, 1);
        if (busPose) {
          this.player.teleport(busPose.pos.x + 2.4, Math.max(0.15, busPose.pos.y - 0.5), busPose.pos.z);
        }
      } else if (this.mode === 'foot') {
        if (nearBus) {
          if (nearBus.full) {
            this.showHudToast('Vehicle full!');
          } else {
            this.ridingBusRemoteId = nearBus.id;
            this.ridingSeatIndex = nearBus.freeSeatIndex;
            this.behaviorScore.recordTeamwork();
            this.player.isSeated = true;
            this.player.setPhysicsEnabled(false);
          }
        } else if (nearVehicle) {
          this.beginEnter(nearVehicle);
        }
      } else {
        this.beginExit();
      }
    }

    this.updateVehicleTransition(frameDt);

    // Fixed-timestep physics loop to eliminate road jitter
    this.physicsAccumulator += frameDt;
    while (this.physicsAccumulator >= FIXED_DT) {
      // Every active, nearby (<10m), or moving vehicle steps full 60Hz suspension physics;
      // settled parked vehicles >10m away sleep to save ~85% Rapier raycasts at Motor Plaza.
      const activeVeh = this.activeVehicle;
      const focusX = this.mode === 'driving' && activeVeh ? activeVeh.group.position.x : this.player.group.position.x;
      const focusZ = this.mode === 'driving' && activeVeh ? activeVeh.group.position.z : this.player.group.position.z;
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const driven = this.mode === 'driving' && i === this.activeIndex;
        if (!driven && !v.isBurning && Math.abs(v.speed) < 0.12 && this.elapsedTime > 3.0) {
          const dx = v.group.position.x - focusX;
          const dz = v.group.position.z - focusZ;
          if (dx * dx + dz * dz > 10 * 10) continue;
        }
        v.setPerformanceTuning(driven && this.speedCheatEnabled ? this.speedCheatTuning : null);
        v.step(FIXED_DT, v.controlsFromInput(sampled, driven));
      }

      if (this.ridingBusRemoteId) {
        // Passenger pose is synced once per render frame AFTER interpolateVisual(alpha)
      } else if (this.mode === 'foot') {
        if (this.crouchToggled) sampled.crouch = true;
        if (this.battleMode && this.player.transitionMode === 'none') {
          this.player.setAimPitch(THREE.MathUtils.clamp(0.18 - Math.sin(this.input.cameraPitch) * 0.9, -0.65, 0.65));
        }
        this.player.update(FIXED_DT, sampled, this.input.cameraYaw);
      } else {
        const av = this.activeVehicle;
        if (av) {
          this.player.steerInput = THREE.MathUtils.clamp(
            av.steerAngle / Math.max(0.01, av.definition.spec.maxSteer),
            -1,
            1,
          );
        }
        this.player.update(FIXED_DT, sampled, this.input.cameraYaw);
      }
      this.physics.step(FIXED_DT);
      this.physicsAccumulator -= FIXED_DT;
    }

    // Smooth render interpolation
    const alpha = this.physicsAccumulator / FIXED_DT;
    if (this.ridingBusRemoteId) {
      const busPose = this.mp.getRemoteMultiSeatPose(this.ridingBusRemoteId, this.ridingSeatIndex);
      if (!busPose) {
        this.ridingBusRemoteId = null;
        this.player.isSeated = false;
        this.player.setPhysicsEnabled(true);
        this.player.group.scale.setScalar(this.currentGiantScale);
        this.player.group.quaternion.set(0, 0, 0, 1);
      } else {
        const seatLocal = this._scratchVecA
          .set(busPose.seatLocal[0], busPose.seatLocal[1] - 0.44, busPose.seatLocal[2])
          .applyQuaternion(busPose.quat);
        this.player.group.position.set(
          busPose.pos.x + seatLocal.x,
          busPose.pos.y + seatLocal.y,
          busPose.pos.z + seatLocal.z,
        );
        this.player.yaw = busPose.yaw;
        this.player.group.quaternion.copy(busPose.quat);
        const tightSeat =
          busPose.vehicleId === 'rafale' || busPose.vehicleId === 'b2-bomber';
        this.player.group.scale.setScalar(tightSeat ? 0.58 : 0.62);
        this.player.playAnimation('Idle', frameDt);
      }
    } else {
      this.player.interpolateVisual(alpha);
      this.player.updateVisualAnimation(frameDt, this.input.cameraYaw);
    }
    const activeVehInterp = this.activeVehicle;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v === activeVehInterp || v.driveGroup.visible || Math.abs(v.speed) > 0.12) {
        v.interpolate(alpha);
      }
    }
    if (this.mode === 'driving' && this.activeVehicle) {
      this.driftMarks.update(this.activeVehicle);
      this.tireSplashes.update(frameDt, this.activeVehicle, this.wet.amount);
    } else {
      this.driftMarks.update(null);
      this.tireSplashes.update(frameDt, null, this.wet.amount);
    }

    // ---- Interaction prompt -------------------------------------------------
    const showDrivePrompt =
      this.mode === 'foot' && !this.ridingBusRemoteId && (nearVehicle !== null || nearBus !== null) && this.player.transitionMode === 'none';
    const showBusExit = Boolean(this.ridingBusRemoteId);
    this.interactPromptEl.hidden = !showDrivePrompt && !showBusExit;
    if (showBusExit) {
      const rp = this.ridingBusRemoteId
        ? this.mp.getRemoteMultiSeatPose(this.ridingBusRemoteId, this.ridingSeatIndex)
        : null;
      const isHeli = rp?.vehicleId.includes('helicopter') || rp?.vehicleId.includes('chopper');
      this.setInteractPrompt(isHeli ? 'Exit Helicopter' : 'Exit Bus');
    } else if (showDrivePrompt) {
      if (nearBus) {
        const isHeli = nearBus.vehicleId.includes('helicopter') || nearBus.vehicleId.includes('chopper');
        this.setInteractPrompt(
          nearBus.full
            ? `${isHeli ? 'Helicopter' : 'Bus'} Full (4/4)`
            : `Ride ${nearBus.name}'s ${isHeli ? 'Helicopter' : 'Bus'}`,
        );
      } else {
        this.setInteractPrompt(`Drive ${nearVehicle!.definition.prompt}`);
      }
    }

    // ---- HUD ---------------------------------------------------------------
    const av = this.activeVehicle;
    const ridingBusPose = this.ridingBusRemoteId
      ? this.mp.getRemoteMultiSeatPose(this.ridingBusRemoteId, this.ridingSeatIndex)
      : null;
    const speedMps =
      this.mode === 'driving' && av
        ? Math.abs(av.speed)
        : ridingBusPose
          ? Math.abs(ridingBusPose.speed)
          : this.player.speed;
    const kmh = Math.round(speedMps * 3.6);
    // Only touch the DOM when the displayed value actually changes — writing
    // identical textContent every frame forces needless layout invalidation.
    if (kmh !== this.hudSpeedCache) {
      this.hudSpeedCache = kmh;
      this.hudSpeedEl.textContent = String(kmh);
    }
    const modeText =
      this.battleMode && this.mode === 'foot'
        ? `BATTLE • AK-47${this.player.isCrouching ? ' • CROUCH' : ''}`
        : this.mode === 'driving' && av
          ? av.definition.id === 'rafale'
            ? 'RAFALE • CLICK/X MISSILE'
            : av.definition.id === 'b2-bomber'
              ? 'B-2 BOMBER • CLICK/X BOMB'
              : `DRIVING ${av.definition.name.toUpperCase()}`
          : ridingBusPose
            ? ridingBusPose.vehicleId.includes('helicopter') || ridingBusPose.vehicleId.includes('chopper')
              ? `HELI PASSENGER (${this.ridingSeatIndex}/3)`
              : 'BUS PASSENGER'
            : this.player.isSprinting
              ? 'SPRINTING'
              : 'ON FOOT';
    if (modeText !== this.hudModeCache) {
      this.hudModeCache = modeText;
      this.hudModeEl.textContent = modeText;
    }
    if (this.speedArcEl) {
      const maxKmh = this.speedCheatEnabled
        ? this.speedCheatTuning.maxSpeedMps * 3.6
        : av?.definition.id === 'bus' || av?.definition.id === 'bus-v2' || ridingBusPose
          ? 1000
          : 320;
      const ratio = Math.min(1, kmh / maxKmh);
      const arcOffset = String(202 * (1 - ratio));
      // Same-value guard: writing style every frame forces style recalc even
      // when the number did not change (parked, coasting at constant speed).
      if (arcOffset !== this.hudArcCache) {
        this.hudArcCache = arcOffset;
        this.speedArcEl.style.strokeDashoffset = arcOffset;
      }
    }
    if (this.hudGearEl) {
      const gearText =
        this.mode === 'driving' && av
          ? av.isAircraft
            ? `ALT ${Math.max(0, Math.round(av.group.position.y))}m`
            : String(av.physics.gear)
          : ridingBusPose
            ? ridingBusPose.speed < -0.5
              ? 'R'
              : 'D'
            : 'P';
      if (gearText !== this.hudGearCache) {
        this.hudGearCache = gearText;
        this.hudGearEl.textContent = gearText;
      }
    }
    if (this.touchDescendBtn) {
      this.touchDescendBtn.hidden = !(this.mode === 'driving' && av?.isAircraft);
    }
    if (this.hudNitroEl) {
      this.hudNitroEl.classList.toggle('active', Boolean(this.mode === 'driving' && av?.isBoosting));
    }
    if (this.hudRpmBarEl) {
      const rpmPct =
        this.mode === 'driving' && av ? Math.min(100, (av.physics.rpm / 7800) * 100) : 0;
      this.hudRpmBarEl.style.width = `${rpmPct}%`;
    }
    if (this.hudFuelWrapEl) {
      const showFuel = this.mode === 'driving' && Boolean(av);
      this.hudFuelWrapEl.hidden = !showFuel;
      if (showFuel && av) {
        const fuelRaw = (av as unknown as { fuel?: number }).fuel;
        const fuelVal = typeof fuelRaw === 'number' ? Math.max(0, Math.min(100, fuelRaw)) : 100;
        const fuelPct = Math.round(fuelVal);
        if (this.hudFuelBarEl) {
          this.hudFuelBarEl.style.width = `${fuelVal.toFixed(1)}%`;
        }
        if (this.hudFuelValEl) {
          this.hudFuelValEl.textContent = `${fuelPct}%`;
        }
        this.hudFuelWrapEl.classList.toggle('low', fuelVal < 20 && fuelVal >= 10);
        this.hudFuelWrapEl.classList.toggle('critical', fuelVal < 10);
        if (fuelVal < 15 && fuelVal > 0 && !this.lowFuelWarned) {
          this.lowFuelWarned = true;
          this.openRefuelPrompt();
        }
        if (fuelVal <= 0 && !this.outOfFuelWarned) {
          this.outOfFuelWarned = true;
          this.openRefuelPrompt();
        }
        if (fuelVal >= 20) {
          this.lowFuelWarned = false;
          this.outOfFuelWarned = false;
        }
        if (this.hudRefuelBtn) {
          this.hudRefuelBtn.hidden = fuelVal >= 98;
        }
      }
    }
    if (this.hudRefuelBtn && (this.mode !== 'driving' || !av)) {
      this.hudRefuelBtn.hidden = true;
      if (this.refuelPromptEl && !this.refuelPromptEl.hidden) this.refuelPromptEl.hidden = true;
    }
    if (this.hudRampBtn) {
      const nearC17 = this.findNearestC17(26) !== null;
      this.hudRampBtn.hidden = !nearC17;
    }
    this.syncC17CargoVehicles();

    if (this.hudToastTimer > 0) {
      this.hudToastTimer = Math.max(0, this.hudToastTimer - frameDt);
      if (this.hudToastTimer === 0 && this.hudToastEl) {
        this.hudToastEl.hidden = true;
      }
    }

    this.updateCrosshair(frameDt);
    this.fuelStationCooldown = Math.max(0, this.fuelStationCooldown - frameDt);
    const activeFocusPos =
      this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    this.behaviorScore.recordDrivingSample(
      this.mode === 'driving' && av ? av.group.position : null,
      av?.crashImpulse ?? 0,
    );
    const isAirborneAircraft = this.mode === 'driving' && Boolean(av?.isAircraft && av.group.position.y > 4);
    const throttleSim =
      this.drsScale < 0.9 ||
      activeFocusPos.y > 28 ||
      Math.hypot(activeFocusPos.x, activeFocusPos.z) > 260;

    this.aiTrafficAccum += frameDt;
    if (!throttleSim || this.aiTrafficAccum >= 0.033) {
      this.updateAITraffic(this.aiTrafficAccum);
      this.aiTrafficAccum = 0;
    }

    const remotePosList = this.mp.getRemoteMapPositions();
    const activeSpeed = this.mode === 'driving' && av ? av.speed : 0;
    (
      this.landmarks.update as (
        dt: number,
        focusPos?: THREE.Vector3,
        remotePositions?: Array<{ x: number; z: number; driving?: boolean }>,
        focusSpeed?: number,
      ) => void
    )(frameDt, activeFocusPos, remotePosList, activeSpeed);

    // Refuel & Repair Pads:
    // - Ground vehicles: Bharat Petroleum (56, 68)
    // - Aircraft: Airport Apron (162, 80, r=38m) & Helipads (58, 110), (-140, -140), (164, 140)
    if (this.mode === 'driving' && av) {
      const vx = av.group.position.x;
      const vy = av.group.position.y;
      const vz = av.group.position.z;
      const fuelRaw = (av as unknown as { fuel?: number }).fuel;
      const needsFuel = typeof fuelRaw === 'number' && fuelRaw < 99;
      const needsService = av.damageHits > 0 || av.isBurning || needsFuel;

      // Auto-refill anywhere when fuel hits empty:
      // Cars/SUVs/F1/Auto/Bulldozer: Petrol ₹100/L | Buses: Diesel ₹90/L | Aircraft: Jet Fuel ₹20,000/L
      if (typeof fuelRaw === 'number' && fuelRaw <= 0 && this.fuelStationCooldown <= 0) {
        const isBus =
          av.definition.id === 'bus' ||
          av.definition.id === 'bus-v2' ||
          av.definition.id === 'scania';
        const pricePerLitre = av.isAircraft ? 20000 : isBus ? 90 : 100;
        const tankLitres = av.isAircraft ? 25 : isBus ? 40 : 30;
        const fuelLabel = av.isAircraft ? 'Jet Fuel' : isBus ? 'Diesel' : 'Petrol';
        if (this.money >= pricePerLitre) {
          const litres = Math.min(tankLitres, Math.floor(this.money / pricePerLitre));
          const cost = litres * pricePerLitre;
          this.addMoney(-cost);
          (av as unknown as { fuel: number }).fuel = Math.min(100, (litres / tankLitres) * 100);
          this.fuelStationCooldown = 3;
          this.lowFuelWarned = false;
          this.outOfFuelWarned = false;
          this.showHudToast(
            `⛽ Auto-Refilled ${litres}L ${fuelLabel} @ ₹${pricePerLitre.toLocaleString('en-IN')}/L (-₹${cost.toLocaleString('en-IN')})`,
          );
        } else {
          this.fuelStationCooldown = 4;
          this.showHudToast(`⛔ Out of ${fuelLabel}! Need ₹${pricePerLitre.toLocaleString('en-IN')}/L`);
        }
      }

      if (
        !av.isAircraft &&
        Math.abs(vx - 56) < 9.5 &&
        Math.abs(vz - 68) < 9.5 &&
        vy < 3.5
      ) {
        if (needsService || this.fuelStationCooldown <= 0) {
          if (this.money < 100) {
            this.showHudToast('⛔ NEED ₹100 FOR FUEL — destroy things to earn cash!');
          } else {
            this.addMoney(-100);
            (av as unknown as { refuel?: () => void }).refuel?.();
            av.setDamageLevel(0);
            this.mp.sendCarDamage(this.activeIndex, 0);
            this.fuelStationCooldown = 6;
            this.lowFuelWarned = false;
            this.outOfFuelWarned = false;
            this.showHudToast('⛽ Refueled & Repaired — ₹100 paid');
            this.sound.playHorn('car');
          }
        }
      } else if (av.isAircraft && Math.abs(av.speed) < 10) {
        const atApron = vx >= 150 && vx <= 190 && vz >= 18 && vz <= 180 && vy < 5.5;
        const atHelipad =
          (Math.hypot(vx - 58, vz - 110) < 12 && vy < 6) ||
          (Math.hypot(vx - -140, vz - -140) < 12 && vy > 32 && vy < 42) ||
          (Math.hypot(vx - 168, vz - 212) < 34 && vy < 6);
        if ((atApron || atHelipad) && (needsService || this.fuelStationCooldown <= 0)) {
          (av as unknown as { refuel?: () => void }).refuel?.();
          av.setDamageLevel(0);
          this.mp.sendCarDamage(this.activeIndex, 0);
          this.fuelStationCooldown = 6;
          this.lowFuelWarned = false;
          this.outOfFuelWarned = false;
          this.showHudToast(
            atApron ? '⛽ Refueled & Repaired at Airport Apron!' : '⛽ Refueled & Repaired at Helipad!',
          );
        }
      }
    }

    // ---- FASTag toll: the boom stays CLOSED for a 10 s wait at the gate -----
    // Once the nearest lane raises, the ₹50 toll is deducted for that pass.
    // Slamming a closed gate at over 90 km/h breaks it open instead: ₹500
    // fine, wanted heat, and progress on the Barrier Breaker contract.
    if (this.tollChargeCooldown > 0) this.tollChargeCooldown = Math.max(0, this.tollChargeCooldown - frameDt);
    if (this.mode === 'driving' && av && this.tollChargeCooldown <= 0) {
      for (const tp of this.landmarks.tollPositions) {
        if (Math.abs(av.group.position.x - tp.x) < 12 && Math.abs(av.group.position.z - tp.z) < 13) {
          const laneOpen = this.landmarks.isTollLaneOpen(av.group.position.x, av.group.position.z);
          if (!laneOpen && Math.abs(av.speed) > 25) {
            this.landmarks.smashTollBarrier(av.group.position.x, av.group.position.z);
            this.tollChargeCooldown = 20;
            this.addMoney(-500);
            this.gta.reportCrash(0.85);
            this.missions.onBarrierSmash();
            this.showHudToast('💥 BARRIER SMASHED — ₹500 fine!', 3);
            this.sound.playCrash(0.9, 'metal');
          } else if (laneOpen) {
            this.tollChargeCooldown = 20;
            this.addMoney(-50);
            this.showHudToast('🛣️ FASTAG TOLL — ₹50 paid (gate opened after wait)', 3);
            this.sound.playHorn('car');
          }
          // gate still closed & slow: waiting out the 10 s — no charge yet
          break;
        }
      }
    }

    // Battle Royale Match Update (Dropship, Skydiving, Safe Zone, Loot, Bots)
    this.gameState.bindHud(document.getElementById('hud'));
    this.gameState.setPhase('playing');
    this.br.update(frameDt, sampled, this.player.group.position, this.input.cameraYaw, this.mode === 'driving');
    this.gameState.setContext(
      this.ridingBusRemoteId
        ? 'passenger'
        : this.mode === 'driving'
          ? this.activeVehicle?.isAircraft
            ? 'aircraft'
            : 'vehicle'
          : this.battleMode
            ? 'combat'
            : 'foot',
    );
    this.gameState.setMode(this.br.phase === 'playing' || this.br.phase === 'dropship' || this.br.phase === 'skydiving' ? 'br' : 'freeroam');
    if (this.combat.activeSlot !== this.appliedWeaponSlot) {
      this.applyBattleWeaponVisual(this.combat.activeSlot);
    }
    const isRoomHost = this.mp.isRoomHost;
    this.combat.update(frameDt, this.player.group.position, this.mode === 'foot', this.battleMode, isRoomHost);
    if (isRoomHost) {
      this.botSyncTimer += frameDt;
      if (this.botSyncTimer >= 0.1) {
        this.botSyncTimer %= 0.1;
        this.mp.sendBotStates(this.combat.getBotStates());
      }
    }
    if (this.br.phase === 'dropship' || this.br.phase === 'skydiving') {
      if (this.mode === 'driving') this.beginExit();
      this.player.teleport(this.br.skyPos.x, this.br.skyPos.y, this.br.skyPos.z);
    }
    if (this.br.phase === 'playing' && this.mode === 'driving' && av) {
      const botKills = this.br.checkBotVehicleImpact(av.group.position, av.speed);
      if (botKills > 0) this.sound.playCrash(0.75, 'soft');
    }
    this.updateBrHud();

    // Out-of-map fallback: keep players & vehicles inside the playable world,
    // 2km runway corridor, and Yas Marina F1 Circuit (z = -440..-860),
    // while allowing aircraft to fly up to 500m altitude.
    const inRunwayCorridor =
      activeFocusPos.x >= 115 && activeFocusPos.x <= 155 && activeFocusPos.z > 460 && activeFocusPos.z <= 2050;
    const inYasMarinaZone =
      Math.abs(activeFocusPos.x) <= 230 && activeFocusPos.z >= -860 && activeFocusPos.z < -440;
    const inClockTowerZone =
      activeFocusPos.x >= -960 && activeFocusPos.x < -440 && Math.abs(activeFocusPos.z) <= 280;
    const outOfMap =
      this.br.phase !== 'dropship' &&
      this.br.phase !== 'skydiving' &&
      (isAirborneAircraft
        ? (activeFocusPos.x > 520 || (activeFocusPos.x < -520 && !inClockTowerZone)) ||
          activeFocusPos.z < -920 ||
          activeFocusPos.z > 2050 ||
          activeFocusPos.y < -4 ||
          activeFocusPos.y > 530
        : (activeFocusPos.x > 460 && !inYasMarinaZone) ||
          (activeFocusPos.x < -460 && !inYasMarinaZone && !inClockTowerZone) ||
          (activeFocusPos.z < -460 && !inYasMarinaZone) ||
          (activeFocusPos.z > 460 && !inRunwayCorridor) ||
          activeFocusPos.y < -4 ||
          activeFocusPos.y > 530);
    if (outOfMap && !this.ridingBusRemoteId) {
      if (this.mode === 'driving' && av) {
        av.stopImmediate();
        const nearRunway = av.isAircraft || (activeFocusPos.z > 335 && activeFocusPos.x >= 100 && activeFocusPos.x <= 175);
        if (nearRunway) {
          av.teleport(135, 1.4, 60, 0);
        } else {
          av.teleport(0, 1.2, 14, 0);
        }
        av.stopImmediate();
      } else {
        this.player.teleport(0, 0.5, 14);
      }
      this.showHudToast('Returned to playable map');
    }
    this.skyAtmosphere.update(frameDt);
    this.updateSlapEffects(frameDt);
    this.updateDebris(frameDt);
    this.updateGrenades(frameDt, Boolean(sampled.grenadeHeld && this.mode === 'foot'), activeFocusPos);
    this.updateMissiles(frameDt);
    this.monsoon.update(frameDt, activeFocusPos);
    this.wet.update(frameDt);
    this.clouds.update(frameDt);
    this.updateGiantPower(frameDt, activeFocusPos);
    this.crowdAccum += frameDt;
    if (!throttleSim || this.crowdAccum >= 0.033) {
      this.crowd.update(this.crowdAccum, activeFocusPos, Boolean(sampled.hornPressed));
      this.crowdAccum = 0;
    }

    // ---- Bulldozer Demolition, Car Crushing & Ram Mandir Protection --------
    if (this.mode === 'driving' && av && av.definition.id === 'bulldozer') {
      const fwdX = Math.sin(av.yaw);
      const fwdZ = Math.cos(av.yaw);
      const bladeX = av.group.position.x + fwdX * 3.0;
      const bladeZ = av.group.position.z + fwdZ * 3.0;

      // Ram Mandir is protected: each offense shows a warning; the 10th bans for 10s.
      const rm = this.world.ramMandirBounds;
      if (Math.hypot(bladeX - rm.cx, bladeZ - rm.cz) < rm.radius + 2.6) {
        this.warnRamMandir('Do not destroy or deform it.');
        return;
      }

      // Demolish reach: the blade point OR the dozer's body counts, with a
      // generous margin — works on elevated/below-grade structures too (the
      // check is horizontal, so height never blocks a demolition).
      const bodyX = av.group.position.x;
      const bodyZ = av.group.position.z;
      const reach = (d: { cx: number; cz: number; radius: number }): boolean =>
        Math.hypot(bladeX - d.cx, bladeZ - d.cz) < d.radius + 3.4 ||
        Math.hypot(bodyX - d.cx, bodyZ - d.cz) < d.radius + 2.6;

      for (const d of this.world.destructibles) {
        if (d.destroyed) continue;
        if (reach(d)) {
          this.demolishStructure(d.id, true);
        }
      }
      for (const d of this.landmarks.destructibles) {
        if (d.destroyed) continue;
        if (reach(d)) {
          this.demolishStructure(d.id, true);
        }
      }

      // Bulldozer crushes & launches other cars in front of its blade
      for (let vi = 0; vi < this.vehicles.length; vi++) {
        if (vi === this.activeIndex) continue;
        const other = this.vehicles[vi];
        if (!other.group.visible) continue;
        const dist = Math.hypot(bladeX - other.group.position.x, bladeZ - other.group.position.z);
        if (dist < 3.6) {
          if (!other.isBurning) {
            other.applyExplosionDamage(2);
            this.mp.sendCarDamage(vi, other.damageHits);
          }
          const m = other.definition.spec.mass;
          other.physics.body.applyImpulse({ x: fwdX * m * 6.5, y: m * 3.2, z: fwdZ * m * 6.5 }, true);
          this.sound.playCrash(0.85, 'metal');
        }
      }

      const bladePos = this._scratchVecA.set(bladeX, av.group.position.y, bladeZ);
      const fwdDir = this._scratchVecB.set(fwdX, 0, fwdZ);
      const hitPos = this._scratchVecC.set(0, 0, 0);
      if (this.crowd.slapNearest(bladePos, fwdDir, hitPos, 3.1)) {
        this.sound.playCrash(0.95, 'soft');
        this.spawnSlapEffect(hitPos);
        this.gta.triggerBloodFlash('BULLDOZER CRUSH!');
      }
      const remoteVictim = this.mp.findNearestRemotePlayer(bladePos, fwdDir);
      if (remoteVictim) {
        this.mp.sendSlap(remoteVictim.id, `${this.playerName}'s Bulldozer`, fwdX, fwdZ);
        this.sound.playCrash(0.95, 'soft');
        this.spawnSlapEffect(remoteVictim.hitPos);
        this.gta.triggerBloodFlash(`CRUSHED ${remoteVictim.name.toUpperCase()}!`);
      }
    }

    // ---- Vehicle -> pedestrian collisions ---------------------------------
    this.resolvePedestrianHits();

    // ---- Player Vehicle / Bulldozer -> AI Traffic Crash Physics -----------
    if (this.mode === 'driving' && av && av.group.position.y < 3.0) {
      const hitRadius = av.definition.spec.half[0] + 1.2;
      const isBulldozer = av.definition.id === 'bulldozer';
      const playerSpeed = Math.abs(av.speed);
      for (const ai of this.aiTraffic) {
        if (ai.knockTimer > 0) continue;
        const dx = ai.mesh.group.position.x - av.group.position.x;
        const dz = ai.mesh.group.position.z - av.group.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist < hitRadius && dist > 0.001) {
          const nx = dx / dist;
          const nz = dz / dist;
          const impact = Math.max(8, playerSpeed + ai.speed * 0.5);
          ai.knockTimer = 2.4;
          ai.vx = nx * (isBulldozer ? 26 : Math.min(24, impact * 0.85));
          ai.vy = isBulldozer ? 10.5 : Math.min(7.5, 2.5 + impact * 0.22);
          ai.vz = nz * (isBulldozer ? 26 : Math.min(24, impact * 0.85));
          ai.vYaw = (Math.random() > 0.5 ? 1 : -1) * (6 + Math.random() * 6);

          if (!isBulldozer) {
            const m = av.definition.spec.mass;
            const bounce = Math.min(6.5, impact * 0.28);
            av.physics.body.applyImpulse({ x: -nx * m * bounce, y: m * 0.4, z: -nz * m * bounce }, true);
            if (impact > 20 && !av.isBurning) {
              av.applyExplosionDamage(1);
              this.mp.sendCarDamage(this.activeIndex, av.damageHits);
            }
          } else {
            this.gta.triggerBloodFlash('BULLDOZER TRAFFIC CRUSH!');
          }

          const intensity = Math.min(1, impact / 22);
          this.sound.playCrash(Math.max(0.45, intensity), 'metal');
          this.gta.reportCrash(Math.max(0.35, intensity * 0.85));
          this.spawnSlapEffect(ai.mesh.group.position);
        }
      }
    }

    // Check if an AI vehicle strikes the player on foot -> instant WASTED!
    if (this.mode === 'foot' && this.wastedTimer === 0 && this.player.transitionMode === 'none' && this.giantTimer === 0) {
      for (const ai of this.aiTraffic) {
        if (ai.knockTimer > 0) continue;
        if (this.player.group.position.distanceTo(ai.mesh.group.position) < 1.65) {
          this.wastedTimer = 2.4;
          this.sound.playCrash(1.0, 'soft');
          this.gta.triggerBloodFlash('TRAFFIC IMPACT!');
          this.gta.triggerWasted();
          break;
        }
      }
    }

    // Moving Indian Express Train strikes players on foot and damages/launches vehicles on the tracks
    const train = this.landmarks.getExpressTrainPose();
    if (Math.abs(train.speedZ) > 0.5) {
      if (this.mode === 'foot' && this.wastedTimer === 0 && this.player.transitionMode === 'none' && this.giantTimer === 0) {
        const pp = this.player.group.position;
        if (
          pp.y < 4.5 &&
          Math.abs(pp.x - train.x) < train.halfW + 0.55 &&
          Math.abs(pp.z - train.z) < train.halfL + 0.55
        ) {
          this.wastedTimer = 2.4;
          this.sound.playCrash(1.0, 'metal');
          this.gta.triggerBloodFlash('STRUCK BY EXPRESS TRAIN!');
          this.gta.triggerWasted();
        }
      }
      for (const v of this.vehicles) {
        if (v.group.position.y > 4.5) continue;
        if (
          Math.abs(v.group.position.x - train.x) < train.halfW + v.halfWidth &&
          Math.abs(v.group.position.z - train.z) < train.halfL + v.halfLength
        ) {
          const pushSign = v.group.position.x >= train.x ? 1 : -1;
          const imp = v.mass * 18;
          v.physics.body.applyImpulse(
            { x: pushSign * imp, y: v.mass * 4.5, z: Math.sign(train.speedZ) * imp * 0.65 },
            true,
          );
          if (v.damageHits < 4) {
            v.setDamageLevel(v.damageHits + 2);
            this.sound.playCrash(1.0, 'metal');
            if (v === av) this.gta.reportCrash(1.0);
          }
        }
      }
    }

    this.gta.update(
      frameDt,
      activeFocusPos,
      speedMps,
      this.mode === 'driving',
      Boolean(sampled.hornPressed),
      Boolean(sampled.radioPressed),
    );

    // ---- Missions / wanted / stunt combo + Yas Marina time-trial -----------
    {
      let c17Pose: { x: number; y: number; z: number; speed: number } | null = null;
      for (const v of this.vehicles) {
        if (v.definition.id === 'c17-globemaster') {
          c17Pose = {
            x: v.group.position.x,
            y: v.group.position.y,
            z: v.group.position.z,
            speed: Math.abs(v.speed),
          };
          break;
        }
      }
      const driving = this.mode === 'driving' && av !== null;
      this.missions.update({
        dt: frameDt,
        playerPos: activeFocusPos,
        driving,
        vehicleSpeed: driving ? Math.abs(av!.speed) : 0,
        drifting: Boolean(driving && av && !av.isAircraft && av.isSliding && Math.abs(av.speed) > 6),
        wantedLevel: this.gta.wantedLevel,
        wasted: this.wastedTimer > 0,
        c17: c17Pose,
        cargoCount: this.c17CargoVehicles.size,
        aircraft: Boolean(av?.isAircraft),
      });
      this.yasRace.update(frameDt, activeFocusPos, driving, this.camera.position);
    }

    this.updateHeadlight();
    this.minimapAccum += frameDt;
    if (this.minimapAccum >= 0.066) {
      this.minimapAccum = 0;
      this.updateMinimap();
      if (this.bigMapOpen) this.renderBigMap();
    }

    // Suspension thud on touchdown. Deliberately not routed through
    // reportCrash(): landing a jump is not an accident, and a hard one already
    // costs speed through the springs.
    if (av?.justLanded && av.landingImpact > 0.12) {
      this.sound.playCrash(av.landingImpact * 0.55, 'soft');
    }
    // Stunt combo: bank real jumps (air time captured at touchdown).
    if (av?.justLanded && !av.isAircraft) {
      this.missions.onJump(av.lastJumpAirTime);
    }

    // Web Audio engine RPM & material-specific crash sound
    const activeCrash = av ? av.crashImpulse : 0;
    if (activeCrash > 0.35) {
      const matType = Math.abs(activeFocusPos.x) < 14 && activeFocusPos.z < -20 ? 'stone' : 'metal';
      this.sound.playCrash(activeCrash, matType);
      this.gta.reportCrash(activeCrash);
      // A hard hit ends (and banks) any running stunt combo.
      if (activeCrash > 0.6) this.missions.onCrash();
    }
    const driveProfile = av?.isAircraft ? null : engineProfileFor(av);
    this.sound.updateEngine(
      this.mode === 'driving' && av && driveProfile
        ? {
            profile: driveProfile,
            dt: frameDt,
            speedMps: av.speed,
            throttle: sampled.forward ? 1 : 0,
            boosting: av.isBoosting,
            lateralSpeed: av.physics.lateralSpeed,
            grounded: av.physics.groundedFraction > 0.1,
            pitchScale:
              av.definition.id === 'bulldozer'
                ? 0.72
                : av.definition.id.startsWith('f1-')
                  ? 1.0
                  : av.definition.id === 'supercar'
                    ? 1.32
                    : av.definition.id === 'scania'
                      ? 0.92
                      : 1.0,
          }
        : null,
    );
    const airVel = av ? av.physics.body.linvel() : null;
    const airTotalSpeed = airVel ? Math.hypot(airVel.x, airVel.y, airVel.z) : 0;
    const airLoad = sampled.forward || sampled.jump || sampled.backward ? 1 : 0;
    this.sound.updateAircraftSound(
      this.mode === 'driving' && av?.definition.spec.flightMode
        ? av.definition.spec.flightMode
        : null,
      airTotalSpeed,
      airLoad,
      Boolean(av?.isBoosting),
      av?.rotorSpeed ?? 0,
    );

    // Auto-align camera smoothly behind movement when not dragging mouse
    this.autoAlignCamera(frameDt, speedMps);
    this.updateCamera(frameDt);
    this.updateShadowCenter();

    // Auto-recover if the car ends up on its roof.
    if (this.mode === 'driving' && av) {
      if (av.isFlipped) {
        this.flipTimer += frameDt;
        if (this.flipTimer > 2.2) {
          av.recover();
          this.flipTimer = 0;
        }
      } else {
        this.flipTimer = 0;
      }
    }

    const worldPlayerPos = this._worldPlayerPos;
    this.player.group.getWorldPosition(worldPlayerPos);
    const linearVelocity = av?.physics.body.linvel();
    const angularVelocity = av?.physics.body.angvel();
    const netPayload: Parameters<MultiplayerClient['broadcastState']>[0] & {
      rqx?: number;
      rqy?: number;
      rqz?: number;
      rqw?: number;
    } = {
      name: this.playerName,
      mode: this.mode,
      px: worldPlayerPos.x,
      py: worldPlayerPos.y,
      pz: worldPlayerPos.z,
      yaw: this.player.yaw,
      speed: speedMps,
      vx: linearVelocity?.x ?? Math.sin(this.player.yaw) * this.player.speed,
      vy: linearVelocity?.y ?? this.player.velocityY,
      vz: linearVelocity?.z ?? Math.cos(this.player.yaw) * this.player.speed,
      yawRate: angularVelocity?.y ?? 0,
      rx: av ? av.group.position.x : worldPlayerPos.x,
      ry: av ? av.group.position.y : worldPlayerPos.y,
      rz: av ? av.group.position.z : worldPlayerPos.z,
      ryaw: av ? av.yaw : this.player.yaw,
      rsteer: av ? av.steerAngle : 0,
      vehicleId: av ? av.definition.id : undefined,
      vehicleColor: av ? av.color : undefined,
      vehicleSpawnIndex: this.activeIndex >= 0 ? this.activeIndex : undefined,
      ridingVehiclePeerId: this.ridingBusRemoteId ?? undefined,
      ridingSeatIndex: this.ridingBusRemoteId ? this.ridingSeatIndex : undefined,
      headlightMode: this.mode === 'driving' ? this.headlightMode : 0,
      braking: av ? av.isBraking : false,
      reversing: av ? av.physics.isReversing : false,
      giantScale: this.currentGiantScale,
      crouching: this.mode === 'foot' && this.player.isCrouching,
      battle: this.battleMode && this.mode === 'foot',
    };
    if (av) {
      netPayload.rqx = av.group.quaternion.x;
      netPayload.rqy = av.group.quaternion.y;
      netPayload.rqz = av.group.quaternion.z;
      netPayload.rqw = av.group.quaternion.w;
    }
    this.mp.broadcastState(netPayload);

    // Parked-pose handoff for peer-driven vehicles. While a peer drives a
    // slot we hide our local copy; through their enter/exit animation we ride
    // along with their authoritative state pose; the frame the claim clears
    // (exit done, knockout, disconnect) the copy is restored at that final
    // pose. Without this a landed helicopter vanished and its heliport spawn
    // reappeared instead of the machine your friend actually parked.
    this.mp.getVehicleClaims(this.peerVehicleClaims);
    const claimFollowAlpha = 1 - Math.exp(-30 * frameDt);
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const claim = this.peerVehicleClaims.get(i);
      if (claim) {
        let pk = this.pendingParkPose.get(i);
        if (!pk) {
          pk = { x: 0, y: 0, z: 0, yaw: 0 };
          this.pendingParkPose.set(i, pk);
        }
        pk.x = claim.x;
        pk.y = claim.y;
        pk.z = claim.z;
        pk.yaw = claim.yaw;
      }
      if (i === this.activeIndex) continue;

      if (claim?.driving) {
        if (v.group.visible) {
          v.group.visible = false;
          v.physics.body.setEnabled(false);
        }
      } else if (claim) {
        // Mid enter/exit animation: the copy is visible and follows the
        // peer's pose, smoothed from packet rate up to frame rate so the
        // settle after a hard landing does not step at 9Hz.
        if (!v.group.visible) {
          v.group.visible = true;
          v.physics.body.setEnabled(true);
        }
        const p = v.group.position;
        const errX = claim.x - p.x;
        const errY = claim.y - p.y;
        const errZ = claim.z - p.z;
        let dy = claim.yaw - v.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        // Dead-band: a stationary claim costs nothing — no body writes, no
        // per-frame teleport allocations until the peer's pose actually moves.
        if (Math.abs(errX) + Math.abs(errY) + Math.abs(errZ) > 0.004 || Math.abs(dy) > 0.003) {
          v.teleport(
            p.x + errX * claimFollowAlpha,
            p.y + errY * claimFollowAlpha,
            p.z + errZ * claimFollowAlpha,
            v.yaw + dy * claimFollowAlpha,
          );
        }
      } else if (!v.group.visible) {
        // Claim gone (peer let go or left): restore where they left it.
        const park = this.pendingParkPose.get(i);
        if (park) v.teleport(park.x, park.y, park.z, park.yaw);
        v.group.visible = true;
        v.physics.body.setEnabled(true);
      }
      if (!claim) this.pendingParkPose.delete(i);
    }

    // Distance + behind-camera LOD culling for parked high-poly vehicles & aircraft
    // (cuts Motor Plaza draw calls/tris ~75% without reducing quality of visible cars)
    const camPos = this.camera.position;
    const ce = this.camera.matrixWorld.elements;
    let fwdX = -ce[8];
    let fwdZ = -ce[10];
    const fwdLen = Math.hypot(fwdX, fwdZ);
    if (fwdLen > 1e-4) {
      fwdX /= fwdLen;
      fwdZ /= fwdLen;
    }
    const vehCullSq = 28 * 28;
    const vehMidLodSq = 80 * 80;
    const vehProxyMaxSq = 240 * 240;
    const airCullSq = 260 * 260;
    const airProxyMaxSq = 650 * 650;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.group.visible) continue;
      if (v === av || v.isBurning || Math.abs(v.speed) > 0.5 || (v.isAircraft && v.isAirborne)) {
        if (!v.driveGroup.visible) v.driveGroup.visible = true;
        if (v.midLod.visible) v.midLod.visible = false;
        if (v.lodProxy.visible) v.lodProxy.visible = false;
        continue;
      }
      const dx = v.group.position.x - camPos.x;
      const dz = v.group.position.z - camPos.z;
      const distSq = dx * dx + dz * dz;
      const maxSq = v.isAircraft ? airCullSq : vehCullSq;
      const midLodMaxSq = v.isAircraft ? maxSq : vehMidLodSq;
      const proxyMaxSq = v.isAircraft ? airProxyMaxSq : vehProxyMaxSq;
      let behind = false;
      const minBehindSq = v.isAircraft ? 32 * 32 : 20 * 20;
      if (distSq > minBehindSq) {
        const dot = dx * fwdX + dz * fwdZ;
        if (dot < 0 && dot * dot > (v.isAircraft ? 0.12 : 0.04) * distSq) {
          behind = true;
        }
      }
      const showFull = !behind && distSq < maxSq;
      const showMid = !v.isAircraft && !behind && !showFull && distSq < midLodMaxSq;
      const showProxy = !behind && !showFull && !showMid && distSq < proxyMaxSq;
      if (v.driveGroup.visible !== showFull) v.driveGroup.visible = showFull;
      if (v.midLod.visible !== showMid) v.midLod.visible = showMid;
      if (v.lodProxy.visible !== showProxy) v.lodProxy.visible = showProxy;
    }

    // Skip GPU render when browser tab is hidden (0% background GPU load)
    if (document.hidden) return;

    // 2D Spatial Hash Cell Visibility Culling (culls distant props/trees/houses)
    this.updateSpatialCulling(camPos.x, camPos.z, isAirborneAircraft);
    this.world.yasMarinaGroup.visible = camPos.z < -120 || isAirborneAircraft;

    // Throttle shadow map updates to every 3rd frame (~20Hz) to keep GPU cool & responsive.
    if (this.shadowFrameCounter++ % 3 === 0) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    // Speed-driven smear and lens vignette, then the post chain itself (or the
    // plain forward render when post-processing is switched off).
    this.postfx.updateSpeedFx(speedMps / 45);
    this.postfx.render(frameDt);
  };

  private buildSpatialCullingIndex(): void {
    this.spatialCells.clear();
    this.allDestructibles = [...this.world.destructibles, ...this.landmarks.destructibles];
    for (const d of this.allDestructibles) {
      const cx = Math.floor(d.cx / 64);
      const cz = Math.floor(d.cz / 64);
      const key = `${cx},${cz}`;
      let list = this.spatialCells.get(key);
      if (!list) {
        list = [];
        this.spatialCells.set(key, list);
      }
      list.push(d);
    }
  }

  private updateSpatialCulling(px: number, pz: number, airborne: boolean): void {
    const cx = Math.floor(px / 64);
    const cz = Math.floor(pz / 64);
    const key = `${cx},${cz}`;
    if (key === this.lastSpatialCellKey && airborne === this.lastSpatialAirborne) return;
    this.lastSpatialCellKey = key;
    this.lastSpatialAirborne = airborne;

    const smallDistSq = (airborne ? 400 : 280) ** 2;
    const largeDistSq = (airborne ? 580 : 420) ** 2;
    for (let i = 0; i < this.allDestructibles.length; i++) {
      const d = this.allDestructibles[i];
      if (d.destroyed) continue;
      const dx = d.cx - px;
      const dz = d.cz - pz;
      const maxSq = d.radius >= 16 ? largeDistSq : smallDistSq;
      const vis = dx * dx + dz * dz <= maxSq;
      if (d.mesh.visible !== vis) d.mesh.visible = vis;
    }
  }

  /**
   * Find the closest drivable vehicle by distance to the driver's door.
   * Measuring to the door rather than the body centre means a long bus does
   * not "win" just because its middle is near you.
   */
  private findNearestVehicle(): { vehicle: Vehicle; dist: number } | null {
    let best: Vehicle | null = null;
    let bestDist = Infinity;
    const from = this.player.group.position;
    for (const v of this.vehicles) {
      // Hidden copies are being driven by a peer right now — offering their
      // door would let two players drive the same slot from two machines.
      if (!v.group.visible) continue;
      // Distance to the vehicle's footprint, not to one fixed point. The old
      // test measured to a spot beside the middle of the body, so on a long
      // vehicle you could stand at its front door and still be "too far".
      const dx = from.x - v.group.position.x;
      const dz = from.z - v.group.position.z;
      const cos = Math.cos(v.yaw);
      const sin = Math.sin(v.yaw);
      const localX = dx * cos - dz * sin;
      const localZ = dx * sin + dz * cos;
      const offX = Math.max(0, Math.abs(localX) - v.halfWidth);
      const offZ = Math.max(0, Math.abs(localZ) - v.halfLength);
      const dist = Math.hypot(offX, offZ);
      if (dist < bestDist) {
        bestDist = dist;
        best = v;
      }
    }
    return best ? { vehicle: best, dist: bestDist } : null;
  }

  /** Test every vehicle footprint against the crowd and pay the momentum cost. */
  private resolvePedestrianHits(): void {
    // Pooled probes: the old version allocated ~17+ objects and a fresh array
    // every frame (plus a Vector3 for the train), which is steady GC pressure
    // for data that is rebuilt identically 60 times a second.
    const probes = this.probeList;
    const pool = this.probePool;
    probes.length = 0;
    let poolIdx = 0;
    const next = (): VehicleProbe => {
      let p = pool[poolIdx];
      if (!p) {
        p = {
          pos: this.trainProbePos,
          yaw: 0,
          halfWidth: 0,
          halfLength: 0,
          speed: 0,
          mass: 0,
          speedLoss: 0,
        };
        pool[poolIdx] = p;
      }
      poolIdx++;
      probes.push(p);
      return p;
    };

    for (const v of this.vehicles) {
      const p = next();
      p.pos = v.group.position;
      p.yaw = v.yaw;
      p.halfWidth = v.halfWidth;
      p.halfLength = v.halfLength;
      p.speed = v.speed;
      p.mass = v.mass;
      p.speedLoss = 0;
    }

    const vehicleCount = probes.length;
    for (const ai of this.aiTraffic) {
      const p = next();
      p.pos = ai.mesh.group.position;
      p.yaw = ai.mesh.yaw;
      p.halfWidth = 0.85;
      p.halfLength = 1.9;
      p.speed = ai.speed;
      p.mass = 1300;
      p.speedLoss = 0;
    }
    const train = this.landmarks.getExpressTrainPose();
    if (Math.abs(train.speedZ) > 0.5) {
      const p = next();
      this.trainProbePos.set(train.x, 0.8, train.z);
      p.pos = this.trainProbePos;
      p.yaw = 0;
      p.halfWidth = train.halfW;
      p.halfLength = train.halfL;
      p.speed = train.speedZ;
      p.mass = 180000;
      p.speedLoss = 0;
    }

    const hits = this.crowd.checkVehicleHits(probes);
    if (hits === 0) return;

    // The first `vehicleCount` probes map 1:1 onto the real vehicles.
    for (let i = 0; i < vehicleCount; i++) {
      if (probes[i].speedLoss > 0) {
        this.vehicles[i].loseSpeed(probes[i].speedLoss);
        this.vehicles[i].physics.applyPedestrianBump();
      }
    }
    this.sound.playCrash(0.75, 'soft');
    this.gta.triggerBloodFlash('PEDESTRIAN IMPACT!');
    this.gta.reportCrash(0.9 * hits);
  }

  private spawnSlapEffect(pos: THREE.Vector3): void {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.28, 20),
      new THREE.MeshBasicMaterial({
        color: 0xffb703,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
      }),
    );
    ring.position.copy(pos);
    ring.lookAt(this.camera.position);
    this.scene.add(ring);
    this.slapEffects.push({ ring, age: 0 });
  }

  private loadBattleWeapon(): void {
    // MaleCharacter owns the cached per-slot GLB groups. Keeping the loader
    // there avoids clearing the active model whenever the slot changes.
    this.customWeaponSystem = new CustomWeaponSystem(
      this.gameBackend,
      this.playerName,
      () => (this.combat ? this.combat.activeWeapon.id : 'm416'),
      () => this.player.getActiveWeaponVisual(),
      (creatorName) => this.updateCustomWeaponCredit(creatorName),
      (message) => this.showHudToast(message, 3),
    );
    this.player.onWeaponSlotLoaded = (slot, root) => {
      this.customWeaponSystem.applyForSlot(slot, root);
      this.updateCustomWeaponCredit(this.customWeaponSystem.getCreatorFor(slot));
    };
    this.auctionClient = new AuctionClient(
      this.gameBackend,
      this.playerName,
      (message) => this.showHudToast(message, 3),
    );
    this.player.setWeaponSlot('m416');
    this.player.setBattleMode(this.battleMode);
  }

  private applyBattleWeaponVisual(slot: number): void {
    const weaponBySlot: Record<number, 'm416' | 'mp5' | 'awm' | 'pan'> = {
      1: 'm416',
      2: 'mp5',
      3: 'awm',
      4: 'pan',
    };
    const weapon = weaponBySlot[slot] ?? this.combat.activeWeapon.id;
    this.appliedWeaponSlot = slot as 1 | 2 | 3 | 4;
    this.player.setWeaponSlot(weapon);
    this.player.setBattleMode(this.battleMode);
    const root = this.player.getActiveWeaponVisual();
    if (root) this.customWeaponSystem.applyForSlot(weapon, root);
    this.updateCustomWeaponCredit(this.customWeaponSystem.getCreatorFor(weapon));
    this.combat.setCustomWeaponDamageMultiplier(this.customWeaponSystem.getDamageMultiplier(weapon));
  }

  private updateCustomWeaponCredit(creatorName: string | null): void {
    let credit = document.getElementById('custom-weapon-credit');
    if (!creatorName) {
      credit?.remove();
      return;
    }
    if (!credit) {
      credit = document.createElement('div');
      credit.id = 'custom-weapon-credit';
      credit.style.cssText =
        'position:fixed;left:50%;bottom:112px;transform:translateX(-50%);z-index:1100;padding:5px 10px;border-radius:8px;background:#0f172acc;color:#fde68a;font:700 12px system-ui,sans-serif;pointer-events:none';
      document.body.appendChild(credit);
    }
    credit.textContent = `Designed by ${creatorName}`;
  }

  private fireBattleShot(): void {
    this.sound.unlock();
    this.sound.playGunshot({ weapon: this.combat.activeWeapon.id });
    this.player.triggerFire();

    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    const yaw = Math.atan2(camDir.x, camDir.z);
    this.player.yaw = yaw;
    this.player.setAimPitch(camDir.y);

    const muzzlePos = this.player.group.position
      .clone()
      .add(new THREE.Vector3(Math.sin(yaw) * 0.65, this.player.isCrouching ? 0.92 : 1.38, Math.cos(yaw) * 0.65));

    const brSpec = this.br.phase === 'playing' ? this.br.getWeaponSpec() : null;
    const combatSpec = this.combat.activeWeapon;
    const shotRange = brSpec ? brSpec.range : combatSpec.range;

    // Pure manual crosshair aim: trace from camera crosshair to find exact world target, then fire from muzzle
    const camHitDist = this.physics.castCameraRay(
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      camDir.x,
      camDir.y,
      camDir.z,
      shotRange,
      this.player.collider ?? undefined,
    );
    const crosshairPoint = this.camera.position
      .clone()
      .addScaledVector(camDir, camHitDist ?? shotRange);
    const direction = crosshairPoint.clone().sub(muzzlePos).normalize();

    // Check Ram Mandir protection
    const rm = this.world.ramMandirBounds;
    const toRm = new THREE.Vector3(rm.cx - muzzlePos.x, 0, rm.cz - muzzlePos.z);
    const projRm = toRm.dot(direction);
    if (projRm > 0 && projRm < 75) {
      const closestRm = muzzlePos.clone().addScaledVector(direction, projRm);
      if (Math.hypot(closestRm.x - rm.cx, closestRm.z - rm.cz) < rm.radius) {
        this.warnRamMandir('Do not fire at it.');
        return;
      }
    }

    // Everyone in the room hears this shot at the crosshair impact point.
    this.mp.sendShot(crosshairPoint.x, crosshairPoint.y, crosshairPoint.z);

    // Check vehicle hit along ray
    let hitPos: THREE.Vector3 | null = null;
    let bestDist = camHitDist ?? shotRange;

    // Check BR Bot hit along exact crosshair ray (zero auto-aim)
    if (this.br.phase === 'playing' && brSpec) {
      const botRes = this.br.tryHitBotAlongRay(
        muzzlePos,
        direction,
        bestDist,
        brSpec.bodyDamage,
        brSpec.headDamage,
      );
      if (botRes.hit) {
        hitPos = botRes.hitPos;
        bestDist = muzzlePos.distanceTo(botRes.hitPos);
        this.spawnSlapEffect(botRes.hitPos);
        if (botRes.killed) {
          this.gta.triggerBloodFlash(botRes.headshot ? '🎯 HEADSHOT ELIMINATION!' : '💀 ELIMINATED RIVAL!');
        }
      }
    } else {
      const combatBotRes = this.combat.tryHitBotAlongRay(muzzlePos, direction, bestDist);
      if (combatBotRes.hit) {
        hitPos = combatBotRes.hitPos;
        bestDist = muzzlePos.distanceTo(combatBotRes.hitPos);
        this.spawnSlapEffect(combatBotRes.hitPos);
        if (combatBotRes.killed) {
          this.gta.triggerBloodFlash(
            combatBotRes.headshot ? `🎯 HEADSHOT! ${combatBotRes.botName}` : `💀 ELIMINATED ${combatBotRes.botName}!`,
          );
        }
      }
    }
    for (let vi = 0; vi < this.vehicles.length; vi++) {
      const v = this.vehicles[vi];
      if (!v.group.visible) continue;
      const toV = v.group.position.clone().sub(muzzlePos);
      const proj = toV.dot(direction);
      if (proj > 0 && proj < bestDist) {
        const pt = muzzlePos.clone().addScaledVector(direction, proj);
        if (pt.distanceTo(v.group.position) < Math.max(v.definition.spec.half[0], v.definition.spec.half[2]) * 0.9) {
          bestDist = proj;
          hitPos = pt;
          this.sound.playCrash(0.42, 'metal');
          this.spawnSlapEffect(pt);
          if (Math.random() < 0.35) {
            v.applyExplosionDamage(1);
            this.mp.sendCarDamage(vi, v.damageHits);
          }
          break;
        }
      }
    }

    // Police interceptors are shootable — 3 body shots destroy one.
    const copHit = this.missions.damageCopAlongRay(muzzlePos, direction, bestDist, 34);
    if (copHit) {
      bestDist = muzzlePos.distanceTo(copHit);
      hitPos = copHit;
      this.sound.playCrash(0.45, 'metal');
      this.spawnSlapEffect(copHit);
    }

    // Tight ray check for pedestrians (no wide auto-aim cone)
    const pedProbe = new THREE.Vector3();
    for (let step = 2; step <= Math.min(48, bestDist); step += 2) {
      const samplePt = muzzlePos.clone().addScaledVector(direction, step);
      if (this.crowd.slapNearest(samplePt, direction, pedProbe, 0.48)) {
        hitPos = pedProbe;
        bestDist = step;
        this.spawnSlapEffect(pedProbe);
        break;
      }
    }

    // Strict crosshair ray check for remote players (zero aimbot)
    const target = this.mp.findRemotePlayerAlongRay(muzzlePos, direction, bestDist);
    if (target) {
      hitPos = target.hitPos;
      const weapon = brSpec ?? combatSpec;
      const damage = target.headshot ? weapon.headDamage : weapon.bodyDamage;
      const weaponId = this.combat.activeWeapon.id;
      const creatorName = this.customWeaponSystem.getCreatorFor(weaponId);
      this.mp.sendPvPHit(
        target.id,
        target.name,
        Math.round(damage * this.customWeaponSystem.getDamageMultiplier(weaponId)),
        target.headshot,
        weaponId,
        this.playerName,
        creatorName ?? undefined,
      );
      this.combat.showHitmarker(Math.round(damage * this.customWeaponSystem.getDamageMultiplier(weaponId)), target.headshot, false);
      this.spawnSlapEffect(target.hitPos);
    }

    const end = hitPos ?? crosshairPoint;
    this.spawnBulletTracer(muzzlePos, end, combatSpec.tracerColor);
    const kickPower =
      combatSpec.id === 'awm' ? 0.048 : combatSpec.id === 'm416' ? 0.016 : combatSpec.id === 'mp5' ? 0.01 : 0.0;
    this.cameraRecoilPitch = Math.min(0.11, this.cameraRecoilPitch + kickPower);
  }

  private spawnBulletTracer(start: THREE.Vector3, end: THREE.Vector3, colorHex: number): void {
    if (this.tracerPool.length === 0) {
      for (let i = 0; i < 8; i++) {
        const positions = new Float32Array(6);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const mat = new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.9 });
        const line = new THREE.Line(geo, mat);
        line.visible = false;
        line.frustumCulled = false;
        this.scene.add(line);
        this.tracerPool.push({ line, positions, age: 0, active: false });
      }
    }
    const slot = this.tracerPool[this.tracerCursor];
    this.tracerCursor = (this.tracerCursor + 1) % this.tracerPool.length;
    slot.positions[0] = start.x;
    slot.positions[1] = start.y;
    slot.positions[2] = start.z;
    slot.positions[3] = end.x;
    slot.positions[4] = end.y;
    slot.positions[5] = end.z;
    slot.line.geometry.attributes.position.needsUpdate = true;
    const mat = slot.line.material as THREE.LineBasicMaterial;
    mat.color.setHex(colorHex);
    mat.opacity = 0.95;
    slot.line.visible = true;
    slot.age = 0;
    slot.active = true;
  }

  private updateSlapEffects(dt: number): void {
    if (this.cameraRecoilPitch > 0.0002) {
      this.cameraRecoilPitch *= Math.exp(-14 * dt);
    } else {
      this.cameraRecoilPitch = 0;
    }
    for (let i = 0; i < this.tracerPool.length; i++) {
      const tr = this.tracerPool[i];
      if (!tr.active) continue;
      tr.age += dt;
      if (tr.age >= 0.075) {
        tr.active = false;
        tr.line.visible = false;
      } else {
        (tr.line.material as THREE.LineBasicMaterial).opacity = 0.95 * (1 - tr.age / 0.075);
      }
    }
    for (let i = this.slapEffects.length - 1; i >= 0; i--) {
      const fx = this.slapEffects[i];
      fx.age += dt;
      const t = fx.age / 0.28;
      if (t >= 1) {
        this.scene.remove(fx.ring);
        fx.ring.geometry.dispose();
        (fx.ring.material as THREE.Material).dispose();
        this.slapEffects.splice(i, 1);
        continue;
      }
      const scale = 1 + t * 4.5;
      fx.ring.scale.setScalar(scale);
      fx.ring.lookAt(this.camera.position);
      (fx.ring.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - t);
    }
  }

  private demolishStructure(structureId: string, broadcast: boolean): void {
    const d = this.world.destroyStructure(structureId) ?? this.landmarks.destroyStructure(structureId);
    if (!d) return;
    if (broadcast) {
      this.mp.sendDemolish(structureId);
      // Earn cash for destruction; houses bring down the faah sound for the room.
      const isTree = /tree/i.test(d.name);
      const reward = isTree ? 50 : d.radius >= 10 ? 400 : 250;
      this.addMoney(reward);
      if (!isTree && d.radius >= 4) {
        void this.sound.playClip('faah');
        this.mp.sendSfx('faah', 'play', d.cx, d.cz);
      }
    }
    this.sound.playCrash(1.0, 'stone');
    this.gta.reportCrash(0.85);
    const earnLine =
      broadcast && /tree/i.test(d.name)
        ? ' +₹50'
        : broadcast
          ? ` +₹${d.radius >= 10 ? 400 : 250}`
          : '';
    this.gta.triggerBloodFlash(`DEMOLISHED ${d.name.toUpperCase()}!${earnLine}`);

    const mat = new THREE.MeshStandardMaterial({ color: d.color, roughness: 0.85 });
    const count = d.id === 'taj-mahal' ? 32 : 18;
    for (let i = 0; i < count; i++) {
      const sz = d.id === 'taj-mahal' ? 1.2 + Math.random() * 1.4 : 0.7 + Math.random() * 0.9;
      const chunk = new THREE.Mesh(new THREE.BoxGeometry(sz, sz * 0.8, sz), mat);
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * Math.min(8, d.radius * 0.65);
      chunk.position.set(
        d.cx + Math.cos(ang) * dist,
        1.5 + Math.random() * (d.id === 'taj-mahal' ? 10 : 4.5),
        d.cz + Math.sin(ang) * dist,
      );
      chunk.castShadow = true;
      this.scene.add(chunk);
      const spd = 6 + Math.random() * 14;
      this.debrisList.push({
        mesh: chunk,
        vx: Math.cos(ang) * spd,
        vy: 5 + Math.random() * 11,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 8,
        ry: (Math.random() - 0.5) * 8,
        age: 0,
      });
    }
  }

  private updateDebris(dt: number): void {
    for (let i = this.debrisList.length - 1; i >= 0; i--) {
      const p = this.debrisList[i];
      p.age += dt;
      if (p.age > 3.2) {
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        if (i === 0 || p.mesh.material !== this.debrisList[0]?.mesh.material) {
          (p.mesh.material as THREE.Material).dispose();
        }
        this.debrisList.splice(i, 1);
        continue;
      }
      p.vy -= 19.6 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += p.rx * dt;
      p.mesh.rotation.y += p.ry * dt;
      if (p.mesh.position.y < 0.35) {
        p.mesh.position.y = 0.35;
        p.vy *= -0.32;
        p.vx *= 0.72;
        p.vz *= 0.72;
      }
    }
  }

  private spawnThrownGrenade(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    fuse: number,
  ): void {
    const grp = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 12, 10),
      new THREE.MeshStandardMaterial({ color: 0x3f6212, roughness: 0.55, metalness: 0.4 }),
    );
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xef4444 }),
    );
    led.position.y = 0.16;
    grp.add(body, led);
    grp.position.set(px, py, pz);
    this.scene.add(grp);
    this.grenades.push({ mesh: grp, vx, vy, vz, fuse, age: 0 });
  }

  private resetCurrentCar(): void {
    const av = this.activeVehicle;
    if (!av) return;
    av.repairOnly(); // Repairs fire & damage, keeps current fuel untouched (no free refuel)
    this.mp.sendCarDamage(this.activeIndex, 0);
    this.gta.triggerBloodFlash('VEHICLE REPAIRED (FUEL UNCHANGED)');
  }

  private getRefuelCost(v: Vehicle): { liters: number; cost: number; rateLabel: string } {
    const missingPct = Math.max(0, 100 - v.fuel);
    const liters = Math.max(1, Math.ceil(missingPct * 0.6));
    const isAir = v.isAircraft;
    const isBus = v.definition.id === 'bus' || v.definition.id === 'bus-v2' || v.definition.id === 'scania';
    const rate = isAir ? 20000 : isBus ? 90 : 100;
    const rateLabel = isAir ? '₹20,000/L Jet Fuel' : isBus ? '₹90/L Diesel' : '₹100/L Petrol';
    return { liters, cost: liters * rate, rateLabel };
  }

  private openRefuelPrompt(): void {
    const av = this.activeVehicle;
    if (!av || av.fuel >= 99) return;
    const { liters, cost, rateLabel } = this.getRefuelCost(av);
    if (this.refuelPromptDescEl) {
      this.refuelPromptDescEl.textContent = `Need ${liters}L (${rateLabel}) • Total: ₹${cost.toLocaleString('en-IN')}`;
    }
    if (this.refuelPromptEl) this.refuelPromptEl.hidden = false;
  }

  private executePaidRefuel(): void {
    const av = this.activeVehicle;
    if (!av) return;
    const { cost } = this.getRefuelCost(av);
    if (this.money < cost) {
      this.showHudToast(`❌ Insufficient balance! Need ₹${cost.toLocaleString('en-IN')}`);
      return;
    }
    this.addMoney(-cost);
    av.refuel();
    if (this.refuelPromptEl) this.refuelPromptEl.hidden = true;
    this.showHudToast(`⛽ Paid ₹${cost.toLocaleString('en-IN')} — Tank 100% Refueled!`);
  }

  private findNearestC17(maxDist: number): Vehicle | null {
    const av = this.activeVehicle;
    if (av && av.definition.id === 'c17-globemaster') return av;
    const p = this.player.group.position;
    let best: Vehicle | null = null;
    let bestD = maxDist;
    for (const v of this.vehicles) {
      if (v.definition.id !== 'c17-globemaster') continue;
      const d = v.group.position.distanceTo(p);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }

  private toggleNearestC17Ramp(): void {
    const c17 = this.findNearestC17(28);
    if (!c17) return;
    const open = c17.toggleCargoRamp();
    if (!open) {
      // Capture any ground vehicle parked inside the C-17 cargo hold
      const cPos = c17.group.position;
      const invQ = c17.group.quaternion.clone().invert();
      for (const v of this.vehicles) {
        if (v === c17 || v.isAircraft) continue;
        const rel = v.group.position.clone().sub(cPos).applyQuaternion(invQ);
        // hold interior grows with the fleet-wide vehicle scale (×1.3)
        if (Math.abs(rel.x) < 3.64 && rel.y > -1.95 && rel.y < 4.4 && rel.z > -14.3 && rel.z < 9.1) {
          this.c17CargoVehicles.set(v, {
            carrier: c17,
            localOffset: rel,
            localYaw: v.yaw - c17.yaw,
          });
        }
      }
      this.showHudToast(
        this.c17CargoVehicles.size > 0
          ? `🛫 C-17 Ramp CLOSED — ${this.c17CargoVehicles.size} vehicle(s) secured inside!`
          : '🛫 C-17 Rear Cargo Ramp CLOSED',
      );
    } else {
      for (const [v, info] of this.c17CargoVehicles) {
        if (info.carrier === c17) this.c17CargoVehicles.delete(v);
      }
      this.showHudToast('🛬 C-17 Rear Cargo Ramp OPEN — Drive vehicles in/out!');
    }
    // Airlift contract tracks cargo through ramp open/close.
    this.missions.notifyCargo(this.c17CargoVehicles.size);
  }

  private syncC17CargoVehicles(): void {
    if (this.c17CargoVehicles.size === 0) return;
    for (const [v, info] of this.c17CargoVehicles) {
      if (v === this.activeVehicle) {
        this.c17CargoVehicles.delete(v);
        continue;
      }
      const worldOffset = info.localOffset.clone().applyQuaternion(info.carrier.group.quaternion);
      const target = info.carrier.group.position.clone().add(worldOffset);
      v.teleport(target.x, target.y, target.z, info.carrier.yaw + info.localYaw);
    }
  }

  private resetAllCars(broadcast: boolean): void {
    if (this.mode === 'driving') {
      this.beginExit();
    }
    for (let i = 0; i < this.vehicles.length && i < VEHICLE_SPAWNS.length; i++) {
      const s = VEHICLE_SPAWNS[i];
      this.vehicles[i].repairAndReset(s.x, s.z, s.yaw);
    }
    if (broadcast) {
      this.mp.sendResetCars();
    }
    this.gta.triggerBloodFlash('ALL VEHICLES REPAIRED & RESET!');
  }

  private computeCrosshairThrowVel(baseSpeed = 0): { vx: number; vy: number; vz: number; yaw: number } {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const flatLen = Math.hypot(dir.x, dir.z) || 1;
    const yaw = Math.atan2(dir.x, dir.z);
    const speed = 21 + baseSpeed * 0.65;
    const vx = (dir.x / flatLen) * speed * Math.max(0.55, flatLen);
    const vz = (dir.z / flatLen) * speed * Math.max(0.55, flatLen);
    const vy = THREE.MathUtils.clamp(dir.y * 18 + 6.8, 3.2, 16.5);
    return { vx, vy, vz, yaw };
  }

  private updateGrenades(dt: number, held: boolean, focusPos: THREE.Vector3): void {
    if (!this.aimLine) {
      const pts = Array.from({ length: 24 }, () => new THREE.Vector3());
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      this.aimLine = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85 }),
      );
      this.aimLine.visible = false;
      this.aimRing = new THREE.Mesh(
        new THREE.RingGeometry(0.55, 0.85, 24),
        new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }),
      );
      this.aimRing.rotation.x = -Math.PI / 2;
      this.aimRing.visible = false;
      this.scene.add(this.aimLine, this.aimRing);
    }

    // 1. Cooking & crosshair-aimed throwing logic
    if (held && this.wastedTimer === 0 && this.player.transitionMode === 'none') {
      if (!this.grenadeCooking) {
        this.grenadeCooking = true;
        this.grenadeFuse = 3.5;
      }
      this.player.isCookingGrenade = true;
      this.grenadeFuse -= dt;
      if (this.grenadeHudEl) this.grenadeHudEl.hidden = false;
      if (this.grenadeTimerEl) this.grenadeTimerEl.textContent = `${Math.max(0, this.grenadeFuse).toFixed(1)}s`;

      // Aim player & live parabolic crosshair trajectory arc
      const baseSpd = this.mode === 'driving' && this.activeVehicle ? Math.max(0, this.activeVehicle.speed) : 0;
      const tv = this.computeCrosshairThrowVel(baseSpd);
      if (this.mode === 'foot') {
        this.player.yaw = tv.yaw;
      }
      const startX = focusPos.x + Math.sin(tv.yaw) * 0.9;
      const startY = focusPos.y + 1.5;
      const startZ = focusPos.z + Math.cos(tv.yaw) * 0.9;
      const posAttr = this.aimLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      let landX = startX;
      let landZ = startZ;
      for (let k = 0; k < 24; k++) {
        const tStep = k * 0.085;
        const px = startX + tv.vx * tStep;
        const py = startY + tv.vy * tStep - 0.5 * 14.5 * tStep * tStep;
        const pz = startZ + tv.vz * tStep;
        posAttr.setXYZ(k, px, Math.max(0.12, py), pz);
        if (py >= 0.12) {
          landX = px;
          landZ = pz;
        }
      }
      posAttr.needsUpdate = true;
      this.aimLine.visible = true;
      this.aimRing.position.set(landX, 0.14, landZ);
      this.aimRing.visible = true;

      if (this.grenadeFuse <= 0) {
        // Explode in hand -> eliminate player!
        this.grenadeCooking = false;
        this.player.isCookingGrenade = false;
        this.aimLine.visible = false;
        this.aimRing.visible = false;
        if (this.grenadeHudEl) this.grenadeHudEl.hidden = true;
        this.triggerExplosion(focusPos);
        if (this.mode === 'driving') this.beginExit();
        this.ridingBusRemoteId = null;
        this.player.isSeated = false;
        this.wastedTimer = 3.5;
        this.player.launch(0, 10.5, 0);
        this.gta.triggerBloodFlash('ELIMINATED BY YOUR OWN GRENADE!');
        this.gta.triggerWasted();
      }
    } else if (this.grenadeCooking) {
      // Released before fuse expired -> human throw animation + launch along crosshair!
      const remaining = Math.max(0.25, this.grenadeFuse);
      this.grenadeCooking = false;
      this.player.isCookingGrenade = false;
      this.aimLine.visible = false;
      this.aimRing.visible = false;
      if (this.grenadeHudEl) this.grenadeHudEl.hidden = true;
      this.player.triggerThrow();

      const baseSpd = this.mode === 'driving' && this.activeVehicle ? Math.max(0, this.activeVehicle.speed) : 0;
      const tv = this.computeCrosshairThrowVel(baseSpd);
      const sx = focusPos.x + Math.sin(tv.yaw) * 0.95;
      const sy = focusPos.y + 1.5;
      const sz = focusPos.z + Math.cos(tv.yaw) * 0.95;
      this.spawnThrownGrenade(sx, sy, sz, tv.vx, tv.vy, tv.vz, remaining);
      this.mp.sendGrenade(sx, sy, sz, tv.vx, tv.vy, tv.vz, remaining);
    } else {
      this.player.isCookingGrenade = false;
      if (this.aimLine) this.aimLine.visible = false;
      if (this.aimRing) this.aimRing.visible = false;
      if (this.grenadeHudEl && !this.grenadeHudEl.hidden) {
        this.grenadeHudEl.hidden = true;
      }
    }

    // 2. Step flying grenades (gravity, bounce, vehicle direct-hit & fuse detonation)
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.age += dt;
      g.fuse -= dt;
      g.vy -= 14.5 * dt;
      g.mesh.position.x += g.vx * dt;
      g.mesh.position.y += g.vy * dt;
      g.mesh.position.z += g.vz * dt;
      g.mesh.rotation.x += dt * 9;
      g.mesh.rotation.z += dt * 6;

      if (g.mesh.position.y < 0.18) {
        g.mesh.position.y = 0.18;
        g.vy = Math.abs(g.vy) * 0.42;
        g.vx *= 0.72;
        g.vz *= 0.72;
      }

      let hitCar = false;
      if (g.age > 0.18) {
        for (let vi = 0; vi < this.vehicles.length; vi++) {
          const v = this.vehicles[vi];
          if (!v.group.visible) continue;
          const half = v.definition.spec.half;
          const hitR = Math.max(half[0], half[2]) + 0.4;
          if (g.mesh.position.distanceTo(v.group.position) < hitR && g.mesh.position.y < v.group.position.y + half[1] * 2.2) {
            hitCar = true;
            break;
          }
        }
      }

      if (g.fuse <= 0 || hitCar) {
        const expPos = g.mesh.position.clone();
        this.scene.remove(g.mesh);
        this.grenades.splice(i, 1);
        this.triggerExplosion(expPos);
      }
    }

    // 3. Step expanding explosion fireballs
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const fb = this.fireballs[i];
      fb.age += dt;
      const t = fb.age / 0.55;
      if (t >= 1) {
        this.scene.remove(fb.mesh);
        fb.mesh.geometry.dispose();
        (fb.mesh.material as THREE.Material).dispose();
        this.fireballs.splice(i, 1);
        continue;
      }
      fb.mesh.scale.setScalar(1 + t * 9.5);
      (fb.mesh.material as THREE.MeshBasicMaterial).opacity = 0.92 * (1 - t);
    }
  }

  private fireAircraftMissile(av: Vehicle): void {
    const isBomber = av.definition.id === 'b2-bomber';
    this.missileCooldown = isBomber ? 0.65 : 0.42;
    this.sound.unlock();
    this.sound.playGunshot();

    const aimDir = new THREE.Vector3();
    this.camera.getWorldDirection(aimDir);
    if (aimDir.lengthSq() < 0.01) {
      aimDir.set(0, 0, 1).applyQuaternion(av.group.quaternion);
    }
    aimDir.normalize();
    const spawnPos = av.group.position.clone().addScaledVector(aimDir, isBomber ? 2.2 : 4.2);
    spawnPos.y -= isBomber ? 0.9 : 0.35;

    const mGroup = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(isBomber ? 0.22 : 0.12, isBomber ? 0.26 : 0.12, isBomber ? 1.8 : 1.5, 8),
      new THREE.MeshStandardMaterial({ color: isBomber ? 0x1e293b : 0xf8fafc, metalness: 0.6, roughness: 0.35 }),
    );
    body.rotation.x = Math.PI / 2;
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(isBomber ? 0.22 : 0.12, 0.45, 8),
      new THREE.MeshBasicMaterial({ color: 0xf97316 }),
    );
    tip.rotation.x = Math.PI / 2;
    tip.position.z = isBomber ? 1.1 : 0.95;
    mGroup.add(body, tip);
    mGroup.position.copy(spawnPos);
    mGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), aimDir);
    this.scene.add(mGroup);

    const launchSpeed = isBomber ? Math.max(85, Math.abs(av.speed) + 45) : Math.max(95, Math.abs(av.speed) + 65);
    this.missiles.push({
      mesh: mGroup,
      pos: spawnPos,
      vx: aimDir.x * launchSpeed,
      vy: aimDir.y * launchSpeed - (isBomber ? 1.5 : 1.0),
      vz: aimDir.z * launchSpeed,
      age: 0,
      isBomb: isBomber,
      blastRadius: isBomber ? 24 : 16,
      ownerVehicle: av,
    });
  }

  private updateMissiles(dt: number): void {
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.age += dt;
      if (m.isBomb) m.vy -= 22 * dt;
      else m.vy -= 4.5 * dt;

      m.pos.x += m.vx * dt;
      m.pos.y += m.vy * dt;
      m.pos.z += m.vz * dt;
      m.mesh.position.copy(m.pos);

      let hit = m.pos.y <= 0.45 || m.age > 7.5;
      if (!hit && m.age > 0.12) {
        for (const d of this.world.destructibles) {
          if (d.destroyed) continue;
          if (Math.hypot(m.pos.x - d.cx, m.pos.z - d.cz) < d.radius + 1.5 && m.pos.y < 60) {
            hit = true;
            break;
          }
        }
        if (!hit) {
          for (const d of this.landmarks.destructibles) {
            if (d.destroyed) continue;
            if (Math.hypot(m.pos.x - d.cx, m.pos.z - d.cz) < d.radius + 1.5 && m.pos.y < 60) {
              hit = true;
              break;
            }
          }
        }
      }
      if (!hit && m.age > 0.18) {
        for (const v of this.vehicles) {
          if (!v.group.visible || v === this.activeVehicle) continue;
          if (m.pos.distanceTo(v.group.position) < 3.5) {
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        const expPos = m.pos.clone();
        expPos.y = Math.max(0.4, expPos.y);
        this.scene.remove(m.mesh);
        this.missiles.splice(i, 1);
        this.triggerExplosion(expPos, m.blastRadius, m.ownerVehicle);
      }
    }
  }

  private triggerExplosion(
    pos: THREE.Vector3,
    blastRadius = 13.5,
    ignoreVehicle?: Vehicle | null,
  ): void {
    const rm = this.world.ramMandirBounds;
    if (Math.hypot(pos.x - rm.cx, pos.z - rm.cz) < rm.radius + 6) {
      this.warnRamMandir('Do not use explosives near it.');
      return;
    }
    this.sound.playCrash(1.0, 'stone');
    this.sound.playCrash(0.95, 'metal');
    this.gta.reportCrash(1.0);
    this.spawnSlapEffect(pos);

    // Expanding glowing fireball core
    const fb = new THREE.Mesh(
      new THREE.SphereGeometry(0.9, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xff6b00, transparent: true, opacity: 0.92 }),
    );
    fb.position.copy(pos);
    this.scene.add(fb);
    this.fireballs.push({ mesh: fb, age: 0 });

    // Flying fire/smoke debris chunks
    const emberMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
    const smokeMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.95 });
    for (let i = 0; i < 20; i++) {
      const sz = 0.25 + Math.random() * 0.45;
      const chunk = new THREE.Mesh(new THREE.BoxGeometry(sz, sz, sz), i % 2 === 0 ? emberMat : smokeMat);
      chunk.position.set(pos.x, pos.y + 0.4, pos.z);
      this.scene.add(chunk);
      const ang = Math.random() * Math.PI * 2;
      const spd = 7 + Math.random() * 16;
      this.debrisList.push({
        mesh: chunk,
        vx: Math.cos(ang) * spd,
        vy: 6 + Math.random() * 13,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 12,
        ry: (Math.random() - 0.5) * 12,
        age: 0.4,
      });
    }

    // Real Rapier physics shockwave + visible damage & fire on nearby vehicles + destroy structures
    this.missions.damageCopsInRadius(pos.x, pos.z, blastRadius, 150);
    for (const d of this.world.destructibles) {
      if (d.destroyed) continue;
      if (Math.hypot(d.cx - pos.x, d.cz - pos.z) < blastRadius + d.radius * 0.5) {
        this.demolishStructure(d.id, true);
      }
    }
    for (const d of this.landmarks.destructibles) {
      if (d.destroyed) continue;
      if (Math.hypot(d.cx - pos.x, d.cz - pos.z) < blastRadius + d.radius * 0.5) {
        this.demolishStructure(d.id, true);
      }
    }
    for (let vi = 0; vi < this.vehicles.length; vi++) {
      const v = this.vehicles[vi];
      if (!v.group.visible || v === ignoreVehicle) continue;
      const dist = v.group.position.distanceTo(pos);
      if (dist < blastRadius) {
        v.applyExplosionDamage(1);
        this.mp.sendCarDamage(vi, v.damageHits);
        const falloff = 1 - dist / blastRadius;
        const dx = v.group.position.x - pos.x;
        const dz = v.group.position.z - pos.z;
        const len = Math.hypot(dx, dz) || 1;
        const mass = v.definition.spec.mass;
        const impulseMag = mass * 14.5 * falloff;
        v.physics.body.applyImpulse(
          {
            x: (dx / len) * impulseMag,
            y: mass * 7.8 * falloff,
            z: (dz / len) * impulseMag,
          },
          true,
        );
        v.physics.body.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * mass * 6.5 * falloff,
            y: (Math.random() - 0.5) * mass * 5.0 * falloff,
            z: (Math.random() - 0.5) * mass * 6.5 * falloff,
          },
          true,
        );
      }
    }

    // Launch nearby pedestrians & remote players
    const hitPos = new THREE.Vector3();
    for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      this.crowd.slapNearest(pos, new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang)), hitPos, 9.5);
    }
    const remoteVictim = this.mp.findNearestRemotePlayer(pos, new THREE.Vector3(0, 0, 1), 9.5);
    if (remoteVictim) {
      const dx = remoteVictim.hitPos.x - pos.x;
      const dz = remoteVictim.hitPos.z - pos.z;
      const len = Math.hypot(dx, dz) || 1;
      this.mp.sendSlap(remoteVictim.id, `${this.playerName}'s Grenade`, dx / len, dz / len);
    }
  }

  private teleportTo(spot: TeleportSpot): void {
    if (this.mode === 'driving') {
      const av = this.activeVehicle;
      if (av) {
        av.teleport(spot.x, spot.y + 0.6, spot.z, 0);
        return;
      }
    }
    this.player.teleport(spot.x, spot.y, spot.z);
  }

  private autoAlignCamera(dt: number, speedMps: number): void {
    if (this.input.isDragging) return;
    const av = this.activeVehicle;
    if (this.mode === 'driving' && av && (speedMps > 0.5 || this.cameraViewIndex === 2)) {
      const desiredCamYaw = av.yaw + Math.PI;
      let diff = desiredCamYaw - this.input.cameraYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const alignRate = this.cameraViewIndex === 2 ? 12.0 : 3.4;
      this.input.cameraYaw += diff * Math.min(1, dt * alignRate);
    }
  }

  private beginEnter(vehicle: Vehicle): void {
    this.activeIndex = this.vehicles.indexOf(vehicle);
    this.lowFuelWarned = false;
    this.outOfFuelWarned = false;
    this.transitionVehicle = vehicle;
    this.player.transitionMode = 'entering';
    this.player.transitionProgress = 0;
    this.player.speed = 0;
    this.player.velocityY = 0;

    // Get in on whichever side is closer to where the player is standing.
    const p = this.player.group.position;
    const rightDoor = vehicle.getExitPosition(1);
    const leftDoor = vehicle.getExitPosition(-1);
    const useRight =
      Math.hypot(p.x - rightDoor.x, p.z - rightDoor.z) <=
      Math.hypot(p.x - leftDoor.x, p.z - leftDoor.z);
    this.transitionDoorSide = useRight ? 1 : -1;

    this.transitionDoorPos.copy(useRight ? rightDoor : leftDoor);
    this.transitionStartPos.copy(p);
    this.transitionStartYaw = this.player.yaw;
    vehicle.getSeatWorldPosition(this.transitionSeatPos);
    this.transitionEndYaw = vehicle.yaw;

    vehicle.setDoor(true, this.transitionDoorSide);
    this.doorClosed = false;
  }

  private beginExit(): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) return;

    vehicle.stopImmediate();

    // Detach from the seat, keeping the character where it visually is.
    const seatWorld = vehicle.getSeatWorldPosition(new THREE.Vector3());
    this.scene.attach(this.player.group);
    this.player.group.position.copy(seatWorld);
    this.player.group.scale.setScalar(this.currentGiantScale);
    this.player.isSeated = false;

    this.mode = 'foot';
    this.player.transitionMode = 'exiting';
    this.player.transitionProgress = 0;

    this.transitionVehicle = vehicle;
    this.transitionStartPos.copy(seatWorld);
    this.transitionDoorPos.copy(vehicle.getExitPosition(this.transitionDoorSide));
    this.transitionStartYaw = this.player.yaw;
    this.transitionEndYaw = vehicle.yaw;

    vehicle.setDoor(true, this.transitionDoorSide);
    this.doorClosed = false;
  }

  /**
   * Walk the character to the door, swing it open, climb in, swing it shut.
   * The door timing is tied to the movement so the two read as one action.
   */
  private updateVehicleTransition(dt: number): void {
    if (this.player.transitionMode === 'none' || !this.transitionVehicle) return;

    const vehicle = this.transitionVehicle;
    const duration = 1.15;
    this.player.transitionProgress = Math.min(1, this.player.transitionProgress + dt / duration);
    const t = this.player.transitionProgress;

    if (this.player.transitionMode === 'entering') {
      // Keep the targets live in case the car is still rolling.
      vehicle.getSeatWorldPosition(this.transitionSeatPos);
      this.transitionDoorPos.copy(vehicle.getExitPosition(this.transitionDoorSide));
      this.transitionEndYaw = vehicle.yaw;

      const walkEnd = 0.4;
      if (t < walkEnd) {
        const p = THREE.MathUtils.smoothstep(t / walkEnd, 0, 1);
        this.player.group.position.lerpVectors(this.transitionStartPos, this.transitionDoorPos, p);
      } else {
        const p = THREE.MathUtils.smoothstep((t - walkEnd) / (1 - walkEnd), 0, 1);
        this.player.group.position.lerpVectors(this.transitionDoorPos, this.transitionSeatPos, p);
        this.player.group.position.y += Math.sin(p * Math.PI) * 0.12;
      }

      // Shut the door behind you in the last quarter of the climb-in.
      if (t > 0.82 && !this.doorClosed) {
        vehicle.setDoor(false);
        this.doorClosed = true;
      }
    } else {
      // Exiting: open the door, swing out to the ground, then shut it.
      this.transitionDoorPos.copy(vehicle.getExitPosition(this.transitionDoorSide));
      const slideStart = 0.18;
      if (t < slideStart) {
        // Hold at the seat while the door swings.
        this.player.group.position.copy(this.transitionStartPos);
      } else {
        const p = THREE.MathUtils.smoothstep((t - slideStart) / (1 - slideStart), 0, 1);
        this.player.group.position.lerpVectors(this.transitionStartPos, this.transitionDoorPos, p);
        this.player.group.position.y += Math.sin(p * Math.PI) * 0.12;
      }
      if (t > 0.6 && !this.doorClosed) {
        vehicle.setDoor(false);
        this.doorClosed = true;
      }
    }

    const smoothT = THREE.MathUtils.smoothstep(t, 0, 1);
    let yawDiff = this.transitionEndYaw - this.transitionStartYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.player.yaw = this.transitionStartYaw + yawDiff * smoothT;
    this.player.group.rotation.set(0, this.player.yaw, 0);

    if (t >= 1) {
      if (this.player.transitionMode === 'entering') {
        this.mode = 'driving';
        this.player.isSeated = true;
        vehicle.seatAnchor.add(this.player.group);
        const vid = vehicle.definition.id;
        const isF1 = vid.startsWith('f1-');
        const tightSeat =
          isF1 ||
          vid === 'supercar' ||
          vid === 'rafale' ||
          vid === 'b2-bomber';
        this.player.group.position.set(0, isF1 ? -0.28 : tightSeat ? -0.14 : -0.10, isF1 ? -0.05 : 0);
        this.player.group.rotation.set(0, 0, 0);
        this.player.group.scale.setScalar(isF1 ? 0.48 : tightSeat ? 0.58 : 0.64);
      } else {
        this.activeIndex = -1;
        this.player.group.scale.setScalar(this.currentGiantScale);
        this.player.teleport(this.transitionDoorPos.x, 0.1, this.transitionDoorPos.z);
        this.player.yaw = this.transitionEndYaw;
        this.player.group.rotation.y = this.player.yaw;
      }
      this.player.transitionMode = 'none';
      this.player.transitionProgress = 0;
      this.transitionVehicle = null;
    }
  }

  private updateGiantPower(_dt: number, _focusPos: THREE.Vector3): void {
    this.giantTimer = 0;
    this.currentGiantScale = 1;
    this.gta.setGiantActive(false, 0);
  }

  private updateCrosshair(dt: number): void {
    if (!this.crosshairEl) return;

    const isDriving = this.mode !== 'foot';
    this.crosshairEl.classList.toggle('driving', isDriving);
    this.crosshairEl.classList.toggle('sprinting', !isDriving && this.player.isSprinting);

    let dYaw = this.input.cameraYaw - this.prevCamYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const dPitch = this.input.cameraPitch - this.prevCamPitch;
    this.prevCamYaw = this.input.cameraYaw;
    this.prevCamPitch = this.input.cameraPitch;

    const targetVisionX = THREE.MathUtils.clamp(-dYaw * 950, -34, 34);
    const targetVisionY = THREE.MathUtils.clamp(dPitch * 950, -24, 24);
    this.visionOffsetX = THREE.MathUtils.lerp(this.visionOffsetX, targetVisionX, Math.min(1, dt * 10));
    this.visionOffsetY = THREE.MathUtils.lerp(this.visionOffsetY, targetVisionY, Math.min(1, dt * 10));

    let targetGap = 7;
    let bobX = 0;
    let bobY = 0;

    if (!isDriving) {
      if (!this.player.isGrounded) {
        targetGap = 24;
      } else if (this.player.isSprinting) {
        targetGap = 20;
        bobX = Math.cos(this.player.gaitPhase) * 4.5;
        bobY = Math.abs(Math.sin(this.player.gaitPhase)) * 5.0;
      } else if (this.player.speed > 0.3) {
        targetGap = 12;
        bobX = Math.cos(this.player.gaitPhase) * 2.2;
        bobY = Math.abs(Math.sin(this.player.gaitPhase)) * 2.5;
      }
    }

    this.crosshairGap = THREE.MathUtils.lerp(this.crosshairGap, targetGap, Math.min(1, dt * 14));
    // One combined guard: three setProperty calls every frame invalidated
    // style even when the crosshair sat perfectly still.
    const chGap = `${this.crosshairGap.toFixed(1)}px`;
    const chX = `${(bobX + this.visionOffsetX).toFixed(1)}px`;
    const chY = `${(bobY + this.visionOffsetY).toFixed(1)}px`;
    const chKey = `${chGap}|${chX}|${chY}`;
    if (chKey !== this.crosshairStyleCache) {
      this.crosshairStyleCache = chKey;
      this.crosshairEl.style.setProperty('--ch-gap', chGap);
      this.crosshairEl.style.setProperty('--ch-bob-x', chX);
      this.crosshairEl.style.setProperty('--ch-bob-y', chY);
    }
  }

  private updateCamera(dt: number): void {
    // Smooth attacker POV spectator mode after 10-slap knockout
    if (this.wastedTimer > 0 && this.spectatingAttackerId) {
      const spec = this.mp.getRemoteSpectatePose(this.spectatingAttackerId);
      if (spec) {
        const fwd = this._camFwd.set(Math.sin(spec.yaw), 0, Math.cos(spec.yaw));
        const eyeY = spec.driving ? 2.1 : 1.75;
        const backDist = spec.driving ? 6.5 : 4.2;
        const desiredPos = this._camDesired
          .copy(spec.pos)
          .add(this._camOffset.set(0, eyeY + 1.2, 0))
          .addScaledVector(fwd, -backDist);
        const lookAt = this._camLookAt
          .copy(spec.pos)
          .add(this._camOffset.set(0, eyeY, 0))
          .addScaledVector(fwd, 12);
        this.camera.position.lerp(desiredPos, 1 - Math.exp(-14 * dt));
        this.camera.lookAt(lookAt);
        return;
      }
    }

    const target = this._camTarget.set(0, 0, 0);
    const giantMult = Math.max(1, this.currentGiantScale);
    const av = this.activeVehicle;

    const passengerPose = this.ridingBusRemoteId
      ? this.mp.getRemoteMultiSeatPose(this.ridingBusRemoteId, this.ridingSeatIndex)
      : null;
    const passengerSpec = passengerPose ? findVehicle(passengerPose.vehicleId).spec : null;

    if (this.mode === 'driving' && av) {
      const half = av.definition.spec.half;
      const heightOffset = (half[1] + 0.7) * giantMult;
      target.copy(av.group.position).add(this._camOffset.set(0, heightOffset, 0));

      // View 2: Hood / First-Person Forward Cam
      if (this.cameraViewIndex === 2) {
        const fwd = this._camFwd.set(Math.sin(av.yaw), 0, Math.cos(av.yaw));
        const isBus = av.definition.id === 'bus' || av.definition.id === 'bus-v2';
        const hoodY = (isBus ? 1.25 : half[1] + 0.35) * giantMult;
        const hoodFwd = (isBus ? half[2] + 0.15 : half[2] * 0.35) * giantMult;
        const camPos = this._camDesired
          .copy(av.group.position)
          .add(this._camOffset.set(0, hoodY, 0))
          .addScaledVector(fwd, hoodFwd);
        const lookAtPos = this._camLookAt
          .copy(camPos)
          .addScaledVector(fwd, 18 * giantMult)
          .add(this._camOffset.set(0, -0.4 * giantMult, 0));
        this.camera.position.lerp(camPos, 1 - Math.exp(-28 * dt));
        this.camera.lookAt(lookAtPos);
        return;
      }
    } else if (passengerPose && passengerSpec) {
      const heightOffset = (passengerSpec.half[1] + 0.7) * giantMult;
      target.copy(passengerPose.pos).add(this._camOffset.set(0, heightOffset, 0));

      if (this.cameraViewIndex === 2) {
        const fwd = this._camFwd.set(Math.sin(passengerPose.yaw), 0, Math.cos(passengerPose.yaw));
        const isBus = passengerPose.vehicleId === 'bus' || passengerPose.vehicleId === 'bus-v2' || passengerPose.vehicleId === 'scania';
        const hoodY = (isBus ? 1.25 : passengerSpec.half[1] + 0.35) * giantMult;
        const hoodFwd = (isBus ? passengerSpec.half[2] + 0.15 : passengerSpec.half[2] * 0.35) * giantMult;
        const camPos = this._camDesired
          .copy(passengerPose.pos)
          .add(this._camOffset.set(0, hoodY, 0))
          .addScaledVector(fwd, hoodFwd);
        const lookAtPos = this._camLookAt
          .copy(camPos)
          .addScaledVector(fwd, 18 * giantMult)
          .add(this._camOffset.set(0, -0.4 * giantMult, 0));
        this.camera.position.lerp(camPos, 1 - Math.exp(-28 * dt));
        this.camera.lookAt(lookAtPos);
        return;
      }
    } else {
      target.copy(this.player.group.position).add(this._camOffset.set(0, 1.5 * giantMult, 0));
      if (this.battleMode) {
        // Right-shoulder tactical TPS offset so the character never blocks the center crosshair
        const rightX = Math.cos(this.input.cameraYaw);
        const rightZ = -Math.sin(this.input.cameraYaw);
        target.x += rightX * 0.48;
        target.z += rightZ * 0.48;
      }
    }

    const speedFovBoost =
      this.mode === 'driving' && av
        ? THREE.MathUtils.clamp(Math.abs(av.speed) / 40, 0, 1) * 9 + (av.isBoosting ? 5 : 0)
        : 0;
    const isAds = this.battleMode && this.mode === 'foot' && this.lastAdsHeld;
    const isAwmScoped =
      isAds &&
      ((this.br.phase === 'playing' && this.br.weapon === 'awm') || this.combat.activeWeapon.hasScope);
    const desiredFov = isAwmScoped
      ? 18
      : isAds
        ? 38
        : (this.mode === 'foot' && this.player.isSprinting ? 65 : 58) + speedFovBoost;
    if (Math.abs(this.camera.fov - desiredFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }

    // View distances scale with the vehicle so the bus is not seen from
    // hatchback range.
    const activeSpec =
      this.mode === 'driving' && av
        ? av.definition.spec
        : passengerSpec;
    const activeVid =
      this.mode === 'driving' && av
        ? av.definition.id
        : passengerPose?.vehicleId;
    const halfLong = activeSpec ? activeSpec.half[2] : 1.4;
    let viewDistOffset =
      halfLong *
      (activeVid === 'b2-bomber'
        ? 2.6
        : activeVid === 'c17-globemaster'
          ? 1.55
          : activeSpec?.flightMode
            ? 1.55
            : 0.65);
    let effectivePitch = this.input.cameraPitch + this.cameraRecoilPitch;
    if (this.cameraViewIndex === 1) {
      viewDistOffset -= 2.2;
      effectivePitch = Math.max(-0.55, this.input.cameraPitch - 0.1);
    } else if (this.cameraViewIndex === 3) {
      viewDistOffset += 6.0;
      effectivePitch = 0.85;
    }

    const baseDist =
      this.mode === 'driving' || passengerPose
        ? Math.max(3.2, (this.input.cameraDistance + viewDistOffset) * giantMult)
        : this.battleMode
          ? this.lastAdsHeld ? 2.5 : 3.6
          : Math.max(
              3.5,
              (this.input.cameraDistance + (this.cameraViewIndex === 1 ? -2.2 : this.cameraViewIndex === 3 ? 4.5 : 0)) *
                giantMult,
            );
    const horiz = Math.cos(effectivePitch);
    const vert = Math.sin(effectivePitch);

    const dir = this._camDir
      .set(
        Math.sin(this.input.cameraYaw) * horiz,
        vert,
        Math.cos(this.input.cameraYaw) * horiz,
      )
      .normalize();

    const exclude =
      this.mode === 'driving' && av ? av.physics.collider : this.player.collider ?? undefined;
    const hitDist = this.physics.castCameraRay(
      target.x,
      target.y,
      target.z,
      dir.x,
      dir.y,
      dir.z,
      baseDist,
      exclude,
    );
    const targetDist = hitDist !== null ? Math.max(1.4, hitDist - 0.35) : baseDist;
    this.smoothedCamDist = THREE.MathUtils.lerp(this.smoothedCamDist, targetDist, 1 - Math.exp(-16 * dt));

    // Scratch, not clone(): this runs every frame and the vector dies right
    // after the shake + lerp below.
    const desiredPos = this._camDesired.copy(target).addScaledVector(dir, this.smoothedCamDist);
    desiredPos.y = Math.max(0.45, desiredPos.y);
    if (this.mode === 'driving' && av && av.crashImpulse > 0.05) {
      const shake = av.crashImpulse * 0.28;
      desiredPos.x += (Math.random() - 0.5) * shake;
      desiredPos.y += (Math.random() - 0.5) * shake * 0.7;
    }

    this.camera.position.lerp(desiredPos, 1 - Math.exp(-26 * dt));
    this.camera.lookAt(target);
  }

  private updateShadowCenter(): void {
    const av = this.activeVehicle;
    const focus = this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    const texel = (26 * 2) / 2048;
    const sx = Math.round(focus.x / texel) * texel;
    const sz = Math.round(focus.z / texel) * texel;
    this.sunLight.target.position.set(sx, 0, sz);
    this.sunLight.position.copy(this.sunLight.target.position).addScaledVector(this.sunDirection, 100);
  }

  private onResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.postfx.setSize(window.innerWidth, window.innerHeight);
  };

  /** Move cash (negative = spend); HUD pill updates only when the value changes. */
  private addMoney(delta: number): void {
    this.money = Math.max(0, this.money + delta);
    try {
      localStorage.setItem('mi_wallet', String(this.money));
    } catch { /* private mode */ }
    if (this.hudMoneyEl && this.money !== this.moneyCache) {
      this.moneyCache = this.money;
      this.hudMoneyEl.textContent = `₹${this.money.toLocaleString('en-IN')}`;
    }
  }

  /**
   * World position → listener options for remote one-shots: distance falloff
   * against the camera plus a stereo pan from the camera's right vector.
   */
  private spatialOpts(
    x: number,
    y: number,
    z: number,
    gainScale = 1,
  ): { gain: number; pan: number } {
    const cam = this.camera.position;
    const dx = x - cam.x;
    const dy = y - cam.y;
    const dz = z - cam.z;
    const dist = Math.hypot(dx, dy, dz);
    const gain = gainScale * Math.max(0.07, Math.min(1, 1 - dist / 85));
    const e = this.camera.matrixWorld.elements;
    const inv = dist > 0.001 ? 1 / dist : 0;
    const panRaw = (dx * e[0] + dy * e[1] + dz * e[2]) * inv;
    const pan = panRaw * Math.min(1, dist / 8);
    return { gain, pan: Math.max(-1, Math.min(1, pan)) };
  }

  private triggerBan(seconds: number, reason: string): void {
    this.banTimer = Math.max(this.banTimer, seconds);
    if (this.mode === 'driving') {
      this.activeVehicle?.physics.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.beginExit();
    }
    if (this.banReasonEl) this.banReasonEl.textContent = reason;
    if (this.banCountdownEl) this.banCountdownEl.textContent = String(Math.ceil(this.banTimer));
    if (this.banOverlayEl) this.banOverlayEl.hidden = false;
  }

  /**
   * Ram Mandir protection without an instant ban: every offense shows a
   * transient warning toast with a live counter. Reaching 10 warnings resets
   * the counter and applies a 10-second timeout instead.
   */
  private warnRamMandir(detail: string): void {
    this.ramWarnings++;
    if (this.ramWarnings >= 10) {
      this.ramWarnings = 0;
      if (this.ramWarningEl) this.ramWarningEl.hidden = true;
      if (this.ramWarningHideTimer !== null) {
        window.clearTimeout(this.ramWarningHideTimer);
        this.ramWarningHideTimer = null;
      }
      this.triggerBan(10, `Ram Mandir is protected! ${detail} 10 warnings reached — 10s timeout.`);
      return;
    }
    if (this.ramWarningTextEl) this.ramWarningTextEl.textContent = `Ram Mandir is protected! ${detail}`;
    if (this.ramWarningCountEl) this.ramWarningCountEl.textContent = `${this.ramWarnings}/10`;
    if (this.ramWarningEl) this.ramWarningEl.hidden = false;
    if (this.ramWarningHideTimer !== null) window.clearTimeout(this.ramWarningHideTimer);
    this.ramWarningHideTimer = window.setTimeout(() => {
      if (this.ramWarningEl) this.ramWarningEl.hidden = true;
      this.ramWarningHideTimer = null;
    }, 3200);
  }

  private startBattleRoyaleMatch(): void {
    this.brResultShown = false;
    this.behaviorScore.startMatch();
    this.wastedTimer = 0;
    this.slapHitsReceived = 0;
    this.spectatingAttackerId = null;
    if (this.brResultModal) this.brResultModal.hidden = true;
    if (this.sniperScopeEl) this.sniperScopeEl.hidden = true;
    if (!this.battleMode) this.toggleBattleMode();
    this.br.startMatch();
  }

  private completeBehaviorMatch(): void {
    void this.behaviorScore
      .completeMatch(this.playerName)
      .then((summary) => {
        document.getElementById('br-merit-retry')?.remove();
        let payoutEl = document.getElementById('br-result-merit');
        if (!payoutEl) {
          payoutEl = document.createElement('p');
          payoutEl.id = 'br-result-merit';
          payoutEl.className = 'br-result-merit';
          this.brResultModal?.appendChild(payoutEl);
        }
        payoutEl.textContent =
          `Merit Coins +${summary.earned} • Balance ${summary.balance} • Daily ${summary.dailyEarned}/${summary.dailyCap}`;
        this.showHudToast(`MATCH MERIT +${summary.earned}`, 4);
      })
      .catch((error: unknown) => {
        console.error('[merit] Could not sync match payout:', error);
        this.showHudToast('Merit payout could not be synced; check your connection.', 5);
        let retry = document.getElementById('br-merit-retry') as HTMLButtonElement | null;
        if (!retry && this.brResultModal) {
          retry = document.createElement('button');
          retry.id = 'br-merit-retry';
          retry.type = 'button';
          retry.textContent = 'Retry Merit sync';
          retry.addEventListener('click', () => {
            retry?.remove();
            this.completeBehaviorMatch();
          });
          this.brResultModal.appendChild(retry);
        }
      });
  }

  private updateBrHud(): void {
    const active = this.br.phase !== 'idle';
    const hudHidden = !active;
    if (this.brHudEl && this.brHudEl.hidden !== hudHidden) this.brHudEl.hidden = hudHidden;

    if (this.brPromptEl) {
      const promptHtml =
        this.br.phase === 'dropship'
          ? 'Press <kbd>SPACE</kbd> to Jump from Dropship!'
          : this.br.phase === 'skydiving' && !this.br.parachuteOpen
            ? 'Freefall — Press <kbd>SPACE</kbd> to Deploy Parachute!'
            : '';
      // innerHTML reparses the subtree every frame while the prompt is up —
      // only touch the DOM when the copy actually changes.
      if (promptHtml !== this.brPromptCache) {
        this.brPromptCache = promptHtml;
        if (promptHtml === '') {
          this.brPromptEl.hidden = true;
        } else {
          this.brPromptEl.hidden = false;
          this.brPromptEl.innerHTML = promptHtml;
        }
      }
    }

    const isAwmScoped =
      ((this.br.phase === 'playing' && this.br.weapon === 'awm') || this.combat.activeWeapon.hasScope) &&
      this.battleMode &&
      this.mode === 'foot' &&
      this.lastAdsHeld;
    if (this.sniperScopeEl && this.sniperScopeEl.hidden === isAwmScoped) {
      this.sniperScopeEl.hidden = !isAwmScoped;
    }

    if (!active) return;
    if (this.brAliveEl && this.br.aliveCount !== this.brAliveCache) {
      this.brAliveCache = this.br.aliveCount;
      this.brAliveEl.textContent = String(this.br.aliveCount);
    }
    if (this.brKillsEl && this.br.kills !== this.brKillsCache) {
      this.brKillsCache = this.br.kills;
      this.brKillsEl.textContent = String(this.br.kills);
    }
    if (this.brWeaponEl) {
      const v = this.br.getWeaponSpec().name;
      if (v !== this.brWeaponCache) {
        this.brWeaponCache = v;
        this.brWeaponEl.textContent = v;
      }
    }
    if (this.brZoneEl) {
      const secs = Math.max(0, Math.ceil(this.br.zoneTimer));
      const m = Math.floor(secs / 60);
      const s = secs % 60;
      const v = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      if (v !== this.brZoneCache) {
        this.brZoneCache = v;
        this.brZoneEl.textContent = v;
      }
    }
    if (this.brHpFillEl) {
      const v = `${Math.round(this.br.hp)}%`;
      if (v !== this.brHpWidthCache) {
        this.brHpWidthCache = v;
        this.brHpFillEl.style.width = v;
      }
    }
    if (this.brHpValEl && Math.round(this.br.hp) !== this.brHpCache) {
      this.brHpCache = Math.round(this.br.hp);
      this.brHpValEl.textContent = String(this.brHpCache);
    }
    if (this.brArmorFillEl) {
      const v = `${Math.round(this.br.armor)}%`;
      if (v !== this.brArmorWidthCache) {
        this.brArmorWidthCache = v;
        this.brArmorFillEl.style.width = v;
      }
    }
    if (this.brArmorValEl && Math.round(this.br.armor) !== this.brArmorCache) {
      this.brArmorCache = Math.round(this.br.armor);
      this.brArmorValEl.textContent = String(this.brArmorCache);
    }

    if ((this.br.phase === 'victory' || this.br.phase === 'eliminated') && !this.brResultShown) {
      this.brResultShown = true;
      this.completeBehaviorMatch();
      if (document.pointerLockElement) {
        try {
          document.exitPointerLock();
        } catch {
          // Ignore
        }
      }
      if (this.brResultModal) {
        this.brResultModal.hidden = false;
        const title = document.getElementById('br-result-title');
        const sub = document.getElementById('br-result-sub');
        const kills = document.getElementById('br-res-kills');
        const rank = document.getElementById('br-res-rank');
        if (title) title.textContent = this.br.phase === 'victory' ? '🏆 VIJETA #1' : '💀 ELIMINATED';
        if (sub) {
          sub.textContent =
            this.br.phase === 'victory'
              ? 'Winner Winner Desi Dinner! Last one standing!'
              : 'Better luck next drop! Ready for another match?';
        }
        if (kills) kills.textContent = String(this.br.kills);
        if (rank) rank.textContent = this.br.phase === 'victory' ? '#1' : `#${this.br.aliveCount}`;
      }
    }
  }

  private toggleBattleMode(): void {
    this.battleMode = !this.battleMode;
    this.input.setBattleMode(this.battleMode);
    this.player.setBattleMode(this.battleMode);
    const btn = document.getElementById('hud-battle-btn');
    btn?.classList.toggle('live', this.battleMode);
    this.gta.triggerBloodFlash(this.battleMode ? 'BATTLE MODE • AK-47 READY' : 'FREE ROAM');
  }

  private setupYouTubeAndBattleUi(): void {
    this.ytPlayer = new YouTubePlayer('yt-audio-host', (status) => {
      if (this.ytStatusEl) this.ytStatusEl.textContent = status;
    });

    const ytBtn = document.getElementById('hud-yt-btn') as HTMLButtonElement | null;
    const ytPanel = document.getElementById('yt-panel');
    const ytInput = document.getElementById('yt-url-input') as HTMLInputElement | null;
    const ytPlay = document.getElementById('yt-play-btn') as HTMLButtonElement | null;
    const ytPause = document.getElementById('yt-pause-btn') as HTMLButtonElement | null;
    const ytStop = document.getElementById('yt-stop-btn') as HTMLButtonElement | null;

    ytBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      ytBtn.blur();
      if (ytPanel) ytPanel.hidden = !ytPanel.hidden;
    });
    ytPlay?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (ytInput?.value) {
        this.ytPlayer.playUrl(ytInput.value);
      }
    });
    ytPause?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ytPlayer.togglePlayPause();
    });
    ytStop?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ytPlayer.stop();
    });

    document.getElementById('hud-battle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleBattleMode();
    });

    // ---- Soundboard: play/stop meme clips, live-synced to the whole room ----
    const sbBtn = document.getElementById('hud-sb-btn') as HTMLButtonElement | null;
    const sbPanel = document.getElementById('sb-panel');
    sbBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      sbBtn.blur();
      // Close the sibling panels so they don't stack on top of each other.
      for (const id of ['settings-panel', 'audio-mixer-panel', 'yt-panel']) {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
      }
      if (sbPanel) sbPanel.hidden = !sbPanel.hidden;
    });
    for (const clip of SOUNDBOARD_CLIPS) {
      document.getElementById(`sb-play-${clip.id}`)?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.sound.unlock();
        void this.sound.playClip(clip.id);
        const p = this.player.group.position;
        this.mp.sendSfx(clip.id, 'play', p.x, p.z);
      });
      document.getElementById(`sb-stop-${clip.id}`)?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.sound.stopClip(clip.id);
        this.mp.sendSfx(clip.id, 'stop', 0, 0);
      });
    }

    // Portrait mobile rotate hint
    const rotateHint = document.getElementById('rotate-hint');
    const rotateBtn = document.getElementById('rotate-now-btn');
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const updateRotateHint = () => {
      if (!rotateHint) return;
      rotateHint.hidden = !(isTouch && window.innerHeight > window.innerWidth);
    };
    window.addEventListener('resize', updateRotateHint);
    updateRotateHint();
    rotateBtn?.addEventListener('click', async () => {
      try {
        await document.documentElement.requestFullscreen?.();
        const orient = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
        await orient?.lock?.('landscape');
      } catch {
        // Ignore if browser restricts orientation lock
      }
      updateRotateHint();
    });
  }

  private setupMobileSettingsPanel(): void {
    const settingsBtn = document.getElementById('hud-settings-btn') as HTMLButtonElement | null;
    const settingsPanel = document.getElementById('settings-panel');
    const fsRotateBtn = document.getElementById('btn-fullscreen-rotate') as HTMLButtonElement | null;
    const touchModeSel = document.getElementById('touch-mode-select') as HTMLSelectElement | null;
    const touchScaleInput = document.getElementById('touch-scale') as HTMLInputElement | null;
    const touchScaleVal = document.getElementById('touch-scale-val');
    const touchOpacityInput = document.getElementById('touch-opacity') as HTMLInputElement | null;
    const touchOpacityVal = document.getElementById('touch-opacity-val');
    const camSensInput = document.getElementById('cam-sens') as HTMLInputElement | null;
    const camSensVal = document.getElementById('cam-sens-val');
    const fxSel = document.getElementById('settings-fx-select') as HTMLSelectElement | null;
    const mobileControls = document.getElementById('mobile-controls');

    settingsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      settingsBtn.blur();
      if (this.audioMixerPanel) this.audioMixerPanel.hidden = true;
      if (settingsPanel) settingsPanel.hidden = !settingsPanel.hidden;
    });

    const updateFsLabel = () => {
      if (!fsRotateBtn) return;
      fsRotateBtn.textContent = document.fullscreenElement
        ? '⛶ Exit Fullscreen'
        : '⛶ Fullscreen & Rotate Landscape';
    };
    document.addEventListener('fullscreenchange', updateFsLabel);

    fsRotateBtn?.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
          const orient = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
          if (orient?.lock) {
            await orient.lock('landscape').catch(() => {});
          }
        } else {
          await document.exitFullscreen();
        }
      } catch {
        // Browser may restrict fullscreen or orientation lock; ignore cleanly
      }
      updateFsLabel();
    });

    const savedMode = (localStorage.getItem('mi_touch_mode') as 'auto' | 'on' | 'off' | null) ?? 'auto';
    if (touchModeSel) {
      touchModeSel.value = savedMode;
      this.input.setTouchMode(savedMode);
      touchModeSel.addEventListener('change', () => {
        const mode = touchModeSel.value as 'auto' | 'on' | 'off';
        localStorage.setItem('mi_touch_mode', mode);
        this.input.setTouchMode(mode);
      });
    }

    const applyTouchScale = (pct: number) => {
      mobileControls?.style.setProperty('--touch-scale', String(pct / 100));
      if (touchScaleVal) touchScaleVal.textContent = `${pct}%`;
    };
    const savedScale = Number(localStorage.getItem('mi_touch_scale') || '100');
    if (touchScaleInput) {
      touchScaleInput.value = String(savedScale);
      applyTouchScale(savedScale);
      touchScaleInput.addEventListener('input', () => {
        const pct = Number(touchScaleInput.value);
        localStorage.setItem('mi_touch_scale', String(pct));
        applyTouchScale(pct);
      });
    }

    const applyTouchOpacity = (pct: number) => {
      mobileControls?.style.setProperty('--touch-opacity', String(pct / 100));
      if (touchOpacityVal) touchOpacityVal.textContent = `${pct}%`;
    };
    const savedOpacity = Number(localStorage.getItem('mi_touch_opacity') || '88');
    if (touchOpacityInput) {
      touchOpacityInput.value = String(savedOpacity);
      applyTouchOpacity(savedOpacity);
      touchOpacityInput.addEventListener('input', () => {
        const pct = Number(touchOpacityInput.value);
        localStorage.setItem('mi_touch_opacity', String(pct));
        applyTouchOpacity(pct);
      });
    }

    const applyCamSens = (pct: number) => {
      this.input.cameraSensitivity = pct / 100;
      if (camSensVal) camSensVal.textContent = `${(pct / 100).toFixed(1)}x`;
    };
    const savedSens = Number(localStorage.getItem('mi_cam_sens') || '100');
    if (camSensInput) {
      camSensInput.value = String(savedSens);
      applyCamSens(savedSens);
      camSensInput.addEventListener('input', () => {
        const pct = Number(camSensInput.value);
        localStorage.setItem('mi_cam_sens', String(pct));
        applyCamSens(pct);
      });
    }

    if (fxSel) {
      fxSel.value = this.postfx.currentQuality;
      fxSel.addEventListener('change', () => {
        this.postfx.setQuality(fxSel.value as 'performance' | 'balanced' | 'high' | 'quality');
        this.updateFxHud();
    this.initHdrDetection();
      });
    }
  }

  private setInteractPrompt(actionLabel: string): void {
    const kbd = document.createElement('kbd');
    kbd.textContent = 'E';
    this.interactPromptEl.replaceChildren(
      document.createTextNode('Press '),
      kbd,
      document.createTextNode(` to ${actionLabel}`),
    );
  }

  private initHdrDetection(): void {
    const supportsHdr =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(dynamic-range: high)').matches ||
        window.matchMedia('(color-gamut: p3)').matches ||
        window.matchMedia('(color-gamut: rec2020)').matches);
    if (!supportsHdr) return;

    const banner = document.getElementById('hdr-banner');
    const enableBtn = document.getElementById('hdr-enable-btn');
    const dismissBtn = document.getElementById('hdr-dismiss-btn');
    const toggleBtn = document.getElementById('hdr-toggle-btn');

    const applyHdr = (enabled: boolean, notify = false) => {
      this.postfx.setHdrMode(enabled);
      this.scene.environmentIntensity = enabled ? 1.25 : 1.0;
      localStorage.setItem('mi_hdr_enabled', enabled ? '1' : '0');
      if (toggleBtn) {
        toggleBtn.hidden = false;
        toggleBtn.textContent = enabled ? '✨ HDR Display: ON' : '✨ HDR Display: OFF';
      }
      if (enabled && banner) banner.hidden = true;
      if (notify) {
        this.showHudToast(enabled ? '✨ HDR Mode Enabled — Rich Highlights & Contrast!' : 'HDR Mode Disabled');
      }
    };

    const saved = localStorage.getItem('mi_hdr_enabled');
    if (saved === '1') {
      applyHdr(true, false);
    } else {
      if (toggleBtn) {
        toggleBtn.hidden = false;
        toggleBtn.textContent = '✨ HDR Display: OFF';
      }
      if (saved !== '0' && banner) {
        banner.hidden = false;
      }
    }

    enableBtn?.addEventListener('click', () => applyHdr(true, true));
    dismissBtn?.addEventListener('click', () => {
      if (banner) banner.hidden = true;
      localStorage.setItem('mi_hdr_enabled', '0');
    });
    toggleBtn?.addEventListener('click', () => {
      applyHdr(!this.postfx.isHdrMode, true);
    });
  }

  private updateFxHud(): void {
    const q = this.postfx.currentQuality;
    localStorage.setItem('mi_fx_quality', q);
    const fxSel = document.getElementById('settings-fx-select') as HTMLSelectElement | null;
    if (fxSel && fxSel.value !== q) fxSel.value = q;
    const lobbyFxSel = document.getElementById('lobby-fx-select') as HTMLSelectElement | null;
    if (lobbyFxSel && lobbyFxSel.value !== q) lobbyFxSel.value = q;
    if (this.hudFxEl) {
      this.hudFxEl.textContent =
        q === 'quality'
          ? 'ULTRA'
          : q === 'high'
            ? 'HIGH'
            : q === 'balanced'
              ? 'MEDIUM'
              : 'PERFORMANCE';
    }
    if (this.renderer && this.sunLight) {
      const dpr = window.devicePixelRatio || 1;
      const pr =
        q === 'quality'
          ? Math.min(dpr, 2)
          : q === 'high'
            ? Math.min(dpr, 1.5)
            : q === 'balanced'
              ? Math.min(dpr, 1.25)
              : 1;
      this.baseDpr = pr;
      this.drsScale = 1.0;
      this.renderer.setPixelRatio(this.baseDpr * this.drsScale);
      this.postfx?.setSize(window.innerWidth, window.innerHeight);
      const enableShadows = q !== 'performance';
      this.sunLight.castShadow = enableShadows;
      this.renderer.shadowMap.enabled = enableShadows;
      // Keep one crisp 1536px shadow map across Medium/High/Ultra so toggling FX (P)
      // never disposes and reallocates the GPU shadow framebuffer mid-frame.
      const sm = q === 'performance' ? 1024 : 1536;
      if (this.sunLight.shadow.mapSize.x !== sm) {
        this.sunLight.shadow.mapSize.set(sm, sm);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
        this.sunLight.shadow.needsUpdate = true;
      }
    }
  }

  private applyMonsoonState(raining: boolean): void {
    if (this.monsoon.active !== raining) {
      this.monsoon.toggle();
    }
    this.sound.unlock();
    this.sound.setMonsoonRain(raining);
    this.gta.setMonsoonActive(raining);
    this.wet.setWet(raining);
    this.clouds.setStormy(raining ? 1 : 0);
    this.clouds.setLook(
      (['morning', 'noon', 'sunset', 'night'] as const)[this.timeOfDayIndex],
      this.sunDirection,
    );
  }

  private applyTimeOfDay(): void {
    const skyUniforms = this.sky.material.uniforms;
    const isNight = this.timeOfDayIndex === 3;
    const isSunset = this.timeOfDayIndex === 2;
    this.world.setNightMode(isNight || isSunset);
    this.landmarks?.setNightMode(isNight || isSunset);
    this.scene.environmentIntensity = isNight ? 0.55 : isSunset ? 0.85 : 1.05;

    if (this.timeOfDayIndex === 0) {
      this.sky.visible = true;
      this.scene.background = null;
      this.hemiLight.color.setHex(0xfff5e4);
      // Morning East (+X): shadows stretch West
      const phi = THREE.MathUtils.degToRad(90 - 28);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(90));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 3.6;
      skyUniforms['rayleigh'].value = 2.4;
      this.sunLight.color.setHex(0xfff2d6);
      this.sunLight.intensity = 1.65;
      this.hemiLight.intensity = 0.52;
      this.scene.fog = new THREE.FogExp2(0xb9cbd0, 0.0028);
      this.renderer.toneMappingExposure = 0.76;
    } else if (this.timeOfDayIndex === 1) {
      this.sky.visible = true;
      this.scene.background = null;
      this.hemiLight.color.setHex(0xfff5e4);
      // Noon South (+Z): crisp overhead South-side shadows pointing North
      const phi = THREE.MathUtils.degToRad(90 - 56);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(180));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 3.0;
      skyUniforms['rayleigh'].value = 2.6;
      this.sunLight.color.setHex(0xffffff);
      this.sunLight.intensity = 1.75;
      this.hemiLight.intensity = 0.55;
      this.scene.fog = new THREE.FogExp2(0xd8d0bc, 0.0028);
      this.renderer.toneMappingExposure = 0.78;
    } else if (this.timeOfDayIndex === 2) {
      this.sky.visible = true;
      this.scene.background = null;
      this.hemiLight.color.setHex(0xffe1c2);
      // Golden Sunset West (-X): long shadows pointing East
      const phi = THREE.MathUtils.degToRad(90 - 10);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(270));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 8.0;
      skyUniforms['rayleigh'].value = 3.0;
      this.sunLight.color.setHex(0xff9b54);
      this.sunLight.intensity = 1.5;
      this.hemiLight.intensity = 0.45;
      this.scene.fog = new THREE.FogExp2(0xd99b72, 0.0032);
      this.renderer.toneMappingExposure = 0.92;
    } else {
      // Night North (-Z): rich Navy Blue night sky with cool moonlight shadows
      this.sky.visible = false;
      this.scene.background = new THREE.Color(0x0a1a3a);
      const phi = THREE.MathUtils.degToRad(90 - 24);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(0));
      skyUniforms['sunPosition'].value.set(0, -0.2, -1);
      this.sunLight.color.setHex(0x7aa4e0);
      this.sunLight.intensity = 0.42;
      this.hemiLight.color.setHex(0x284b8c);
      this.hemiLight.intensity = 0.34;
      this.scene.fog = new THREE.FogExp2(0x0b1c3d, 0.0028);
      this.renderer.toneMappingExposure = 0.85;
    }
    this.skyAtmosphere?.updateTimeOfDay(this.timeOfDayIndex, this.sunDirection);

    // The probe has to follow the sun, or night keeps reflecting midday.
    this.refreshEnvironment();

    // Clouds take the same sun vector the Sky shader and the directional light
    // use, so the lit side of a puff is the side the sun is actually on.
    this.clouds?.setLook(
      (['morning', 'noon', 'sunset', 'night'] as const)[this.timeOfDayIndex],
      this.sunDirection,
    );

    // Bright things should bloom hard at night and barely at noon, or the
    // midday sky washes the whole frame out. Morning, noon, sunset, night.
    const glowByTimeOfDay = [0.06, 0.03, 0.38, 0.78];
    this.postfx.setGlowFactor(glowByTimeOfDay[this.timeOfDayIndex]);
  }

  private updateHeadlight(): void {
    const av = this.activeVehicle;
    if (this.hudBeamBadge) {
      const badgeKey =
        this.mode !== 'driving' || this.headlightMode === 0
          ? 'off'
          : this.headlightMode === 1
            ? 'low'
            : 'high';
      if (badgeKey !== this.headlightBadgeCache) {
        this.headlightBadgeCache = badgeKey;
        if (badgeKey === 'off') {
          this.hudBeamBadge.textContent = 'LIGHTS OFF';
          this.hudBeamBadge.className = 'beam-badge off';
        } else if (badgeKey === 'low') {
          this.hudBeamBadge.textContent = 'LOW BEAM';
          this.hudBeamBadge.className = 'beam-badge low';
        } else {
          this.hudBeamBadge.textContent = 'HIGH BEAM';
          this.hudBeamBadge.className = 'beam-badge high';
        }
      }
    }

    if (this.mode !== 'driving' || !av || this.headlightMode === 0) {
      this.headlightL.intensity = 0;
      this.headlightR.intensity = 0;
      this.headBounceLight.intensity = 0;
      return;
    }

    const half = av.definition.spec.half;
    this.hlFwd.set(Math.sin(av.yaw), 0, Math.cos(av.yaw));
    this.hlRight.set(Math.cos(av.yaw), 0, -Math.sin(av.yaw));
    const frontOffset = half[2] * 0.96;
    const sideOffset = half[0] * 0.64;
    const isBus = av.definition.id === 'bus' || av.definition.id === 'bus-v2';
    const height = isBus ? 1.05 : half[1] * 0.68;

    const isLowLight = this.timeOfDayIndex >= 2;
    const isHighBeam = this.headlightMode === 2;
    const spotPower = isBus
      ? isHighBeam
        ? isLowLight ? 680 : 340
        : isLowLight ? 290 : 145
      : isHighBeam
        ? isLowLight ? 520 : 260
        : isLowLight ? 225 : 110;
    const spotDist = isBus ? (isHighBeam ? 250 : 115) : isHighBeam ? 175 : 85;
    const spotAngle = isHighBeam ? Math.PI / 5.4 : Math.PI / 3.8;
    const spotPenumbra = isHighBeam ? 0.55 : 0.78;
    const spotDecay = isBus ? (isHighBeam ? 1.05 : 1.3) : 1.45;
    const aimDist = isBus ? (isHighBeam ? 90 : 34) : isHighBeam ? 62 : 24;
    const aimDrop = isHighBeam ? -0.55 : -1.75;

    for (const [spot, side] of [
      [this.headlightL, -1],
      [this.headlightR, 1],
    ] as const) {
      spot.distance = spotDist;
      spot.angle = spotAngle;
      spot.penumbra = spotPenumbra;
      spot.decay = spotDecay;
      spot.position
        .copy(av.group.position)
        .addScaledVector(this.hlFwd, frontOffset)
        .addScaledVector(this.hlRight, side * sideOffset);
      spot.position.y += height;

      spot.target.position.copy(spot.position).addScaledVector(this.hlFwd, aimDist);
      spot.target.position.y += aimDrop;
      spot.intensity = spotPower;
    }

    // Specular road-bounce & hood-glint light when headlights are active
    this.headBounceLight.position
      .copy(av.group.position)
      .addScaledVector(this.hlFwd, frontOffset + (isHighBeam ? 7.5 : 4.2));
    this.headBounceLight.position.y += 0.75;
    this.headBounceLight.distance = isBus ? (isHighBeam ? 44 : 28) : isHighBeam ? 34 : 22;
    this.headBounceLight.intensity = isHighBeam ? (isLowLight ? 36 : 16) : isLowLight ? 16 : 7;
  }

  private updateAITraffic(dt: number): void {
    const innerPerimeter = 2 * (164 + 200);
    const outerPerimeter = 4 * 360;
    const rajpathLen = 2 * 340;
    const fatakClosed = Boolean(
      (this.landmarks as unknown as { isFatakClosed?: () => boolean }).isFatakClosed?.(),
    );

    for (const ai of this.aiTraffic) {
      if (ai.knockTimer > 0) {
        ai.knockTimer -= dt;
        ai.mesh.group.position.x += ai.vx * dt;
        ai.mesh.group.position.z += ai.vz * dt;
        ai.vy -= 22 * dt;
        ai.mesh.group.position.y += ai.vy * dt;
        if (ai.mesh.group.position.y < 0) {
          ai.mesh.group.position.y = 0;
          ai.vy = Math.abs(ai.vy) * 0.35;
          ai.vx *= 0.72;
          ai.vz *= 0.72;
        }
        ai.mesh.group.rotation.y += ai.vYaw * dt;
        if (ai.knockTimer <= 0) {
          ai.knockTimer = 0;
          ai.speed = ai.baseSpeed * 0.5;
          ai.mesh.group.position.y = 0;
        }
        continue;
      }

      const perimeter =
        ai.route === 'outer' ? outerPerimeter : ai.route === 'rajpath' ? rajpathLen : innerPerimeter;

      // Sample current pose before advancing to check Railway Fatak yield
      const curPose = this.sampleAIRoute(ai.route, ai.progress);
      const dxFatak = -128 - curPose.x;
      const dzFatak = 14 - curPose.z;
      const distFatak = Math.hypot(dxFatak, dzFatak);
      const fwdDot = dxFatak * Math.sin(curPose.yaw) + dzFatak * Math.cos(curPose.yaw);
      const shouldYield = fatakClosed && distFatak < 16 && distFatak > 3.5 && fwdDot > 0;

      if (shouldYield) {
        ai.speed = Math.max(0, ai.speed - 28 * dt);
      } else {
        ai.speed = Math.min(ai.baseSpeed, ai.speed + 18 * dt);
      }

      ai.progress = (ai.progress + (ai.speed * dt) / perimeter) % 1;
      const nextPose = this.sampleAIRoute(ai.route, ai.progress);
      ai.mesh.group.position.set(nextPose.x, 0, nextPose.z);
      ai.mesh.group.rotation.y = nextPose.yaw;
      ai.mesh.yaw = nextPose.yaw;
      ai.mesh.speed = ai.speed;
      ai.mesh.applyVisualWheels(dt);
    }
  }

  private sampleAIRoute(
    route: 'inner' | 'outer' | 'rajpath',
    progress: number,
  ): { x: number; z: number; yaw: number } {
    if (route === 'outer') {
      // Outer Ring Expressway (±180m) passing through the Toll Plaza at (-90, -180)
      const perimeter = 4 * 360;
      const d = progress * perimeter;
      if (d < 360) return { x: -180 + d, z: -180, yaw: Math.PI / 2 };
      if (d < 720) return { x: 180, z: -180 + (d - 360), yaw: 0 };
      if (d < 1080) return { x: 180 - (d - 720), z: 180, yaw: -Math.PI / 2 };
      return { x: -180, z: 180 - (d - 1080), yaw: Math.PI };
    }
    if (route === 'rajpath') {
      // East-West Rajpath loop (z = 11 / 17) crossing Railway Fatak at (-128, 14)
      const d = progress * 680;
      if (d < 340) return { x: -170 + d, z: 11, yaw: Math.PI / 2 };
      return { x: 170 - (d - 340), z: 17, yaw: -Math.PI / 2 };
    }
    // Inner Perimeter rectangle: (-82,-104) -> (82,-104) -> (82,96) -> (-82,96)
    const perimeter = 2 * (164 + 200);
    const d = progress * perimeter;
    if (d < 164) return { x: -82 + d, z: -104, yaw: Math.PI / 2 };
    if (d < 364) return { x: 82, z: -104 + (d - 164), yaw: 0 };
    if (d < 528) return { x: 82 - (d - 364), z: 96, yaw: -Math.PI / 2 };
    return { x: -82, z: 96 - (d - 528), yaw: Math.PI };
  }

  private updateMinimap(): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const av = this.activeVehicle;
    const focus = this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    this.renderRadar(ctx, 176, focus.x, focus.z, 176 / 210);
  }

  /**
   * Shared radar painter for the HUD minimap and the fullscreen explore
   * map: draws the world at `scale` px/m centred on (viewX, viewZ).
   */
  private renderRadar(
    ctx: CanvasRenderingContext2D,
    size: number,
    viewX: number,
    viewZ: number,
    scale: number,
  ): void {
    const u = size / 176; // UI-scale factor for fonts / pins / rings
    const lw = (w: number) => (w * scale * 210) / 176; // road stroke width
    const toMap = (wx: number, wz: number): [number, number] => [
      size / 2 + (wx - viewX) * scale,
      size / 2 + (wz - viewZ) * scale,
    ];

    ctx.clearRect(0, 0, size, size);
    const bgGrad = ctx.createRadialGradient(size / 2, size / 2, 10 * u, size / 2, size / 2, size * 0.72);
    bgGrad.addColorStop(0, '#102038');
    bgGrad.addColorStop(1, '#060c18');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size, size);

    // Thar Desert sand patches under the road network
    ctx.fillStyle = 'rgba(194, 158, 96, 0.22)';
    const sandPatches: Array<[number, number, number, number]> = [
      [0, -270, 704, 164],
      [-115, 270, 474, 164],
      [-292.5, 0, 119, 376],
      [270, 82, 164, 540],
    ];
    for (const [cx, cz, w, d] of sandPatches) {
      const [mx, my] = toMap(cx, cz);
      ctx.fillRect(mx - (w * scale) / 2, my - (d * scale) / 2, w * scale, d * scale);
    }

    // Subtle radar rings & grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = Math.max(1, u);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 42 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 76 * u, 0, Math.PI * 2);
    ctx.stroke();

    const drawRoad = (x1: number, z1: number, x2: number, z2: number, w: number, color = '#475569') => {
      const [mx1, my1] = toMap(x1, z1);
      const [mx2, my2] = toMap(x2, z2);
      ctx.strokeStyle = color;
      ctx.lineWidth = lw(w);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(mx1, my1);
      ctx.lineTo(mx2, my2);
      ctx.stroke();
    };

    // Full City Road Network + Rajasthan Outer Desert Ring + POI Boulevards + Airport + Waterfront
    drawRoad(-440, 14, 440, 14, 8.5); // Main East-West Rajpath + Waterfront Bridge + Desert Highway
    drawRoad(82, 54, 166, 54, 7.5); // Flyover <-> 2km Airport & Terminal connector
    drawRoad(0, -360, 0, 360, 8.5); // North-South India Gate Avenue + Outer Connectors
    drawRoad(-82, -104, 82, -104, 7.5); // Inner North Perimeter
    drawRoad(-82, 96, 82, 96, 7.5); // Inner South Perimeter
    drawRoad(-82, -104, -82, 96, 7.5); // Inner West Perimeter
    drawRoad(82, -104, 82, 96, 7.5); // Inner East Perimeter
    // Outer Ring Expressway (±180m)
    drawRoad(-180, -180, 180, -180, 9.5);
    drawRoad(-180, 180, 180, 180, 9.5);
    drawRoad(-180, -180, -180, 180, 9.5);
    drawRoad(180, -180, 180, 180, 9.5);
    // Heritage Ring Road (±360m)
    drawRoad(-360, -360, 360, -360, 7.5, '#d97706');
    drawRoad(-360, 360, 360, 360, 7.5, '#d97706');
    drawRoad(-360, -360, -360, 360, 7.5, '#d97706');
    drawRoad(360, -360, 360, 360, 7.5, '#d97706');
    // POI Boulevard Spurs
    drawRoad(-360, -236, -180, -236, 6.5);
    drawRoad(-260, -236, -260, -180, 6.5);
    drawRoad(180, -215, 360, -215, 6.5);
    drawRoad(180, 202, 360, 202, 6.5);
    // Railway Fatak Track (North-South at x = -128)
    drawRoad(-128, -156, -128, 184, 3.5, '#78716c');
    // Marine Drive Water Strip
    drawRoad(-222, -218, -222, 218, 22, '#0369a1');
    drawRoad(135, 0, 135, 2000, 13, '#64748b'); // 2 km Airport Runway
    drawRoad(100, -110, 100, 110, 4.5, '#0284c7'); // Metro Train Viaduct
    drawRoad(108, 54, 108, 96, 4.5, '#f59e0b'); // Metro Flyover Access Ramp
    // Rajasthan Thar Desert raised highways (sandy tint)
    drawRoad(-350, -300, 350, -300, 8, '#8a7a5c'); // Thar Desert Highway
    drawRoad(-350, 300, 120, 300, 8, '#8a7a5c'); // South Desert Highway
    drawRoad(-240, -352, -240, -188, 6.5, '#8a7a5c'); // West Desert Link
    drawRoad(240, -352, 240, -188, 6.5, '#8a7a5c'); // East Desert Link

    // Landmarks & Buildings Silhouettes
    const [tx, ty] = toMap(0, -64);
    ctx.fillStyle = 'rgba(248, 250, 252, 0.24)';
    ctx.fillRect(tx - 15 * u, ty - 15 * u, 30 * u, 30 * u);
    const [pkx, pky] = toMap(31, 104);
    ctx.fillStyle = 'rgba(34, 197, 94, 0.25)';
    ctx.fillRect(pkx - 15 * u, pky - 12 * u, 30 * u, 24 * u);

    // North Gateway Highway -> Yas Marina F1 Circuit
    drawRoad(0, -360, 0, -550, 9.5, '#1e293b');

    // Shortest-path GPS Route on road graph to Yas Marina F1 (0, -620)
    const gpsFocus = this.mode === 'driving' && this.activeVehicle ? this.activeVehicle.group.position : this.player.group.position;
    const gpsDistToF1 = Math.hypot(gpsFocus.x - 0, gpsFocus.z + 620);
    if (gpsDistToF1 > 145) {
      const routePts = this.computeShortestRoadPath(gpsFocus.x, gpsFocus.z, 0, -620);
      if (routePts.length >= 2) {
        ctx.save();
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = Math.max(2.5, 4.2 * u);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([7 * u, 5 * u]);
        ctx.beginPath();
        const [sx, sy] = toMap(routePts[0][0], routePts[0][1]);
        ctx.moveTo(sx, sy);
        for (let i = 1; i < routePts.length; i++) {
          const [px, py] = toMap(routePts[i][0], routePts[i][1]);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    // Landmark Pins
    const drawPin = (wx: number, wz: number, bg: string, label: string) => {
      const [mx, my] = toMap(wx, wz);
      if (mx < -10 * u || mx > size + 10 * u || my < -10 * u || my > size + 10 * u) return;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(mx, my, 7.5 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.max(8, 8 * u)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my + 0.5 * u);
    };
    drawPin(0, 114, '#fb923c', 'GATE');
    drawPin(56, 68, '#f97316', 'FUEL');
    drawPin(-140, -140, '#0ea5e9', 'H2');
    drawPin(166, 54, '#6366f1', 'AIR');
    drawPin(0, -14, '#ff6b00', 'RAM');
    drawPin(0, 118, '#d97706', 'IG');
    drawPin(275, 48, '#16a34a', 'P');
    drawPin(-96, 0, '#6366f1', 'FLY');
    drawPin(135, 24, '#0284c7', 'AIR');
    drawPin(0, 228, '#eab308', 'TOLL');
    drawPin(228, 14, '#ef4444', 'RAIL');
    drawPin(-260, -260, '#ec4899', 'HAWA');
    drawPin(265, 250, '#22c55e', 'STAD');
    drawPin(260, -240, '#f59e0b', 'CHAR');
    drawPin(168, 212, '#0ea5e9', 'HELI');
    drawPin(270, 95, '#14b8a6', 'COBBLE');
    drawPin(0, -640, '#dc2626', 'F1');
    drawPin(-156, 56, '#dc2626', 'TAJ H');
    drawPin(-42, -138, '#38bdf8', 'TWIN');

    const drawDot = (wx: number, wz: number, color: string, r: number) => {
      const [mx, my] = toMap(wx, wz);
      if (mx < 2 * u || mx > size - 2 * u || my < 2 * u || my > size - 2 * u) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(mx, my, r * u, 0, Math.PI * 2);
      ctx.fill();
    };
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.group.visible) continue;
      const isActive = i === this.activeIndex;
      const dotColor = v.isBurning
        ? '#ef4444'
        : isActive
          ? '#22c55e'
          : v.isAircraft
            ? '#38bdf8'
            : '#ff8c00';
      drawDot(
        v.group.position.x,
        v.group.position.z,
        dotColor,
        isActive ? 4.0 : v.isAircraft ? 3.8 : 3.0,
      );
    }

    this.br.drawOnMinimap(ctx, toMap, scale);

    // Online Friends on Minimap (dot + name, or edge arrow + distance if off-map)
    const friends = this.mp.getRemoteMapPositions();
    for (const f of friends) {
      const [fx, fy] = toMap(f.x, f.z);
      const pad = 12 * u;
      const inBounds = fx >= pad && fx <= size - pad && fy >= pad && fy <= size - pad;
      const distM = Math.round(Math.hypot(f.x - viewX, f.z - viewZ));
      const shortName = f.name.slice(0, 8);

      if (inBounds) {
        ctx.fillStyle = 'rgba(236, 72, 153, 0.38)';
        ctx.beginPath();
        ctx.arc(fx, fy, 9.5 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f472b6';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8 * u;
        ctx.beginPath();
        ctx.arc(fx, fy, 5.0 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.font = `bold ${Math.max(10, 12 * u)}px sans-serif`;
        const tw = ctx.measureText(shortName).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(fx - tw / 2 - 4 * u, fy - 22 * u, tw + 8 * u, 15 * u);
        ctx.fillStyle = '#fde047';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(shortName, fx, fy - 14.5 * u);
      } else {
        const cx = Math.max(pad, Math.min(size - pad, fx));
        const cy = Math.max(pad, Math.min(size - pad, fy));
        const ang = Math.atan2(fy - size / 2, fx - size / 2);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        ctx.scale(u, u);
        ctx.fillStyle = '#f472b6';
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(-5, 5);
        ctx.lineTo(-5, -5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        const edgeLabel = `${shortName} ${distM}m`;
        ctx.font = `bold ${Math.max(10, 11 * u)}px sans-serif`;
        const tw = ctx.measureText(edgeLabel).width;
        const ly = cy + (cy > size / 2 ? -14 * u : 14 * u);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(cx - tw / 2 - 4 * u, ly - 7.5 * u, tw + 8 * u, 15 * u);
        ctx.fillStyle = '#fde047';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(edgeLabel, cx, ly);
      }
    }

    // Player directional heading arrow (at the player/vehicle position —
    // which is the centre of the HUD radar and a marker on the big map)
    const av = this.activeVehicle;
    const marker = this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    const heading = this.mode === 'driving' && av ? av.yaw : this.player.yaw;
    const [ax, ay] = toMap(marker.x, marker.z);
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(-heading + Math.PI);
    ctx.scale(u, u);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // N / S / E / W Compass
    ctx.fillStyle = 'rgba(255, 153, 51, 0.9)';
    ctx.font = `bold ${Math.max(9, 9 * u)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('N', size / 2, 9 * u);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
    ctx.fillText('S', size / 2, size - 7 * u);
    ctx.fillText('W', 8 * u, size / 2 + 3 * u);
    ctx.fillText('E', size - 8 * u, size / 2 + 3 * u);
  }

  /**
   * Dijkstra shortest-path router over the city & highway junction graph so
   * players see live turn-by-turn GPS directions to Yas Marina F1 on the radar.
   */
  private computeShortestRoadPath(
    startX: number,
    startZ: number,
    destX: number,
    destZ: number,
  ): Array<[number, number]> {
    const nodes: Array<[number, number]> = [
      [0, 14], [82, 14], [180, 14], [270, 14], [-82, 14], [-180, 14],
      [0, -104], [82, -104], [-82, -104],
      [0, -180], [180, -180], [-180, -180],
      [0, -360], [180, -360], [-180, -360],
      [0, -440], [0, -620],
      [0, 96], [82, 96], [-82, 96],
      [0, 180], [180, 180], [-180, 180],
    ];
    const edges: Array<[number, number]> = [
      [0, 1], [1, 2], [2, 3], [0, 4], [4, 5],
      [1, 7], [4, 8], [6, 7], [6, 8],
      [6, 9], [9, 10], [9, 11], [2, 10], [5, 11], [7, 10], [8, 11],
      [9, 12], [12, 13], [12, 14], [10, 13], [11, 14],
      [12, 15], [15, 16],
      [0, 17], [17, 18], [17, 19], [1, 18], [4, 19],
      [17, 20], [20, 21], [20, 22], [2, 21], [5, 22],
    ];

    const findNearest = (x: number, z: number): number => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        const d = Math.hypot(nodes[i][0] - x, nodes[i][1] - z);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    };

    const sIdx = findNearest(startX, startZ);
    const dIdx = findNearest(destX, destZ);
    const n = nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const vis = new Array<boolean>(n).fill(false);
    dist[sIdx] = 0;

    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      for (let i = 0; i < n; i++) {
        if (!vis[i] && (u === -1 || dist[i] < dist[u])) u = i;
      }
      if (u === -1 || u === dIdx || dist[u] === Infinity) break;
      vis[u] = true;
      for (const [a, b] of edges) {
        const v = a === u ? b : b === u ? a : -1;
        if (v === -1 || vis[v]) continue;
        const w = Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]);
        if (dist[u] + w < dist[v]) {
          dist[v] = dist[u] + w;
          prev[v] = u;
        }
      }
    }

    const path: Array<[number, number]> = [];
    for (let cur = dIdx; cur !== -1; cur = prev[cur]) {
      path.push(nodes[cur]);
    }
    path.reverse();
    return [[startX, startZ], ...path];
  }

  /** Wire up the fullscreen explore map: minimap click opens it. */
  private setupBigMap(): void {
    const overlay = document.getElementById('map-overlay');
    const closeBtn = document.getElementById('map-close');
    if (!overlay || !this.bigMapCanvas) return;

    this.minimapCanvas?.classList.add('clickable');
    this.minimapCanvas?.addEventListener('click', () => this.openBigMap());
    closeBtn?.addEventListener('click', () => this.closeBigMap());
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeBigMap();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.bigMapOpen) this.closeBigMap();
    });

    const canvas = this.bigMapCanvas;
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.bigMapOpen) return;
        const rect = canvas.getBoundingClientRect();
        const mx = ((e.clientX - rect.left) * canvas.width) / rect.width;
        const my = ((e.clientY - rect.top) * canvas.height) / rect.height;
        this.zoomBigMap(Math.exp(-e.deltaY * 0.0012), mx, my);
      },
      { passive: false },
    );
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.bigMapOpen) return;
      canvas.setPointerCapture(e.pointerId);
      this.bigMapDrag = { x: e.clientX, y: e.clientY, cx: this.bigMapCX, cz: this.bigMapCZ };
    });
    canvas.addEventListener('pointermove', (e) => {
      const d = this.bigMapDrag;
      if (!d || !this.bigMapOpen) return;
      const rect = canvas.getBoundingClientRect();
      const k = canvas.width / rect.width;
      const scale = this.bigMapScale();
      this.bigMapCX = d.cx - ((e.clientX - d.x) * k) / scale;
      this.bigMapCZ = d.cz - ((e.clientY - d.y) * k) / scale;
      this.clampBigMapView();
      this.renderBigMap();
    });
    const endDrag = () => {
      this.bigMapDrag = null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  private bigMapScale(): number {
    // Fit the whole ±440m world (plus margin) at zoom 1.
    return (this.bigMapCanvas ? this.bigMapCanvas.width : 760) * (this.bigMapZoom / 960);
  }

  private clampBigMapView(): void {
    const scale = this.bigMapScale();
    const half = this.bigMapCanvas ? this.bigMapCanvas.width / 2 / scale : 480;
    const lim = Math.max(0, 470 - half);
    this.bigMapCX = THREE.MathUtils.clamp(this.bigMapCX, -lim, lim);
    this.bigMapCZ = THREE.MathUtils.clamp(this.bigMapCZ, -lim, lim);
  }

  private openBigMap(): void {
    const overlay = document.getElementById('map-overlay');
    if (!overlay || !this.bigMapCanvas) return;
    this.bigMapOpen = true;
    overlay.hidden = false;
    const av = this.activeVehicle;
    const p = this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    this.bigMapCX = p.x;
    this.bigMapCZ = p.z;
    this.bigMapZoom = 1;
    this.clampBigMapView();
    this.input.uiBlocked = true;
    this.renderBigMap();
  }

  private closeBigMap(): void {
    const overlay = document.getElementById('map-overlay');
    this.bigMapOpen = false;
    if (overlay) overlay.hidden = true;
    this.bigMapDrag = null;
    this.input.uiBlocked = false;
  }

  private zoomBigMap(factor: number, mx: number, my: number): void {
    const canvas = this.bigMapCanvas;
    if (!canvas) return;
    // Keep the world point under the cursor pinned while zooming.
    const s0 = this.bigMapScale();
    const wx = this.bigMapCX + (mx - canvas.width / 2) / s0;
    const wz = this.bigMapCZ + (my - canvas.height / 2) / s0;
    this.bigMapZoom = THREE.MathUtils.clamp(this.bigMapZoom * factor, 1, 8);
    const s1 = this.bigMapScale();
    this.bigMapCX = wx - (mx - canvas.width / 2) / s1;
    this.bigMapCZ = wz - (my - canvas.height / 2) / s1;
    this.clampBigMapView();
    this.renderBigMap();
  }

  private renderBigMap(): void {
    const ctx = this.bigMapCtx;
    if (!ctx || !this.bigMapCanvas || !this.bigMapOpen) return;
    this.renderRadar(ctx, this.bigMapCanvas.width, this.bigMapCX, this.bigMapCZ, this.bigMapScale());
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    cancelAnimationFrame(this.animFrameId);
    window.removeEventListener('resize', this.onResize);
    this.input.dispose();
    this.driftMarks.dispose();
    this.tireSplashes.dispose();
    this.sound.dispose();
    this.ytPlayer?.dispose();
    this.gta.dispose();
    this.yasRace.dispose();
    this.missions.dispose();
    this.garage.dispose();
    this.postfx.dispose();
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.customWeaponSystem?.dispose();
    this.auctionClient?.dispose();
    this.voice.dispose();
    await this.mp.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
