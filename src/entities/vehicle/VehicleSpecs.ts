import {
  DEFAULT_SUSPENSION,
  fourWheels,
  type VehicleSpec,
  type WheelSpec,
} from '../../physics/VehiclePhysics';

/**
 * Physics specs for the fleet.
 *
 * Masses, power figures, top speeds and braking distances are taken from the
 * real Indian-market vehicle each entry stands in for, so the handling
 * differences between, say, a 920 kg hatchback and a 16 t bus are genuine
 * rather than dialled in by feel.
 *
 * `antiRollStiffness` is set at roughly 0.4x the axle's measured static wheel
 * rate, in N/m. The wheel rate cannot be read off the spec (Rapier's suspension
 * stiffness is unitless), so it is measured from the resting compression and
 * load — `.tmp-test/handling.mjs static` prints the table these were taken
 * from. `downforce` is the fraction of the vehicle's own weight the aerodynamics
 * add at its top speed: road cars sit near 0, the supercar earns 0.35.
 */

export type VehicleClass =
  | 'hatchback'
  | 'sedan'
  | 'suv'
  | 'offroader'
  | 'auto'
  | 'bus'
  | 'minitruck'
  | 'supercar'
  | 'bulldozer'
  | 'plane'
  | 'helicopter';

/** A three-wheeler: one steered front wheel, two driven rears. */
function autoWheels(radius: number, suspensionRest: number): WheelSpec[] {
  return [
    {
      mount: [0, 0, 1.05],
      steer: true,
      drive: false,
      handbrake: false,
      radius,
      suspensionRest,
      label: 'F',
    },
    {
      mount: [-0.68, 0, -0.88],
      steer: false,
      drive: true,
      handbrake: true,
      radius,
      suspensionRest,
      label: 'RL',
    },
    {
      mount: [0.68, 0, -0.88],
      steer: false,
      drive: true,
      handbrake: true,
      radius,
      suspensionRest,
      label: 'RR',
    },
  ];
}

/** A coach: single front axle, twin rear axle (matched to normalized Volvo GLB wheel arches). */
function busWheels(radius: number, suspensionRest: number): WheelSpec[] {
  const out: WheelSpec[] = [];
  for (const side of [-1, 1] as const) {
    out.push({
      mount: [1.05 * side, 0, 3.37],
      steer: true,
      drive: false,
      handbrake: false,
      radius,
      suspensionRest,
      label: side < 0 ? 'FL' : 'FR',
    });
  }
  for (const side of [-1, 1] as const) {
    for (const z of [-1.77, -3.01]) {
      out.push({
        mount: [1.05 * side, 0, z],
        steer: false,
        drive: true,
        handbrake: true,
        radius,
        suspensionRest,
        label: `${side < 0 ? 'RL' : 'RR'}${z === -1.77 ? '1' : '2'}`,
      });
    }
  }
  return out;
}

export const HATCHBACK: VehicleSpec = {
  label: 'Dhoom Hatchback',
  half: [0.82, 0.62, 1.95],
  colliderOffset: [0, 0.08, 0],
  mass: 920,
  centerOfMass: [0, -0.26, 0.1],
  engineForce: 5400,
  handbrakeForce: 4200,
  reverseForce: 2600,
  topSpeed: 42,
  antiRollStiffness: 16000,
  downforce: 0.06,
  maxSteer: 0.62,
  steerRate: 4.4,
  brakeDecel: 10.4,
  frictionSlip: 2.6,
  sideFrictionStiffness: 1.5,
  ...DEFAULT_SUSPENSION,
  wheels: fourWheels(2.52, 1.5, 0.29, 'fwd', 0.3),
};

export const SEDAN: VehicleSpec = {
  label: 'Veer Sedan',
  half: [0.86, 0.64, 2.24],
  colliderOffset: [0, 0.08, 0],
  mass: 1180,
  centerOfMass: [0, -0.28, 0.12],
  engineForce: 6600,
  handbrakeForce: 5000,
  reverseForce: 3000,
  topSpeed: 47,
  antiRollStiffness: 20000,
  downforce: 0.08,
  maxSteer: 0.6,
  steerRate: 4.2,
  brakeDecel: 10.6,
  frictionSlip: 2.7,
  sideFrictionStiffness: 1.55,
  ...DEFAULT_SUSPENSION,
  wheels: fourWheels(2.6, 1.52, 0.31, 'fwd', 0.31),
};

/** Boxy ladder-frame SUV — the Indian full-size workhorse silhouette. */
export const BOXY_SUV: VehicleSpec = {
  label: 'Pradhan SUV',
  half: [1.14, 1.0, 2.8],
  colliderOffset: [0, 0.2, 0],
  mass: 2050,
  centerOfMass: [0, -0.4, 0.05],
  engineForce: 16500,
  handbrakeForce: 8500,
  reverseForce: 6800,
  topSpeed: 45,
  antiRollStiffness: 36000,
  downforce: 0.1,
  maxSteer: 0.58,
  steerRate: 3.8,
  brakeDecel: 9.8,
  frictionSlip: 3.1,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 58,
  suspensionCompression: 2.2,
  suspensionRelaxation: 1.6,
  maxSuspensionForce: 54000,
  maxSuspensionTravel: 0.26,
  wheels: fourWheels(3.35, 1.98, 0.45, 'awd', 0.4),
};

/** Premium seven-seat 4x4 — the Fortuner/Endeavour class (1:1 GLB scale). */
export const PREMIUM_SUV: VehicleSpec = {
  label: 'Samrat 4x4',
  half: [0.95, 0.88, 2.38],
  colliderOffset: [0, 0.34, 0],
  mass: 2150,
  centerOfMass: [0, -0.35, 0.05],
  engineForce: 17500,
  handbrakeForce: 8800,
  reverseForce: 7200,
  topSpeed: 48,
  antiRollStiffness: 42000,
  downforce: 0.12,
  maxSteer: 0.58,
  steerRate: 3.7,
  brakeDecel: 10.0,
  frictionSlip: 3.1,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 60,
  suspensionCompression: 2.4,
  suspensionRelaxation: 1.8,
  maxSuspensionForce: 58000,
  maxSuspensionTravel: 0.22,
  wheels: fourWheels(2.73, 1.53, 0.37, 'awd', 0.26),
};

/** Retro body-on-frame off-roader — the Defender class (1.04x GLB scale). */
export const OFFROADER: VehicleSpec = {
  label: 'Bhima Off-Roader',
  half: [0.98, 0.92, 2.28],
  colliderOffset: [0, 0.38, 0],
  mass: 2450,
  centerOfMass: [0, -0.38, 0],
  engineForce: 20500,
  handbrakeForce: 9800,
  reverseForce: 8200,
  topSpeed: 46,
  antiRollStiffness: 42000,
  downforce: 0.08,
  maxSteer: 0.6,
  steerRate: 3.6,
  brakeDecel: 9.8,
  frictionSlip: 3.2,
  sideFrictionStiffness: 1.65,
  suspensionStiffness: 64,
  suspensionCompression: 2.4,
  suspensionRelaxation: 1.7,
  maxSuspensionForce: 64000,
  maxSuspensionTravel: 0.24,
  wheels: fourWheels(2.56, 1.44, 0.35, 'awd', 0.28),
};

/** Full-size luxury MPV — the Alphard class. */
export const MPV: VehicleSpec = {
  label: 'Alphard MPV',
  half: [1.18, 1.04, 3.05],
  colliderOffset: [0, 0.32, 0],
  mass: 2310,
  centerOfMass: [0, -0.42, 0.05],
  engineForce: 16500,
  handbrakeForce: 8500,
  reverseForce: 6800,
  topSpeed: 47,
  antiRollStiffness: 42000,
  downforce: 0.08,
  maxSteer: 0.56,
  steerRate: 3.7,
  brakeDecel: 10.2,
  frictionSlip: 3.0,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 58,
  suspensionCompression: 2.3,
  suspensionRelaxation: 1.7,
  maxSuspensionForce: 56000,
  maxSuspensionTravel: 0.26,
  wheels: fourWheels(3.65, 1.98, 0.43, 'fwd', 0.38),
};

/** Formula car — light, stiff, huge downforce, tiny contact patches. */
export const F1: VehicleSpec = {
  label: 'F1 Racer',
  half: [0.95, 0.42, 2.65],
  colliderOffset: [0, 0.06, 0],
  mass: 798,
  centerOfMass: [0, -0.24, 0.05],
  engineForce: 16800,
  handbrakeForce: 7200,
  reverseForce: 3200,
  topSpeed: 96,
  antiRollStiffness: 62000,
  downforce: 0.9,
  maxSteer: 0.42,
  steerRate: 5.4,
  brakeDecel: 16.5,
  frictionSlip: 3.6,
  sideFrictionStiffness: 2.0,
  suspensionStiffness: 96,
  suspensionCompression: 3.4,
  suspensionRelaxation: 2.5,
  maxSuspensionForce: 38000,
  maxSuspensionTravel: 0.1,
  wheels: fourWheels(3.28, 1.5, 0.34, 'awd', 0.14),
};

export const AUTO_RICKSHAW: VehicleSpec = {
  label: 'Auto Rickshaw',
  half: [0.7, 0.66, 1.1],
  colliderOffset: [0, 0.06, -0.1],
  mass: 380,
  centerOfMass: [0, -0.3, -0.15],
  engineForce: 2900,
  handbrakeForce: 1800,
  reverseForce: 1200,
  topSpeed: 19,
  antiRollStiffness: 4500,
  downforce: 0.02,
  maxSteer: 0.72,
  steerRate: 4.8,
  brakeDecel: 7.6,
  frictionSlip: 2.4,
  sideFrictionStiffness: 1.35,
  suspensionStiffness: 28,
  suspensionCompression: 1.8,
  suspensionRelaxation: 1.4,
  maxSuspensionForce: 14000,
  maxSuspensionTravel: 0.2,
  wheels: autoWheels(0.26, 0.22),
};

export const CITY_BUS: VehicleSpec = {
  label: 'Sarthi City Bus',
  half: [1.28, 1.6, 5.9],
  colliderOffset: [0, 0.3, 0],
  mass: 16000,
  centerOfMass: [0, -0.75, -0.4],
  engineForce: 265000,
  handbrakeForce: 54000,
  reverseForce: 140000,
  topSpeed: 278, // 1000 km/h hyper-coach
  antiRollStiffness: 165000,
  downforce: 0.45,
  maxSteer: 0.48,
  steerRate: 2.6,
  brakeDecel: 24.0,
  frictionSlip: 4.6,
  sideFrictionStiffness: 2.2,
  suspensionStiffness: 52,
  suspensionCompression: 2.2,
  suspensionRelaxation: 1.8,
  maxSuspensionForce: 260000,
  maxSuspensionTravel: 0.36,
  wheels: busWheels(0.52, 0.45),
};

export const CITY_BUS_V2: VehicleSpec = {
  label: 'Volvo Coach v2',
  half: [1.28, 1.6, 5.9],
  colliderOffset: [0, 0.3, 0],
  mass: 16000,
  centerOfMass: [0, -0.78, -0.4],
  engineForce: 265000,
  handbrakeForce: 54000,
  reverseForce: 140000,
  topSpeed: 278,
  antiRollStiffness: 165000,
  downforce: 0.45,
  maxSteer: 0.5,
  steerRate: 2.8,
  brakeDecel: 24.0,
  frictionSlip: 4.6,
  sideFrictionStiffness: 2.2,
  suspensionStiffness: 52,
  suspensionCompression: 2.2,
  suspensionRelaxation: 1.8,
  maxSuspensionForce: 260000,
  maxSuspensionTravel: 0.36,
  wheels: busWheels(0.52, 0.45),
};

/** Coach built on the Scania Touring proportions (same physics as the Volvo). */
export const SCANIA_COACH: VehicleSpec = {
  label: 'Scania Touring',
  half: [1.28, 1.6, 5.9],
  colliderOffset: [0, 0.3, 0],
  mass: 16000,
  centerOfMass: [0, -0.78, -0.4],
  engineForce: 265000,
  handbrakeForce: 54000,
  reverseForce: 140000,
  topSpeed: 278,
  antiRollStiffness: 165000,
  downforce: 0.45,
  maxSteer: 0.5,
  steerRate: 2.8,
  brakeDecel: 24.0,
  frictionSlip: 4.6,
  sideFrictionStiffness: 2.2,
  suspensionStiffness: 52,
  suspensionCompression: 2.2,
  suspensionRelaxation: 1.8,
  maxSuspensionForce: 260000,
  maxSuspensionTravel: 0.36,
  wheels: busWheels(0.52, 0.45),
};

/** Light commercial mini-truck — the Tata Ace class. */
export const MINI_TRUCK: VehicleSpec = {
  label: 'Chhota Hathi Mini Truck',
  half: [0.76, 0.72, 1.85],
  colliderOffset: [0, 0.1, -0.15],
  mass: 1550,
  centerOfMass: [0, -0.3, -0.2],
  engineForce: 7200,
  handbrakeForce: 5200,
  reverseForce: 3400,
  topSpeed: 26,
  antiRollStiffness: 26000,
  downforce: 0.06,
  maxSteer: 0.62,
  steerRate: 4.0,
  brakeDecel: 8.4,
  frictionSlip: 2.7,
  sideFrictionStiffness: 1.45,
  suspensionStiffness: 40,
  suspensionCompression: 1.0,
  suspensionRelaxation: 0.6,
  maxSuspensionForce: 26000,
  maxSuspensionTravel: 0.26,
  wheels: fourWheels(2.1, 1.34, 0.31, 'rwd', 0.34),
};

export const SUPERCAR: VehicleSpec = {
  label: 'Rath Supercar',
  half: [0.98, 0.56, 2.25],
  colliderOffset: [0, 0.02, 0],
  mass: 1450,
  centerOfMass: [0, -0.3, 0.02],
  engineForce: 17500,
  handbrakeForce: 9000,
  reverseForce: 6000,
  topSpeed: 88,
  antiRollStiffness: 36000,
  downforce: 0.35,
  maxSteer: 0.5,
  steerRate: 4.6,
  brakeDecel: 12.4,
  frictionSlip: 3.2,
  sideFrictionStiffness: 1.75,
  suspensionStiffness: 58,
  suspensionCompression: 2.6,
  suspensionRelaxation: 2.0,
  maxSuspensionForce: 38000,
  maxSuspensionTravel: 0.16,
  wheels: fourWheels(2.72, 1.7, 0.34, 'awd', 0.24),
};

export const BULLDOZER: VehicleSpec = {
  label: 'Garuda Bulldozer',
  flightMode: 'helicopter',
  half: [1.55, 1.35, 2.75],
  colliderOffset: [0, 0.56, 0.1],
  mass: 18500,
  centerOfMass: [0, -0.55, 0.1],
  engineForce: 145000,
  handbrakeForce: 62000,
  reverseForce: 95000,
  topSpeed: 58,
  antiRollStiffness: 680000,
  downforce: 0.15,
  maxSteer: 0.65,
  steerRate: 3.4,
  brakeDecel: 18.0,
  frictionSlip: 4.2,
  sideFrictionStiffness: 2.0,
  suspensionStiffness: 75,
  suspensionCompression: 2.6,
  suspensionRelaxation: 2.0,
  maxSuspensionForce: 240000,
  maxSuspensionTravel: 0.28,
  wheels: fourWheels(3.1, 2.45, 0.56, 'awd', 0.34),
};

export const JET_PLANE: VehicleSpec = {
  label: 'Tejas Jet',
  half: [1.35, 0.85, 4.4],
  colliderOffset: [0, 0.25, 0],
  mass: 3200,
  centerOfMass: [0, -0.3, 0.1],
  engineForce: 48000,
  handbrakeForce: 14000,
  reverseForce: 8000,
  topSpeed: 135,
  antiRollStiffness: 30000,
  downforce: 0,
  maxSteer: 0.42,
  steerRate: 3.4,
  brakeDecel: 12.5,
  frictionSlip: 2.8,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 48,
  suspensionCompression: 3.0,
  suspensionRelaxation: 2.2,
  maxSuspensionForce: 70000,
  maxSuspensionTravel: 0.28,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 3.05], steer: true, drive: false, handbrake: false, radius: 0.32, suspensionRest: 0.34, label: 'F' },
    { mount: [-1.25, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.36, suspensionRest: 0.34, label: 'RL' },
    { mount: [1.25, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.36, suspensionRest: 0.34, label: 'RR' },
  ],
};

export const HELICOPTER: VehicleSpec = {
  label: 'Chetak Chopper',
  half: [1.2, 1.05, 3.3],
  colliderOffset: [0, 0.72, 0],
  mass: 2400,
  centerOfMass: [0, -0.35, 0],
  engineForce: 18000,
  handbrakeForce: 12000,
  reverseForce: 8000,
  topSpeed: 72,
  antiRollStiffness: 32000,
  downforce: 0,
  maxSteer: 0.35,
  steerRate: 3.0,
  brakeDecel: 10.0,
  frictionSlip: 2.8,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 48,
  suspensionCompression: 3.0,
  suspensionRelaxation: 2.2,
  maxSuspensionForce: 60000,
  maxSuspensionTravel: 0.24,
  flightMode: 'helicopter',
  wheels: fourWheels(2.8, 1.9, 0.16, 'awd', 0.22),
};

export const CESSNA_PLANE: VehicleSpec = {
  label: 'Cessna 172',
  half: [1.15, 0.78, 3.9],
  colliderOffset: [0, 0.25, 0],
  mass: 1100,
  centerOfMass: [0, -0.28, 0.1],
  engineForce: 16000,
  handbrakeForce: 7000,
  reverseForce: 3500,
  topSpeed: 68,
  antiRollStiffness: 22000,
  downforce: 0,
  maxSteer: 0.45,
  steerRate: 3.6,
  brakeDecel: 10.5,
  frictionSlip: 2.8,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 42,
  suspensionCompression: 2.6,
  suspensionRelaxation: 2.0,
  maxSuspensionForce: 45000,
  maxSuspensionTravel: 0.26,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 2.4], steer: true, drive: false, handbrake: false, radius: 0.26, suspensionRest: 0.3, label: 'F' },
    { mount: [-1.05, 0, -0.6], steer: false, drive: true, handbrake: true, radius: 0.28, suspensionRest: 0.3, label: 'RL' },
    { mount: [1.05, 0, -0.6], steer: false, drive: true, handbrake: true, radius: 0.28, suspensionRest: 0.3, label: 'RR' },
  ],
};

export const BUSINESS_JET: VehicleSpec = {
  label: 'Citation II Jet',
  half: [1.45, 0.95, 5.4],
  colliderOffset: [0, 0.28, 0],
  mass: 5800,
  centerOfMass: [0, -0.32, 0.1],
  engineForce: 72000,
  handbrakeForce: 22000,
  reverseForce: 12000,
  topSpeed: 155,
  antiRollStiffness: 42000,
  downforce: 0,
  maxSteer: 0.4,
  steerRate: 3.2,
  brakeDecel: 13.5,
  frictionSlip: 2.9,
  sideFrictionStiffness: 1.65,
  suspensionStiffness: 54,
  suspensionCompression: 3.2,
  suspensionRelaxation: 2.4,
  maxSuspensionForce: 95000,
  maxSuspensionTravel: 0.3,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 3.8], steer: true, drive: false, handbrake: false, radius: 0.34, suspensionRest: 0.36, label: 'F' },
    { mount: [-1.35, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.38, suspensionRest: 0.36, label: 'RL' },
    { mount: [1.35, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.38, suspensionRest: 0.36, label: 'RR' },
  ],
};

export const ATTACK_CHOPPER: VehicleSpec = {
  label: 'Rudra Attack Chopper',
  half: [1.3, 1.15, 4.2],
  colliderOffset: [0, 0.35, 0],
  mass: 3600,
  centerOfMass: [0, -0.38, 0],
  engineForce: 28000,
  handbrakeForce: 16000,
  reverseForce: 10000,
  topSpeed: 86,
  antiRollStiffness: 38000,
  downforce: 0,
  maxSteer: 0.38,
  steerRate: 3.2,
  brakeDecel: 11.5,
  frictionSlip: 2.9,
  sideFrictionStiffness: 1.65,
  suspensionStiffness: 52,
  suspensionCompression: 3.2,
  suspensionRelaxation: 2.4,
  maxSuspensionForce: 75000,
  maxSuspensionTravel: 0.26,
  flightMode: 'helicopter',
  wheels: fourWheels(3.1, 2.0, 0.18, 'awd', 0.24),
};

export const VIP_CHOPPER: VehicleSpec = {
  label: 'Bell 206 VIP',
  half: [1.18, 1.02, 3.4],
  colliderOffset: [0, 0.72, 0],
  mass: 2100,
  centerOfMass: [0, -0.34, 0],
  engineForce: 17000,
  handbrakeForce: 11500,
  reverseForce: 7500,
  topSpeed: 74,
  antiRollStiffness: 30000,
  downforce: 0,
  maxSteer: 0.36,
  steerRate: 3.1,
  brakeDecel: 10.2,
  frictionSlip: 2.8,
  sideFrictionStiffness: 1.6,
  suspensionStiffness: 48,
  suspensionCompression: 3.0,
  suspensionRelaxation: 2.2,
  maxSuspensionForce: 58000,
  maxSuspensionTravel: 0.24,
  flightMode: 'helicopter',
  wheels: fourWheels(2.8, 1.85, 0.16, 'awd', 0.22),
};

export const B2_BOMBER: VehicleSpec = {
  label: 'B-2 Stealth Bomber',
  half: [3.2, 1.0, 6.0],
  colliderOffset: [0, 0.3, 0],
  mass: 6800,
  centerOfMass: [0, -0.38, 0.05],
  engineForce: 122000,
  handbrakeForce: 28000,
  reverseForce: 16000,
  topSpeed: 165,
  antiRollStiffness: 65000,
  downforce: 0,
  maxSteer: 0.4,
  steerRate: 3.2,
  brakeDecel: 14.0,
  frictionSlip: 3.0,
  sideFrictionStiffness: 1.75,
  suspensionStiffness: 72,
  suspensionCompression: 3.4,
  suspensionRelaxation: 2.5,
  maxSuspensionForce: 145000,
  maxSuspensionTravel: 0.24,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 3.1], steer: true, drive: false, handbrake: false, radius: 0.34, suspensionRest: 0.34, label: 'F' },
    { mount: [-1.85, 0, -0.9], steer: false, drive: true, handbrake: true, radius: 0.38, suspensionRest: 0.34, label: 'RL' },
    { mount: [1.85, 0, -0.9], steer: false, drive: true, handbrake: true, radius: 0.38, suspensionRest: 0.34, label: 'RR' },
  ],
};

export const RAFALE_JET: VehicleSpec = {
  label: 'IAF Rafale',
  half: [1.4, 0.88, 4.75],
  colliderOffset: [0, 0.25, 0],
  mass: 4800,
  centerOfMass: [0, -0.3, 0.1],
  engineForce: 76000,
  handbrakeForce: 20000,
  reverseForce: 11000,
  topSpeed: 178,
  antiRollStiffness: 38000,
  downforce: 0,
  maxSteer: 0.44,
  steerRate: 3.5,
  brakeDecel: 14.0,
  frictionSlip: 2.9,
  sideFrictionStiffness: 1.65,
  suspensionStiffness: 52,
  suspensionCompression: 3.1,
  suspensionRelaxation: 2.3,
  maxSuspensionForce: 85000,
  maxSuspensionTravel: 0.28,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 3.25], steer: true, drive: false, handbrake: false, radius: 0.32, suspensionRest: 0.34, label: 'F' },
    { mount: [-1.32, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.36, suspensionRest: 0.34, label: 'RL' },
    { mount: [1.32, 0, -1.2], steer: false, drive: true, handbrake: true, radius: 0.36, suspensionRest: 0.34, label: 'RR' },
  ],
};

/** Boeing C-17 Globemaster III strategic airlifter (53m L x 51.75m W x 16.8m H) with vehicle cargo bay. */
export const C17_GLOBEMASTER: VehicleSpec = {
  label: 'C-17 Globemaster',
  half: [3.1, 2.5, 16.5],
  colliderOffset: [0, 3.8, 0], // raised above cargo bay floor so cars can drive cleanly inside!
  mass: 22000,
  centerOfMass: [0, -0.6, 0.2],
  engineForce: 260000,
  handbrakeForce: 68000,
  reverseForce: 32000,
  topSpeed: 145,
  antiRollStiffness: 95000,
  downforce: 0,
  maxSteer: 0.38,
  steerRate: 2.6,
  brakeDecel: 12.5,
  frictionSlip: 3.1,
  sideFrictionStiffness: 1.8,
  suspensionStiffness: 88,
  suspensionCompression: 3.8,
  suspensionRelaxation: 2.8,
  maxSuspensionForce: 380000,
  maxSuspensionTravel: 0.32,
  flightMode: 'plane',
  wheels: [
    { mount: [0, 0, 14.2], steer: true, drive: false, handbrake: false, radius: 0.56, suspensionRest: 0.42, label: 'F' },
    { mount: [-3.1, 0, -2.2], steer: false, drive: true, handbrake: true, radius: 0.62, suspensionRest: 0.42, label: 'RL' },
    { mount: [3.1, 0, -2.2], steer: false, drive: true, handbrake: true, radius: 0.62, suspensionRest: 0.42, label: 'RR' },
  ],
};
