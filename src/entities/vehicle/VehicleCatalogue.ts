import type { VehicleDefinition } from '../Vehicle';
import {
  ATTACK_CHOPPER,
  AUTO_RICKSHAW,
  B2_BOMBER,
  BOXY_SUV,
  BULLDOZER,
  BUSINESS_JET,
  CESSNA_PLANE,
  CITY_BUS,
  CITY_BUS_V2,
  HATCHBACK,
  HELICOPTER,
  JET_PLANE,
  OFFROADER,
  PREMIUM_SUV,
  RAFALE_JET,
  SEDAN,
  SUPERCAR,
  VIP_CHOPPER,
} from './VehicleSpecs';

/**
 * The drivable fleet.
 *
 * These are original designs built to the proportions, weight and power of the
 * Indian vehicles they represent rather than licensed models, so the game can
 * ship them freely. The names are the game's own.
 */
export const VEHICLE_CATALOGUE: VehicleDefinition[] = [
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
    name: 'Garuda',
    prompt: 'Garuda Bulldozer',
    spec: BULLDOZER,
    drivable: true,
  },
  {
    id: 'plane',
    name: 'Tejas Jet',
    prompt: 'Tejas Jet Plane',
    spec: JET_PLANE,
    drivable: true,
  },
  {
    id: 'rafale',
    name: 'IAF Rafale',
    prompt: 'IAF Rafale',
    spec: RAFALE_JET,
    drivable: true,
  },
  {
    id: 'b2-bomber',
    name: 'B-2 Stealth Bomber',
    prompt: 'B-2 Stealth Bomber',
    spec: B2_BOMBER,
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
];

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
  // Ordered India Gate Parking bays (all safely inside z <= 116 < 120 world wall).
  { id: 'supercar', x: 22, z: 94, yaw: -Math.PI / 2 },
  { id: 'supercar', x: 22, z: 100, yaw: -Math.PI / 2, color: 0x0ea5e9 },
  { id: 'supercar', x: 22, z: 106, yaw: -Math.PI / 2, color: 0x10b981 },
  { id: 'premium-suv', x: 22, z: 112, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'auto', x: 39, z: 93, yaw: -Math.PI / 2 },
  { id: 'bulldozer', x: 39, z: 100, yaw: -Math.PI / 2, color: 0xf59e0b },
  { id: 'bus', x: 39, z: 107, yaw: -Math.PI / 2 },
  { id: 'bus-v2', x: 39, z: 114, yaw: -Math.PI / 2, color: 0x0ea5e9 },
  // Unified Airport Heliport (3 Helipads at x=164, z=132, 148, 164) & 5 Airport Plane Bays
  { id: 'helicopter', x: 164, z: 132, yaw: -Math.PI / 2, color: 0x1e293b },
  { id: 'chopper-rudra', x: 164, z: 148, yaw: -Math.PI / 2, color: 0x334155 },
  { id: 'chopper-vip', x: 164, z: 164, yaw: -Math.PI / 2, color: 0xfef3c7 },
  { id: 'plane', x: 162, z: 36, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'rafale', x: 162, z: 54, yaw: -Math.PI / 2, color: 0x64748b },
  { id: 'b2-bomber', x: 162, z: 74, yaw: -Math.PI / 2, color: 0x1e293b },
  { id: 'citation', x: 162, z: 94, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'c172', x: 162, z: 114, yaw: -Math.PI / 2, color: 0x38bdf8 },
];
