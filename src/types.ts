export type PlayerMode = 'foot' | 'driving';

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY?: number;
}

export interface PlayerNetState {
  id: string;
  name: string;
  mode: PlayerMode;
  px: number;
  py: number;
  pz: number;
  yaw: number;
  speed: number;
  vx?: number;
  vy?: number;
  vz?: number;
  yawRate?: number;
  rx: number;
  ry?: number;
  rz: number;
  ryaw: number;
  rqx?: number;
  rqy?: number;
  rqz?: number;
  rqw?: number;
  rsteer: number;
  vehicleId?: string;
  vehicleColor?: number;
  vehicleSpawnIndex?: number;
  ridingVehiclePeerId?: string;
  ridingSeatIndex?: number;
  headlightMode?: 0 | 1 | 2;
  braking?: boolean;
  reversing?: boolean;
  giantScale?: number;
  crouching?: boolean;
  /** Battle mode (aim pose + rifle) — remotes replay it on their GLB. */
  battle?: boolean;
  timestamp: number;
  /** Monotonic per-sender sequence number; ordering authority over `timestamp`. */
  seq?: number;
}

export interface InputState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  sprint: boolean;
  /** Edge: Shift was pressed this sample — toggles the sprint latch. */
  sprintPressed?: boolean;
  crouch: boolean;
  crouchTogglePressed?: boolean;
  jump: boolean;
  interactPressed: boolean;
  cameraSwitchPressed?: boolean;
  hornPressed?: boolean;
  timeTogglePressed?: boolean;
  radioPressed?: boolean;
  giantTogglePressed?: boolean;
  weatherTogglePressed?: boolean;
  postQualityPressed?: boolean;
  headlightTogglePressed?: boolean;
  slapPressed?: boolean;
  voiceTogglePressed?: boolean;
  speedCheatTogglePressed?: boolean;
  resetCarsPressed?: boolean;
  grenadeHeld?: boolean;
  firePressed?: boolean;
  fireHeld?: boolean;
  adsHeld?: boolean;
  battleTogglePressed?: boolean;
  ytTogglePressed?: boolean;
  weaponSlotPressed?: 1 | 2 | 3 | 4 | 5;
}
