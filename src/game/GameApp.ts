import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { SoundManager } from '../audio/SoundManager';
import { AutoRickshaw } from '../entities/AutoRickshaw';
import { MaleCharacter } from '../entities/MaleCharacter';
import { PedestrianCrowd, type VehicleProbe } from '../entities/PedestrianCrowd';
import { Vehicle, type VehicleDefinition } from '../entities/Vehicle';
import { VEHICLE_CATALOGUE, VEHICLE_SPAWNS } from '../entities/vehicle/VehicleCatalogue';
import { InputManager } from '../input/InputManager';
import { MAX_PLAYERS_PER_ROOM, MultiplayerClient } from '../net/MultiplayerClient';
import { VoiceChat } from '../net/VoiceChat';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import type { PlayerMode } from '../types';
import { CityLandmarks } from '../world/CityLandmarks';
import { CloudLayer } from '../world/CloudLayer';
import { IndiaWorld } from '../world/IndiaWorld';
import { MonsoonWeather } from '../world/MonsoonWeather';
import { SkyAtmosphere } from '../world/SkyAtmosphere';
import { WetSurfaces } from '../world/WetSurfaces';
import { DriftMarks } from './DriftMarks';
import { GtaSystems, type TeleportSpot } from './GtaSystems';
import { PostFX } from './PostFX';

const FIXED_DT = 1 / 60;

/** Audio profile the engine synth uses, chosen by vehicle class. */
type EngineProfile = 'rickshaw' | 'car' | 'bus' | null;

function engineProfileFor(v: Vehicle | null): EngineProfile {
  if (!v) return null;
  if (v.definition.id === 'auto' || v.definition.id === 'minitruck') return 'rickshaw';
  if (v.definition.id === 'bus') return 'bus';
  return 'car';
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
  private readonly hlFwd = new THREE.Vector3();
  private readonly hlRight = new THREE.Vector3();
  private timeOfDayIndex = 0; // 0: Morning East, 1: Noon South, 2: Sunset West, 3: Night North
  private sound = new SoundManager();
  private aiTraffic: Array<{ mesh: AutoRickshaw; progress: number; speed: number }> = [];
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

  /** Every drivable vehicle in the world. */
  private vehicles: Vehicle[] = [];
  /** Index into `vehicles` of the car being driven, or -1 on foot. */
  private activeIndex = -1;
  private speedCheatEnabled = false;
  private speedCheatTuning = { accelerationMps2: 700 / 3.6, maxSpeedMps: 2000 / 3.6 };
  private wastedTimer = 0;
  private cameraViewIndex = 0; // 0: Chase, 1: Close, 2: Hood/Cockpit, 3: Top-Down
  private input: InputManager;
  private mp: MultiplayerClient;
  private voice!: VoiceChat;

  private mode: PlayerMode = 'foot';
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
  private smoothedCamDist = 9.0;

  // Entry / exit transition
  private transitionStartPos = new THREE.Vector3();
  private transitionDoorPos = new THREE.Vector3();
  private transitionSeatPos = new THREE.Vector3();
  private transitionStartYaw = 0;
  private transitionEndYaw = 0;
  private transitionVehicle: Vehicle | null = null;
  private transitionDoorSide = 1;
  private doorClosed = false;
  private ridingBusRemoteId: string | null = null;
  private slapEffects: Array<{ ring: THREE.Mesh; age: number }> = [];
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
  private giantOrbs: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; cooldown: number }> = [];

  // Flip recovery
  private flipTimer = 0;

  private hudModeEl = document.getElementById('hud-mode')!;
  private hudSpeedEl = document.getElementById('hud-speed')!;
  private hudFpsEl = document.getElementById('hud-fps')!;
  private hudGearEl = document.getElementById('hud-gear');
  private hudNitroEl = document.getElementById('hud-nitro');
  private hudRpmBarEl = document.getElementById('hud-rpm-bar');
  private speedArcEl = document.getElementById('speed-arc') as SVGPathElement | null;
  private minimapAccum = 0;
  private interactPromptEl = document.getElementById('interact-prompt')!;
  private crosshairEl = document.getElementById('crosshair');
  private minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement | null;
  private minimapCtx = this.minimapCanvas ? this.minimapCanvas.getContext('2d') : null;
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

  constructor(container: HTMLElement, playerName: string) {
    this.playerName = playerName;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xc7dce8, 0.0038);
    this.driftMarks = new DriftMarks();
    this.scene.add(this.driftMarks.group);

    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 950);
    this.setupSkyAndLighting();

    // Built after the sky so the first frame already has the full chain.
    this.postfx = new PostFX(this.renderer, this.scene, this.camera, 'balanced');
    this.postfx.setSize(window.innerWidth, window.innerHeight);
    this.updateFxHud();

    this.gta = new GtaSystems((spot) => this.teleportTo(spot));
    this.input = new InputManager(this.renderer.domElement);
    this.mp = new MultiplayerClient(
      this.scene,
      (count, statusText) => {
        this.hudPlayersEl.textContent = `${count}/${MAX_PLAYERS_PER_ROOM}`;
        this.hudNetStatusEl.textContent = statusText;
      },
      (attackerName, dirX, dirZ) => {
        if (this.wastedTimer > 0) return;
        if (this.mode === 'driving') this.beginExit();
        this.ridingBusRemoteId = null;
        this.player.isSeated = false;
        this.wastedTimer = 2.6;
        // Launch the slapped player into the air with proper knockback transition
        this.player.launch(dirX * 9.5, 8.8, dirZ * 9.5);
        this.sound.playSlap();
        this.gta.triggerBloodFlash(`KNOCKED OUT BY ${attackerName.toUpperCase()}!`);
        this.gta.triggerWasted();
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
    );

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
      if (this.audioMixerPanel) {
        this.audioMixerPanel.hidden = !this.audioMixerPanel.hidden;
      }
    });
    this.volGameInput?.addEventListener('input', () => {
      const pct = Number(this.volGameInput!.value);
      this.sound.setMasterVolume(pct / 100);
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

    window.addEventListener('resize', this.onResize);

    // Audio is the one subsystem a test cannot see in a screenshot, so expose
    // its state for a browser harness to assert on.
    (window as unknown as { __audio?: () => unknown }).__audio = () => this.sound.debugState();
  }

  private setupSkyAndLighting(): void {
    this.sky = new Sky();
    this.sky.scale.setScalar(500);
    this.scene.add(this.sky);

    // Inside the sky box (half-extent 250) and inside the camera's 450 far
    // plane, with room for the deck to curve down to the horizon.
    this.clouds = new CloudLayer(238);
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
    this.envSky.scale.setScalar(500);
    this.envScene.add(this.envSky);
    this.refreshEnvironment();

    this.hemiLight = new THREE.HemisphereLight(0xfff5e4, 0x566447, 0.65);
    this.scene.add(this.hemiLight);

    // Crisp 1536x1536 shadow map with tight frustum for sharp ground shadows at 120+ FPS
    this.sunLight = new THREE.DirectionalLight(0xfff0d4, 2.25);
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(100);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1536, 1536);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 200;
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

    // Dual Real Vehicle Headlights (real SpotLights only, no fake cone meshes)
    this.headlightL = new THREE.SpotLight(0xfff5dc, 0, 65, Math.PI / 3.8, 0.72, 2.0);
    this.headlightR = new THREE.SpotLight(0xfff5dc, 0, 65, Math.PI / 3.8, 0.72, 2.0);
    this.scene.add(this.headlightL, this.headlightL.target, this.headlightR, this.headlightR.target);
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

  public async start(roomCode: string): Promise<{ ok: boolean; error?: string }> {
    this.physics = await PhysicsWorld.create();
    this.mp.setPhysicsWorld(this.physics);
    this.world = new IndiaWorld(this.physics);
    this.scene.add(this.world.group);
    this.applyTimeOfDay();

    this.landmarks = new CityLandmarks(this.physics);
    this.scene.add(this.landmarks.group);
    this.monsoon = new MonsoonWeather(this.scene);

    // Collect every surface tagged as rain-reactive. Static world geometry, so
    // one pass at startup is enough; vehicles and pedestrians change per frame
    // and keep their own materials.
    this.wet.scan(this.world.group);
    this.wet.scan(this.landmarks.group);

    this.crowd = new PedestrianCrowd();
    this.scene.add(this.crowd.group);

    this.player = new MaleCharacter(this.physics);
    this.player.teleport(12, 0.15, 112);
    this.scene.add(this.player.group);

    this.spawnVehicles();

    // 2 Lightweight AI Auto-Rickshaws cruising the outer road loop
    for (const [startProg, spd] of [
      [0.12, 8.5],
      [0.62, 9.2],
    ]) {
      const aiAuto = new AutoRickshaw(0, 0);
      this.scene.add(aiAuto.group);
      this.aiTraffic.push({ mesh: aiAuto, progress: startProg, speed: spd });
    }

    // Spawn Giant Titan Power-Up Orbs
    const orbGeo = new THREE.OctahedronGeometry(0.65, 1);
    const orbMat = new THREE.MeshStandardMaterial({
      color: 0xff9933,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.8,
      metalness: 0.4,
      roughness: 0.2,
    });
    for (const [ox, oz] of [
      [0, -14],
      [-22, 14],
      [6, 52],
      [26, 14],
    ]) {
      const mesh = new THREE.Mesh(orbGeo, orbMat);
      mesh.position.set(ox, 1.35, oz);
      this.scene.add(mesh);
      this.giantOrbs.push({ mesh, basePos: new THREE.Vector3(ox, 1.35, oz), cooldown: 0 });
    }

    const res = await this.mp.connect(roomCode, this.playerName);
    if (!res.ok) {
      return res;
    }
    this.lastTime = performance.now();
    this.fpsLastUpdate = this.lastTime;
    this.loop();
    return { ok: true };
  }

  private spawnVehicles(): void {
    for (const spawn of VEHICLE_SPAWNS) {
      const def = VEHICLE_CATALOGUE.find((v: VehicleDefinition) => v.id === spawn.id);
      if (!def) continue;
      const vehicle = new Vehicle(this.physics, def, spawn.x, spawn.z, spawn.yaw, spawn.color);
      this.vehicles.push(vehicle);
      this.scene.add(vehicle.group);
    }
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

    // FPS counter
    this.fpsFrames++;
    if (now - this.fpsLastUpdate >= 500) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastUpdate));
      this.hudFpsEl.textContent = String(fps);
      this.fpsFrames = 0;
      this.fpsLastUpdate = now;
    }

    const sampled = this.input.sample();
    if (sampled.speedCheatTogglePressed) {
      this.speedCheatEnabled = !this.speedCheatEnabled;
      if (this.speedCheatPanel) this.speedCheatPanel.hidden = !this.speedCheatEnabled;
    }
    if (sampled.cameraSwitchPressed) {
      this.cameraViewIndex = (this.cameraViewIndex + 1) % 4;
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
      const fwd = new THREE.Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw));
      const hitPos = new THREE.Vector3();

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
    if (sampled.giantTogglePressed) {
      this.giantTimer = this.giantTimer > 0 ? 0 : 25;
    }
    if (sampled.postQualityPressed) {
      this.postfx.cycleQuality();
      this.updateFxHud();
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

    // Nearest drivable vehicle, measured to its door rather than its centre.
    const nearest = this.findNearestVehicle();
    // `dist` is now measured to the body surface, so this is the gap you may
    // stand off the paintwork and still reach a door.
    const nearVehicle = nearest && nearest.dist < 2.2 ? nearest.vehicle : null;

    const nearBus = this.mp.findNearestRemoteBus(this.player.group.position);

    if (this.wastedTimer > 0) {
      this.wastedTimer = Math.max(0, this.wastedTimer - frameDt);
      if (this.wastedTimer === 0) {
        this.player.teleport(0, 0.15, -10);
      }
    }

    if (sampled.interactPressed && this.player.transitionMode === 'none' && this.wastedTimer === 0) {
      if (this.ridingBusRemoteId) {
        const busPose = this.mp.getRemoteBusPose(this.ridingBusRemoteId);
        this.ridingBusRemoteId = null;
        this.player.isSeated = false;
        if (busPose) {
          this.player.teleport(busPose.pos.x + 2.2, 0.15, busPose.pos.z);
        }
      } else if (this.mode === 'foot') {
        if (nearBus) {
          this.ridingBusRemoteId = nearBus.id;
          this.player.isSeated = true;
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
      // Every vehicle steps every frame: parked cars still need to settle on
      // their suspension and get shoved if something hits them.
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const driven = this.mode === 'driving' && i === this.activeIndex;
        v.setPerformanceTuning(driven && this.speedCheatEnabled ? this.speedCheatTuning : null);
        v.step(FIXED_DT, v.controlsFromInput(sampled, driven));
      }

      if (this.ridingBusRemoteId) {
        const busPose = this.mp.getRemoteBusPose(this.ridingBusRemoteId);
        if (!busPose) {
          this.ridingBusRemoteId = null;
          this.player.isSeated = false;
        } else {
          const seatLocal = new THREE.Vector3(0.62, 0.42, 1.2).applyAxisAngle(
            new THREE.Vector3(0, 1, 0),
            busPose.yaw,
          );
          const wx = busPose.pos.x + seatLocal.x;
          const wy = busPose.pos.y + seatLocal.y;
          const wz = busPose.pos.z + seatLocal.z;
          this.player.group.position.set(wx, wy, wz);
          this.player.yaw = busPose.yaw;
          this.player.group.rotation.set(0, busPose.yaw, 0);
          this.player.playAnimation('Idle', FIXED_DT);
        }
      } else if (this.mode === 'foot') {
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
    this.player.interpolateVisual(alpha);
    for (const v of this.vehicles) v.interpolate(alpha);
    if (this.mode === 'driving' && this.activeVehicle) {
      this.driftMarks.update(this.activeVehicle);
    } else {
      this.driftMarks.update(null);
    }

    // ---- Interaction prompt -------------------------------------------------
    const showDrivePrompt =
      this.mode === 'foot' && !this.ridingBusRemoteId && (nearVehicle !== null || nearBus !== null) && this.player.transitionMode === 'none';
    const showBusExit = Boolean(this.ridingBusRemoteId);
    this.interactPromptEl.hidden = !showDrivePrompt && !showBusExit;
    if (showBusExit) {
      this.interactPromptEl.innerHTML = `Press <kbd>E</kbd> to Exit Bus`;
    } else if (showDrivePrompt) {
      this.interactPromptEl.innerHTML = nearBus
        ? `Press <kbd>E</kbd> to Ride ${nearBus.name}'s Bus`
        : `Press <kbd>E</kbd> to Drive ${nearVehicle!.definition.prompt}`;
    }

    // ---- HUD ---------------------------------------------------------------
    const av = this.activeVehicle;
    const ridingBusPose = this.ridingBusRemoteId ? this.mp.getRemoteBusPose(this.ridingBusRemoteId) : null;
    const speedMps =
      this.mode === 'driving' && av
        ? Math.abs(av.speed)
        : ridingBusPose
          ? Math.abs(ridingBusPose.speed)
          : this.player.speed;
    const kmh = Math.round(speedMps * 3.6);
    this.hudSpeedEl.textContent = String(kmh);
    this.hudModeEl.textContent =
      this.mode === 'driving' && av
        ? `DRIVING ${av.definition.name.toUpperCase()}`
        : ridingBusPose
          ? 'BUS PASSENGER'
          : this.player.isSprinting
            ? 'SPRINTING'
            : 'ON FOOT';
    if (this.speedArcEl) {
      const maxKmh = this.speedCheatEnabled
        ? this.speedCheatTuning.maxSpeedMps * 3.6
        : av?.definition.id === 'bus' || ridingBusPose
          ? 1000
          : 320;
      const ratio = Math.min(1, kmh / maxKmh);
      this.speedArcEl.style.strokeDashoffset = String(202 * (1 - ratio));
    }
    if (this.hudGearEl) {
      this.hudGearEl.textContent =
        this.mode === 'driving' && av
          ? av.physics.gear
          : ridingBusPose
            ? ridingBusPose.speed < -0.5
              ? 'R'
              : 'D'
            : 'P';
    }
    if (this.hudNitroEl) {
      this.hudNitroEl.classList.toggle('active', Boolean(this.mode === 'driving' && av?.isBoosting));
    }
    if (this.hudRpmBarEl) {
      const rpmPct =
        this.mode === 'driving' && av ? Math.min(100, (av.physics.rpm / 7800) * 100) : 0;
      this.hudRpmBarEl.style.width = `${rpmPct}%`;
    }

    this.updateCrosshair(frameDt);
    this.updateAITraffic(frameDt);
    this.landmarks.update(frameDt);
    const activeFocusPos =
      this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    // Safety net: never fall infinitely into void if ever out of bounds
    if (activeFocusPos.y < -12) {
      if (this.mode === 'driving' && av) {
        av.teleport(0, 1.2, 14, 0);
      } else {
        this.player.teleport(0, 0.5, 14);
      }
    }
    this.skyAtmosphere.update(frameDt);
    this.updateSlapEffects(frameDt);
    this.updateDebris(frameDt);
    this.monsoon.update(frameDt, activeFocusPos);
    this.wet.update(frameDt);
    this.clouds.update(frameDt);
    this.updateGiantPower(frameDt, activeFocusPos);
    this.crowd.update(frameDt, activeFocusPos, Boolean(sampled.hornPressed));

    // ---- Bulldozer Demolition & Front-Blade Instant Kill -----------------
    if (this.mode === 'driving' && av && av.definition.id === 'bulldozer') {
      const fwdX = Math.sin(av.yaw);
      const fwdZ = Math.cos(av.yaw);
      const bladeX = av.group.position.x + fwdX * 3.0;
      const bladeZ = av.group.position.z + fwdZ * 3.0;

      for (const d of this.world.destructibles) {
        if (d.destroyed) continue;
        if (Math.hypot(bladeX - d.cx, bladeZ - d.cz) < d.radius + 2.4) {
          this.demolishStructure(d.id, true);
        }
      }

      const bladePos = new THREE.Vector3(bladeX, av.group.position.y, bladeZ);
      const fwdDir = new THREE.Vector3(fwdX, 0, fwdZ);
      const hitPos = new THREE.Vector3();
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

    // Check if an AI vehicle strikes the player on foot -> instant WASTED!
    if (this.mode === 'foot' && this.wastedTimer === 0 && this.player.transitionMode === 'none' && this.giantTimer === 0) {
      for (const ai of this.aiTraffic) {
        if (this.player.group.position.distanceTo(ai.mesh.group.position) < 1.65) {
          this.wastedTimer = 2.4;
          this.sound.playCrash(1.0, 'soft');
          this.gta.triggerBloodFlash('TRAFFIC IMPACT!');
          this.gta.triggerWasted();
          break;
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
    this.updateHeadlight();
    this.minimapAccum += frameDt;
    if (this.minimapAccum >= 0.066) {
      this.minimapAccum = 0;
      this.updateMinimap();
    }

    // Suspension thud on touchdown. Deliberately not routed through
    // reportCrash(): landing a jump is not an accident, and a hard one already
    // costs speed through the springs.
    if (av?.justLanded && av.landingImpact > 0.12) {
      this.sound.playCrash(av.landingImpact * 0.55, 'soft');
    }

    // Web Audio engine RPM & material-specific crash sound
    const activeCrash = av ? av.crashImpulse : 0;
    if (activeCrash > 0.35) {
      const matType = Math.abs(activeFocusPos.x) < 14 && activeFocusPos.z < -20 ? 'stone' : 'metal';
      this.sound.playCrash(activeCrash, matType);
      this.gta.reportCrash(activeCrash);
    }
    const driveProfile = engineProfileFor(av);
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
          }
        : null,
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

    const worldPlayerPos = new THREE.Vector3();
    this.player.group.getWorldPosition(worldPlayerPos);
    const linearVelocity = av?.physics.body.linvel();
    const angularVelocity = av?.physics.body.angvel();
    this.mp.broadcastState({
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
      headlightMode: this.mode === 'driving' ? this.headlightMode : 0,
      braking: av ? av.isBraking : false,
      reversing: av ? av.physics.isReversing : false,
      giantScale: this.currentGiantScale,
    });
    this.mp.updateRemotes(frameDt);

    // Hide local parked duplicates when a remote player is driving that vehicle slot
    const occupiedIndices = this.mp.getOccupiedVehicleIndices();
    for (let i = 0; i < this.vehicles.length; i++) {
      if (i === this.activeIndex) continue;
      const v = this.vehicles[i];
      const remoteUsing = occupiedIndices.has(i);
      if (v.group.visible === remoteUsing) {
        v.group.visible = !remoteUsing;
        v.physics.body.setEnabled(!remoteUsing);
      }
    }

    // Speed-driven smear and lens vignette, then the post chain itself (or the
    // plain forward render when post-processing is switched off).
    this.postfx.updateSpeedFx(speedMps / 45);
    this.postfx.render(frameDt);
  };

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
    const probes: VehicleProbe[] = this.vehicles.map((v) => ({
      pos: v.group.position,
      yaw: v.yaw,
      halfWidth: v.halfWidth,
      halfLength: v.halfLength,
      speed: v.speed,
      mass: v.mass,
      speedLoss: 0,
    }));

    const vehicleCount = probes.length;
    for (const ai of this.aiTraffic) {
      probes.push({
        pos: ai.mesh.group.position,
        yaw: ai.mesh.yaw,
        halfWidth: 0.7,
        halfLength: 1.15,
        speed: ai.speed,
        mass: 380,
        speedLoss: 0,
      });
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

  private updateSlapEffects(dt: number): void {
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
    const d = this.world.destroyStructure(structureId);
    if (!d) return;
    if (broadcast) {
      this.mp.sendDemolish(structureId);
    }
    this.sound.playCrash(1.0, 'stone');
    this.gta.reportCrash(0.85);
    this.gta.triggerBloodFlash(`DEMOLISHED ${d.name.toUpperCase()}!`);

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
        this.player.group.position.set(0, 0, 0);
        this.player.group.rotation.set(0, 0, 0);
        // Full scale: the seated pose fits because the joints bend, not
        // because the character has been shrunk.
        this.player.group.scale.setScalar(1);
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

  private updateGiantPower(dt: number, focusPos: THREE.Vector3): void {
    const tNow = performance.now() * 0.002;
    for (const orb of this.giantOrbs) {
      if (orb.cooldown > 0) {
        orb.cooldown = Math.max(0, orb.cooldown - dt);
        orb.mesh.visible = orb.cooldown === 0;
        continue;
      }
      orb.mesh.rotation.y += dt * 2.2;
      orb.mesh.position.y = orb.basePos.y + Math.sin(tNow + orb.basePos.x) * 0.28;
      if (focusPos.distanceTo(orb.mesh.position) < 2.5 * Math.max(1, this.currentGiantScale * 0.25)) {
        orb.cooldown = 15;
        orb.mesh.visible = false;
        this.giantTimer = 25;
      }
    }

    if (this.giantTimer > 0) {
      this.giantTimer = Math.max(0, this.giantTimer - dt);
    }
    const isGiant = this.giantTimer > 0;
    this.gta.setGiantActive(isGiant, this.giantTimer);

    const targetFootScale = isGiant ? 24.0 : 1.0;
    const targetVehScale = isGiant ? 6.5 : 1.0;
    this.currentGiantScale = THREE.MathUtils.lerp(
      this.currentGiantScale,
      this.mode === 'driving' ? targetVehScale : targetFootScale,
      1 - Math.exp(-5 * dt),
    );

    if (this.mode === 'foot' && this.player.transitionMode === 'none') {
      this.player.group.scale.setScalar(this.currentGiantScale);
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      const isActive = this.mode === 'driving' && i === this.activeIndex;
      this.vehicles[i].setGiantScale(isActive ? this.currentGiantScale : 1);
    }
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
    this.crosshairEl.style.setProperty('--ch-gap', `${this.crosshairGap.toFixed(1)}px`);
    this.crosshairEl.style.setProperty('--ch-bob-x', `${(bobX + this.visionOffsetX).toFixed(1)}px`);
    this.crosshairEl.style.setProperty('--ch-bob-y', `${(bobY + this.visionOffsetY).toFixed(1)}px`);
  }

  private updateCamera(dt: number): void {
    const target = new THREE.Vector3();
    const giantMult = Math.max(1, this.currentGiantScale);
    const av = this.activeVehicle;

    if (this.mode === 'driving' && av) {
      const half = av.definition.spec.half;
      const heightOffset = (half[1] + 0.7) * giantMult;
      target.copy(av.group.position).add(new THREE.Vector3(0, heightOffset, 0));

      // View 2: Hood / First-Person Forward Cam
      if (this.cameraViewIndex === 2) {
        const fwd = new THREE.Vector3(Math.sin(av.yaw), 0, Math.cos(av.yaw));
        const isBus = av.definition.id === 'bus';
        const hoodY = (isBus ? 1.25 : half[1] + 0.35) * giantMult;
        const hoodFwd = (isBus ? half[2] + 0.15 : half[2] * 0.35) * giantMult;
        const camPos = av.group.position
          .clone()
          .add(new THREE.Vector3(0, hoodY, 0))
          .addScaledVector(fwd, hoodFwd);
        const lookAtPos = camPos
          .clone()
          .addScaledVector(fwd, 18 * giantMult)
          .add(new THREE.Vector3(0, -0.4 * giantMult, 0));
        this.camera.position.lerp(camPos, 1 - Math.exp(-28 * dt));
        this.camera.lookAt(lookAtPos);
        return;
      }
    } else {
      target.copy(this.player.group.position).add(new THREE.Vector3(0, 1.5 * giantMult, 0));
    }

    const speedFovBoost =
      this.mode === 'driving' && av
        ? THREE.MathUtils.clamp(Math.abs(av.speed) / 40, 0, 1) * 9 + (av.isBoosting ? 5 : 0)
        : 0;
    const desiredFov = (this.mode === 'foot' && this.player.isSprinting ? 65 : 58) + speedFovBoost;
    if (Math.abs(this.camera.fov - desiredFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }

    // View distances scale with the vehicle so the bus is not seen from
    // hatchback range.
    const halfLong = this.mode === 'driving' && av ? av.definition.spec.half[2] : 1.4;
    let viewDistOffset = halfLong * 1.15;
    let effectivePitch = this.input.cameraPitch;
    if (this.cameraViewIndex === 1) {
      viewDistOffset -= 2.6;
      effectivePitch = Math.max(0.12, this.input.cameraPitch - 0.1);
    } else if (this.cameraViewIndex === 3) {
      viewDistOffset += 6.0;
      effectivePitch = 0.85;
    }

    const baseDist =
      this.mode === 'driving'
        ? Math.max(4.0, (this.input.cameraDistance + viewDistOffset) * giantMult)
        : Math.max(
            3.5,
            (this.input.cameraDistance + (this.cameraViewIndex === 1 ? -2.2 : this.cameraViewIndex === 3 ? 4.5 : 0)) *
              giantMult,
          );
    const horiz = Math.cos(effectivePitch);
    const vert = Math.sin(effectivePitch);

    const dir = new THREE.Vector3(
      Math.sin(this.input.cameraYaw) * horiz,
      vert,
      Math.cos(this.input.cameraYaw) * horiz,
    ).normalize();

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

    const desiredPos = target.clone().addScaledVector(dir, this.smoothedCamDist);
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

  private updateFxHud(): void {
    if (this.hudFxEl) this.hudFxEl.textContent = this.postfx.currentQuality.toUpperCase();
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

    if (this.timeOfDayIndex === 0) {
      // Morning East (+X): shadows stretch West
      const phi = THREE.MathUtils.degToRad(90 - 28);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(90));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 3.6;
      skyUniforms['rayleigh'].value = 2.4;
      this.sunLight.color.setHex(0xfff2d6);
      this.sunLight.intensity = 1.65;
      this.hemiLight.intensity = 0.52;
      this.scene.fog = new THREE.FogExp2(0xa8c2d4, 0.003);
      this.renderer.toneMappingExposure = 0.76;
    } else if (this.timeOfDayIndex === 1) {
      // Noon South (+Z): crisp overhead South-side shadows pointing North
      const phi = THREE.MathUtils.degToRad(90 - 56);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(180));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 3.0;
      skyUniforms['rayleigh'].value = 2.6;
      this.sunLight.color.setHex(0xffffff);
      this.sunLight.intensity = 1.75;
      this.hemiLight.intensity = 0.55;
      this.scene.fog = new THREE.FogExp2(0xb4cddd, 0.0028);
      this.renderer.toneMappingExposure = 0.78;
    } else if (this.timeOfDayIndex === 2) {
      // Golden Sunset West (-X): long shadows pointing East
      const phi = THREE.MathUtils.degToRad(90 - 10);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(270));
      skyUniforms['sunPosition'].value.copy(this.sunDirection);
      skyUniforms['turbidity'].value = 8.0;
      skyUniforms['rayleigh'].value = 3.0;
      this.sunLight.color.setHex(0xff9b54);
      this.sunLight.intensity = 1.5;
      this.hemiLight.intensity = 0.45;
      this.scene.fog = new THREE.FogExp2(0xd99b72, 0.0044);
      this.renderer.toneMappingExposure = 0.92;
    } else {
      // Night North (-Z): cool moonlight shadows pointing South
      const phi = THREE.MathUtils.degToRad(90 - 24);
      this.sunDirection.setFromSphericalCoords(1, phi, THREE.MathUtils.degToRad(0));
      skyUniforms['sunPosition'].value.set(0, -0.2, -1);
      this.sunLight.color.setHex(0x6e94c8);
      this.sunLight.intensity = 0.36;
      this.hemiLight.intensity = 0.24;
      this.scene.fog = new THREE.FogExp2(0x0b1322, 0.006);
      this.renderer.toneMappingExposure = 0.8;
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
      if (this.mode !== 'driving' || this.headlightMode === 0) {
        this.hudBeamBadge.textContent = 'LIGHTS OFF';
        this.hudBeamBadge.className = 'beam-badge off';
      } else if (this.headlightMode === 1) {
        this.hudBeamBadge.textContent = 'LOW BEAM';
        this.hudBeamBadge.className = 'beam-badge low';
      } else {
        this.hudBeamBadge.textContent = 'HIGH BEAM';
        this.hudBeamBadge.className = 'beam-badge high';
      }
    }

    if (this.mode !== 'driving' || !av || this.headlightMode === 0) {
      this.headlightL.intensity = 0;
      this.headlightR.intensity = 0;
      return;
    }

    const half = av.definition.spec.half;
    this.hlFwd.set(Math.sin(av.yaw), 0, Math.cos(av.yaw));
    this.hlRight.set(Math.cos(av.yaw), 0, -Math.sin(av.yaw));
    const frontOffset = half[2] * 0.96;
    const sideOffset = half[0] * 0.64;
    const height = av.definition.id === 'bus' ? 1.05 : half[1] * 0.68;

    const isLowLight = this.timeOfDayIndex >= 2;
    const isHighBeam = this.headlightMode === 2;
    const spotPower = isHighBeam ? (isLowLight ? 420 : 210) : isLowLight ? 175 : 85;
    const spotDist = isHighBeam ? 135 : 65;
    const spotAngle = isHighBeam ? Math.PI / 5.4 : Math.PI / 3.8;
    const spotPenumbra = isHighBeam ? 0.55 : 0.78;
    const spotDecay = 2.0;
    const aimDist = isHighBeam ? 46 : 18;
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
  }

  private updateAITraffic(dt: number): void {
    // Perimeter rectangle: (-82,-104) -> (82,-104) -> (82,96) -> (-82,96)
    const perimeter = 2 * (164 + 200);
    for (const ai of this.aiTraffic) {
      ai.progress = (ai.progress + (ai.speed * dt) / perimeter) % 1;
      const d = ai.progress * perimeter;
      let x = -82;
      let z = -104;
      let yaw = Math.PI / 2;
      if (d < 164) {
        x = -82 + d;
        z = -104;
        yaw = Math.PI / 2;
      } else if (d < 364) {
        x = 82;
        z = -104 + (d - 164);
        yaw = 0;
      } else if (d < 528) {
        x = 82 - (d - 364);
        z = 96;
        yaw = -Math.PI / 2;
      } else {
        x = -82;
        z = 96 - (d - 528);
        yaw = Math.PI;
      }
      ai.mesh.group.position.set(x, 0, z);
      ai.mesh.group.rotation.y = yaw;
      ai.mesh.yaw = yaw;
      ai.mesh.speed = ai.speed;
      ai.mesh.applyVisualWheels(dt);
    }
  }

  private updateMinimap(): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;

    const size = 176;
    const scale = size / 300;
    const toMap = (wx: number, wz: number): [number, number] => [
      size / 2 + (wx - 12) * scale,
      size / 2 + wz * scale,
    ];

    ctx.clearRect(0, 0, size, size);
    const bgGrad = ctx.createRadialGradient(size / 2, size / 2, 12, size / 2, size / 2, size * 0.72);
    bgGrad.addColorStop(0, '#0f1a2e');
    bgGrad.addColorStop(1, '#070c16');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size, size);

    // Subtle radar grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
    ctx.lineWidth = 1;
    for (let g = 28; g < size; g += 28) {
      ctx.beginPath();
      ctx.moveTo(g, 0);
      ctx.lineTo(g, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, g);
      ctx.lineTo(size, g);
      ctx.stroke();
    }

    // City road grid + East Airport connector
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 6;
    const [r1x1, r1y1] = toMap(-115, 14);
    const [r1x2, r1y2] = toMap(135, 14);
    ctx.beginPath();
    ctx.moveTo(r1x1, r1y1);
    ctx.lineTo(r1x2, r1y2);
    ctx.stroke();

    // 2 km Airport Runway strip on East edge
    const [ax1, ay1] = toMap(135, 0);
    const [ax2, ay2] = toMap(135, 140);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(ax1, ay1);
    ctx.lineTo(ax2, ay2);
    ctx.stroke();

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 6;
    const [r2x1, r2y1] = toMap(0, 10);
    const [r2x2, r2y2] = toMap(0, 122);
    ctx.beginPath();
    ctx.moveTo(r2x1, r2y1);
    ctx.lineTo(r2x2, r2y2);
    ctx.stroke();

    ctx.lineWidth = 4;
    const [lx1, ly1] = toMap(-82, -104);
    const [lx2, ly2] = toMap(82, 96);
    ctx.strokeRect(lx1, ly1, lx2 - lx1, ly2 - ly1);

    // Indian Landmark Markers
    const drawPin = (wx: number, wz: number, bg: string, label: string) => {
      const [mx, my] = toMap(wx, wz);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(mx, my, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 8px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my + 0.5);
    };
    drawPin(0, -64, '#e2e8f0', 'T');
    ctx.fillStyle = '#0f172a';
    const [tmx, tmy] = toMap(0, -64);
    ctx.fillText('T', tmx, tmy + 0.5);
    drawPin(0, 122, '#d97706', 'I');
    drawPin(28, 112, '#16a34a', 'P');
    drawPin(-96, 0, '#6366f1', 'F');
    drawPin(135, 24, '#0284c7', 'A');

    const drawDot = (wx: number, wz: number, color: string, r: number) => {
      const [mx, my] = toMap(wx, wz);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
      ctx.fill();
    };
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const isActive = i === this.activeIndex;
      drawDot(
        v.group.position.x,
        v.group.position.z,
        isActive ? '#22c55e' : '#ff6a00',
        isActive ? 3.5 : 2.5,
      );
    }
    for (const ai of this.aiTraffic) {
      drawDot(ai.mesh.group.position.x, ai.mesh.group.position.z, '#facc15', 2.0);
    }

    // Online Friends on Minimap (dot + name, or edge arrow + distance if off-map)
    const av = this.activeVehicle;
    const focus = this.mode === 'driving' && av ? av.group.position : this.player.group.position;
    const friends = this.mp.getRemoteMapPositions();
    for (const f of friends) {
      const [fx, fy] = toMap(f.x, f.z);
      const pad = 12;
      const inBounds = fx >= pad && fx <= size - pad && fy >= pad && fy <= size - pad;
      const distM = Math.round(Math.hypot(f.x - focus.x, f.z - focus.z));
      const shortName = f.name.slice(0, 8);

      if (inBounds) {
        ctx.fillStyle = 'rgba(236, 72, 153, 0.28)';
        ctx.beginPath();
        ctx.arc(fx, fy, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f472b6';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(fx, fy, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fdf2f8';
        ctx.font = 'bold 8.5px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(shortName, fx, fy - 7);
      } else {
        const cx = Math.max(pad, Math.min(size - pad, fx));
        const cy = Math.max(pad, Math.min(size - pad, fy));
        const ang = Math.atan2(fy - size / 2, fx - size / 2);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        ctx.fillStyle = '#f472b6';
        ctx.beginPath();
        ctx.moveTo(6, 0);
        ctx.lineTo(-4, 4);
        ctx.lineTo(-4, -4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#fbcfe8';
        ctx.font = 'bold 8px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${shortName} ${distM}m`, cx, cy + (cy > size / 2 ? -9 : 11));
      }
    }

    // Player directional heading arrow
    const heading = this.mode === 'driving' && av ? av.yaw : this.player.yaw;
    const [px, py] = toMap(focus.x, focus.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-heading + Math.PI);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4.5, 5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-4.5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // N / S / E / W Compass
    ctx.fillStyle = 'rgba(255, 153, 51, 0.9)';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', size / 2, 9);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
    ctx.fillText('S', size / 2, size - 7);
    ctx.fillText('W', 8, size / 2 + 3);
    ctx.fillText('E', size - 8, size / 2 + 3);
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    cancelAnimationFrame(this.animFrameId);
    window.removeEventListener('resize', this.onResize);
    this.input.dispose();
    this.driftMarks.dispose();
    this.sound.dispose();
    this.gta.dispose();
    this.postfx.dispose();
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.voice.dispose();
    await this.mp.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}