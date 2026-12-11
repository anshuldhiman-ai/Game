import type { VehicleDefinition } from '../Vehicle';
import {
  AUTO_RICKSHAW,
  BOXY_SUV,
  CITY_BUS,
  HATCHBACK,
  OFFROADER,
  PREMIUM_SUV,
  SEDAN,
  SUPERCAR,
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
export const VEHICLE_SPAWNS: Array<{ id: string; x: number; z: number; yaw: number; color?: number }> = [
  // All vehicles parked neatly in the India Gate Parking Plaza (x = 18..40, z = 102..122).
  { id: 'supercar', x: 20, z: 106, yaw: -Math.PI / 2 },
  // { id: 'ferrari', x: 20, z: 112, yaw: -Math.PI / 2 },
  { id: 'hatchback', x: 20, z: 112, yaw: -Math.PI / 2, color: 0xf97316 },
  { id: 'premium-suv', x: 20, z: 118, yaw: -Math.PI / 2, color: 0xf8fafc },
  { id: 'sedan', x: 27, z: 102, yaw: 0, color: 0x2563eb },
  { id: 'boxy-suv', x: 27, z: 122, yaw: Math.PI, color: 0x15803d },
  { id: 'offroader', x: 34, z: 112, yaw: -Math.PI / 2, color: 0x1e293b },
  { id: 'auto', x: 34, z: 106, yaw: -Math.PI / 2 },
  { id: 'bus', x: 34, z: 118, yaw: -Math.PI / 2 },
];
