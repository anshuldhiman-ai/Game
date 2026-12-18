import type { VehicleDefinition } from '../Vehicle';
import { scaleVehicleSpec } from '../../physics/VehiclePhysics';
import {
  ATTACK_CHOPPER,
  AUTO_RICKSHAW,
  B2_BOMBER,
  BOXY_SUV,
  BULLDOZER,
  BUSINESS_JET,
  C17_GLOBEMASTER,
  CESSNA_PLANE,
  CITY_BUS,
  CITY_BUS_V2,
  F1,
  HATCHBACK,
  HELICOPTER,
  JET_PLANE,
  MPV,
  OFFROADER,
  PREMIUM_SUV,
  RAFALE_JET,
  SCANIA_COACH,
  SEDAN,
  SUPERCAR,
  VIP_CHOPPER,
} from './VehicleSpecs';

/**
 * The drivable fleet.
 *
 * Fictionalized Indian-inspired display names; internal ids remain tied to the
 * existing model assets and network spawn catalogue.
 */
const RAW_CATALOGUE: VehicleDefinition[] = [
  {
    id: 'hatchback',
    name: 'Dhoom',
    prompt: 'Dhoom Hatchback',
    spec: HATCHBACK,
    drivable: true,
  },
  {
    id: 'sedan',
    name: 'Veer',
    prompt: 'Veer Sedan',
    spec: SEDAN,
    drivable: true,
  },
  {
    id: 'boxy-suv',
    name: 'Pradhan',
    prompt: 'Pradhan SUV',
    spec: BOXY_SUV,
    drivable: true,
  },
  {
    id: 'premium-suv',
    name: 'Samrat 4x4',
    prompt: 'Samrat 4x4',
    spec: PREMIUM_SUV,
    drivable: true,
  },
  {
    id: 'offroader',
    name: 'Bhima',
    prompt: 'Bhima Off-Roader',
    spec: OFFROADER,
    drivable: true,
  },
  {
    id: 'supercar',
    name: 'Rath',
    prompt: 'Rath Supercar',
    spec: SUPERCAR,
    drivable: true,
  },
  // {
  //   id: 'ferrari',
  //   name: 'Ferrari 458',
  //   prompt: 'Ferrari 458 Italia',
  //   spec: SUPERCAR,
  //   drivable: true,
  // },
  {
    id: 'auto',
    name: 'Auto',
    prompt: 'Auto Rickshaw',
    spec: AUTO_RICKSHAW,
    drivable: true,
  },
  {
    id: 'bus',
    name: 'Sarthi',
    prompt: 'Sarthi City Bus',
    spec: CITY_BUS,
    drivable: true,
  },
  {
    id: 'bus-v2',
    name: 'Volvo v2',
    prompt: 'Volvo Coach v2',
    spec: CITY_BUS_V2,
    drivable: true,
  },
  {
    id: 'bulldozer',
    name: 'Bhoomi Loader',
    prompt: 'Bhoomi 3CX Backhoe Loader',
    spec: BULLDOZER,
    drivable: true,
  },
  {
    id: 'plane',
    name: 'Vayu Jet',
    prompt: 'Vayu High-Speed Jet',
    spec: JET_PLANE,
    drivable: true,
  },
  {
    id: 'rafale',
    name: 'Garuda Rafale',
    prompt: 'Garuda Rafale Fighter',
    spec: RAFALE_JET,
    drivable: true,
  },
  {
    id: 'b2-bomber',
    name: 'Garuda Shadow',
    prompt: 'Garuda Shadow Bomber',
    spec: B2_BOMBER,
    drivable: true,
  },
  {
    id: 'c17-globemaster',
    name: 'Vajra Airlifter',
    prompt: 'Vajra Heavy Airlifter',
    spec: C17_GLOBEMASTER,
    drivable: true,
  },
  {
    id: 'helicopter',
    name: 'Chetak',
    prompt: 'Chetak Helicopter',
    spec: HELICOPTER,
    drivable: true,
  },
  {
    id: 'c172',
    name: 'Cessna 172',
    prompt: 'Cessna 172 Skyhawk',
    spec: CESSNA_PLANE,
    drivable: true,
  },
  {
    id: 'citation',
    name: 'Citation II',
    prompt: 'Citation II Business Jet',
    spec: BUSINESS_JET,
    drivable: true,
  },
  {
    id: 'chopper-rudra',
    name: 'Rudra',
    prompt: 'Rudra Attack Helicopter',
    spec: ATTACK_CHOPPER,
    drivable: true,
  },
  {
    id: 'chopper-vip',
    name: 'Bell 206 VIP',
    prompt: 'Bell 206 VIP Helicopter',
    spec: VIP_CHOPPER,
    drivable: true,
  },
  // --- GLB fleet: optimized real-world models (public/models/cars) ---
  {
    id: 'fortuner',
    name: 'Sherpa SUV',
    prompt: 'Sherpa Premium SUV',
    spec: PREMIUM_SUV,
    drivable: true,
  },
  {
    id: 'scorpio',
    name: 'Yodha 4x4',
    prompt: 'Yodha All-Terrain 4x4',
    spec: BOXY_SUV,
    drivable: true,
  },
  {
    id: 'defender',
    name: 'Aranya 130',
    prompt: 'Aranya Expedition SUV',
    spec: OFFROADER,
    drivable: true,
  },
  {
    id: 'alphard',
    name: 'Saarthi MPV',
    prompt: 'Saarthi Premium MPV',
    spec: MPV,
    drivable: true,
  },
  {
    id: 'scania',
    name: 'Vajra Touring Coach',
    prompt: 'Vajra Long-Distance Coach',
    spec: SCANIA_COACH,
    drivable: true,
  },
  {
    id: 'f1-redbull',
    name: 'Vayu F1',
    prompt: 'Vayu Formula Racer',
    spec: F1,
    drivable: true,
  },
  {
    id: 'f1-audi',
    name: 'Agni F1',
    prompt: 'Agni Formula Racer',
    spec: F1,
    drivable: true,
  },
  {
    id: 'f1-mercedes',
    name: 'Tejas F1',
    prompt: 'Tejas Formula Racer',
    spec: F1,
    drivable: true,
  },
];

/** Fleet scaled by VEHICLE_SIZE_K so vehicles match the player's proportions. */
export const VEHICLE_CATALOGUE: VehicleDefinition[] = RAW_CATALOGUE.map((d) => ({
  ...d,
  spec: scaleVehicleSpec(d.spec),
}));

export function findVehicle(id: string): VehicleDefinition {
  const found = VEHICLE_CATALOGUE.find((v) => v.id === id);
  if (!found) throw new Error(`Unknown vehicle id: ${id}`);
  return found;
}

/**
 * Where each vehicle starts, and which way it faces.
 *
 * Positions keep them on the road network, on the correct side of the
 * carriageway (India drives on the left) and clear of the static geometry.
 */
export const VEHICLE_SPAWNS: Array<{ id: string; x: number; y?: number; z: number; yaw: number; color?: number }> = [
  // Unified Airport Cobblestone Motor Plaza — ONE single clean row (z = 48, yaw = 0),
  // grouped by type, completely clear of the z = 14 raised desert road embankment.
  // Supercars together (x = 212, 219, 226)
  { id: 'supercar', x: 212, z: 48, yaw: 0 },
  { id: 'supercar', x: 219, z: 48, yaw: 0, color: 0x0ea5e9 },
  { id: 'supercar', x: 226, z: 48, yaw: 0, color: 0x10b981 },
  { id: 'premium-suv', x: 255, z: 48, yaw: 0, color: 0xf8fafc },
  // Auto & JCB 3CX (x = 295, 305)
  { id: 'auto', x: 295, z: 48, yaw: 0 },
  { id: 'bulldozer', x: 305, z: 48, yaw: 0, color: 0xf59e0b },
  // Buses together (x = 315, 325)
  { id: 'bus', x: 315, z: 48, yaw: 0 },
  { id: 'bus-v2', x: 325, z: 48, yaw: 0, color: 0x0ea5e9 },
  // Expanded Airport Heliport (3 Helipads at x=168, z=192, 212, 232) & 5 Spacious Plane Bays
  { id: 'helicopter', x: 168, z: 192, yaw: -Math.PI / 2, color: 0x1e293b },
  { id: 'chopper-rudra', x: 168, z: 212, yaw: -Math.PI / 2, color: 0x334155 },
  { id: 'chopper-vip', x: 168, z: 232, yaw: -Math.PI / 2, color: 0xfef3c7 },
  { id: 'plane', x: 170, z: 34, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'rafale', x: 174, z: 62, yaw: -Math.PI / 2, color: 0x64748b },
  { id: 'b2-bomber', x: 185, z: 98, yaw: -Math.PI / 2, color: 0x1e293b },
  { id: 'citation', x: 176, z: 142, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'c172', x: 172, z: 174, yaw: -Math.PI / 2, color: 0x38bdf8 },
  // C-17 Globemaster III Heavy Airlifter parked in the Puddled Cobblestone Motor Plaza
  { id: 'c17-globemaster', x: 278, z: 128, yaw: 0 },
  // SUVs & MPV together (x = 263, 271, 279, 287 — indices preserved for multiplayer sync)
  { id: 'fortuner', x: 263, z: 48, yaw: 0 },
  { id: 'scorpio', x: 271, z: 48, yaw: 0 },
  { id: 'defender', x: 279, z: 48, yaw: 0 },
  { id: 'alphard', x: 287, z: 48, yaw: 0 },
  // F1 Racers together (x = 233, 240, 247)
  { id: 'f1-redbull', x: 233, z: 48, yaw: 0 },
  { id: 'f1-audi', x: 240, z: 48, yaw: 0 },
  { id: 'f1-mercedes', x: 247, z: 48, yaw: 0 },
  // Buses together: Scania Coach (x = 335)
  { id: 'scania', x: 335, z: 48, yaw: 0 },
];
