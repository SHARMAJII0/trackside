import Dexie, { type Table } from 'dexie';

export type VehicleType = 'car' | 'bike' | 'other';
export type FuelType = 'petrol' | 'diesel' | 'cng' | 'ev' | 'other';
export type Units = 'kmpl' | 'l100' | 'mpg';

export interface Vehicle {
  id: string;
  name: string;
  type: VehicleType;
  fuelType: FuelType;
  plate: string;
  initialOdo: number;
  tankLitres?: number;
  createdAt: number;
}

export interface Trip {
  id: string;
  vehicleId: string;
  startedAt: number;
  endedAt?: number;
  distanceKm: number;
  movingS: number;
  idleS: number;
  avgSpeed: number;
  movingAvg: number;
  topSpeed: number;
  odoStart?: number;
  odoEnd?: number;
  tags: string[];
  notes: string;
  recovered?: boolean;
}

export interface TripPoint {
  id?: number;
  tripId: string;
  t: number;
  lat: number;
  lng: number;
  speed: number;
  accuracy: number;
}

export interface Stop {
  id?: number;
  tripId: string;
  place: string;
  arriveAt: number;
  departAt: number;
  lat: number;
  lng: number;
  dwellS: number;
}

export interface FuelFill {
  id: string;
  vehicleId: string;
  at: number;
  odo: number;
  litres: number;
  amount: number;
  pricePerL: number;
  station: string;
  isFull: boolean;
  odoPhoto?: Blob;
  billPhoto?: Blob;
  ocrText?: string;
  createdAt: number;
}

export interface Setting {
  key: string;
  value: unknown;
}

class TrackSideDB extends Dexie {
  vehicles!: Table<Vehicle, string>;
  trips!: Table<Trip, string>;
  points!: Table<TripPoint, number>;
  stops!: Table<Stop, number>;
  fills!: Table<FuelFill, string>;
  settings!: Table<Setting, string>;

  constructor() {
    super('trackside');
    this.version(1).stores({
      vehicles: 'id, createdAt',
      trips: 'id, vehicleId, startedAt',
      points: '++id, tripId, t',
      stops: '++id, tripId',
      fills: 'id, vehicleId, at, odo',
      settings: 'key'
    });
  }
}

export const db = new TrackSideDB();

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db.settings.get(key);
  return row === undefined ? fallback : (row.value as T);
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

export async function getActiveVehicleId(): Promise<string | null> {
  const saved = await getSetting<string | null>('activeVehicleId', null);
  if (saved && (await db.vehicles.get(saved))) return saved;
  const first = await db.vehicles.orderBy('createdAt').first();
  if (!first) return null;
  await setSetting('activeVehicleId', first.id);
  return first.id;
}
