import { db, getSetting, setSetting, uid, type Trip } from './db';
import {
  applyFix,
  detectStops,
  emptyState,
  geocodeStops,
  stateFromPoints,
  statsFromState,
  type IncrementalState,
  type TrackPoint,
  type TripStats
} from './geo';

export interface LivePoint {
  lat: number;
  lng: number;
  speed?: number;
}

export interface RecorderSnapshot {
  status: 'idle' | 'recording' | 'finishing';
  tripId: string | null;
  startedAt: number | null;
  points: LivePoint[];
  stats: TripStats;
  now: number;
  error: string | null;
}

const zeroStats: TripStats = {
  distanceKm: 0,
  movingS: 0,
  idleS: 0,
  topSpeed: 0,
  avgSpeed: 0,
  movingAvg: 0
};

let snap: RecorderSnapshot = {
  status: 'idle',
  tripId: null,
  startedAt: null,
  points: [],
  stats: zeroStats,
  now: Date.now(),
  error: null
};

const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => fn());
}

function setSnap(patch: Partial<RecorderSnapshot>): void {
  snap = { ...snap, ...patch };
  emit();
}

let currentTripId: string | null = null;
let startedAt = 0;
let state: IncrementalState = emptyState();
let allPoints: TrackPoint[] = [];
let mapPoints: LivePoint[] = [];
let pending: TrackPoint[] = [];
let watchId: number | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let wake: any = null;

function pushPoint(point: TrackPoint): void {
  allPoints.push(point);
  mapPoints.push({ lat: point.lat, lng: point.lng, speed: point.speed * 3.6 });
  pending.push(point);
  if (pending.length >= 40) void flushPoints();
}

async function flushPoints(): Promise<void> {
  if (!currentTripId) return;
  const batch = pending;
  pending = [];
  try {
    if (batch.length) {
      await db.points.bulkAdd(batch.map((p) => ({ ...p, tripId: currentTripId! })));
    }
    if (startedAt) {
      const stats = statsFromState(state, startedAt);
      await db.trips.update(currentTripId, {
        distanceKm: stats.distanceKm,
        movingS: stats.movingS,
        idleS: stats.idleS,
        topSpeed: stats.topSpeed,
        avgSpeed: stats.avgSpeed,
        movingAvg: stats.movingAvg
      });
    }
  } catch {
    /* storage errors are surfaced at the end of the trip */
  }
}

function onFix(pos: GeolocationPosition): void {
  const res = applyFix(state, {
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    t: pos.timestamp || Date.now(),
    speed: pos.coords.speed,
    accuracy: pos.coords.accuracy
  });
  if (!res.accepted || !res.point) return;
  state = res.state;
  pushPoint(res.point);
}

function onGeoError(err: GeolocationPositionError): void {
  let message = 'Location error.';
  if (err.code === err.PERMISSION_DENIED) message = 'Location permission denied. Allow location access and try again.';
  else if (err.code === err.POSITION_UNAVAILABLE) message = 'Location unavailable. Move to an open area.';
  else if (err.code === err.TIMEOUT) message = 'Location timed out. Check GPS and try again.';
  setSnap({ error: message });
}

function beginWatch(): void {
  if (!('geolocation' in navigator)) {
    setSnap({ error: 'This browser does not support geolocation.' });
    return;
  }
  watchId = navigator.geolocation.watchPosition(onFix, onGeoError, {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: 20000
  });
}

function startTimers(): void {
  flushTimer = setInterval(() => {
    void flushPoints();
  }, 8000);
  tickTimer = setInterval(() => {
    if (snap.status !== 'recording') return;
    setSnap({
      now: Date.now(),
      stats: statsFromState(state, startedAt),
      points: mapPoints.slice()
    });
  }, 1000);
}

async function requestWake(): Promise<void> {
  try {
    if ('wakeLock' in navigator) {
      wake = await (navigator as any).wakeLock.request('screen');
    }
  } catch {
    wake = null;
  }
}

async function releaseWake(): Promise<void> {
  try {
    if (wake && typeof wake.release === 'function') await wake.release();
  } catch {
    /* ignore */
  }
  wake = null;
}

function stopTimers(): void {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function beginSession(tripId: string, startTs: number, points: TrackPoint[], initialState: IncrementalState): void {
  currentTripId = tripId;
  startedAt = startTs;
  allPoints = [...points];
  mapPoints = points.map((p) => ({ lat: p.lat, lng: p.lng, speed: p.speed * 3.6 }));
  pending = [];
  state = initialState;
  setSnap({
    status: 'recording',
    tripId,
    startedAt: startTs,
    points: mapPoints.slice(),
    stats: statsFromState(initialState, startTs),
    now: Date.now(),
    error: null
  });
  beginWatch();
  startTimers();
  void requestWake();
}

export async function startTrip(vehicleId: string, odoStart?: number): Promise<string> {
  if (snap.status === 'recording' && currentTripId) return currentTripId;
  const id = uid();
  const startTs = Date.now();
  const trip: Trip = {
    id,
    vehicleId,
    startedAt: startTs,
    distanceKm: 0,
    movingS: 0,
    idleS: 0,
    avgSpeed: 0,
    movingAvg: 0,
    topSpeed: 0,
    odoStart: odoStart && odoStart > 0 ? odoStart : undefined,
    tags: [],
    notes: ''
  };
  await db.trips.put(trip);
  await setSetting('activeTripId', id);
  beginSession(id, startTs, [], emptyState());
  return id;
}

export interface EndTripOptions {
  odoEnd?: number;
  notes?: string;
}

export async function endTrip(options: EndTripOptions = {}): Promise<string | null> {
  if (!currentTripId || !startedAt) return null;
  const tripId = currentTripId;
  const trip = await db.trips.get(tripId);
  setSnap({ status: 'finishing' });
  stopTimers();
  await releaseWake();
  await flushPoints();
  if (pending.length) {
    await db.points.bulkAdd(pending.map((p) => ({ ...p, tripId })));
    pending = [];
  }

  const endedAt = Date.now();
  const stats = statsFromState(state, startedAt, endedAt);
  const odoStart = trip?.odoStart;
  const odoEnd = options.odoEnd && options.odoEnd > 0 ? options.odoEnd : undefined;
  let distanceKm = stats.distanceKm;
  if (odoStart !== undefined && odoEnd !== undefined && odoEnd > odoStart) {
    distanceKm = odoEnd - odoStart;
  }
  const elapsedHours = Math.max(0, (endedAt - startedAt) / 3600000);
  const movingHours = stats.movingS / 3600;

  await db.trips.update(tripId, {
    endedAt,
    distanceKm,
    movingS: stats.movingS,
    idleS: stats.idleS,
    topSpeed: stats.topSpeed,
    avgSpeed: elapsedHours > 0 ? distanceKm / elapsedHours : 0,
    movingAvg: movingHours > 0 ? distanceKm / movingHours : 0,
    odoEnd,
    notes: options.notes ?? trip?.notes ?? ''
  });

  const stops = detectStops(allPoints);
  if (stops.length) {
    await db.stops.bulkAdd(
      stops.map((s) => ({
        tripId,
        place: '',
        lat: s.lat,
        lng: s.lng,
        arriveAt: s.arriveAt,
        departAt: s.departAt,
        dwellS: s.dwellS
      }))
    );
  }

  await setSetting('activeTripId', null);
  currentTripId = null;
  startedAt = 0;
  state = emptyState();
  allPoints = [];
  mapPoints = [];
  pending = [];
  setSnap({
    status: 'idle',
    tripId: null,
    startedAt: null,
    points: [],
    stats: zeroStats,
    now: Date.now(),
    error: null
  });
  void geocodeStops(tripId);
  return tripId;
}

export async function discardTrip(): Promise<void> {
  if (!currentTripId) return;
  const tripId = currentTripId;
  stopTimers();
  await releaseWake();
  await db.points.where('tripId').equals(tripId).delete();
  await db.stops.where('tripId').equals(tripId).delete();
  await db.trips.delete(tripId);
  await setSetting('activeTripId', null);
  currentTripId = null;
  startedAt = 0;
  state = emptyState();
  allPoints = [];
  mapPoints = [];
  pending = [];
  setSnap({
    status: 'idle',
    tripId: null,
    startedAt: null,
    points: [],
    stats: zeroStats,
    now: Date.now(),
    error: null
  });
}

let resuming = false;

export async function resumeIfNeeded(): Promise<void> {
  if (resuming) return;
  if (snap.status === 'recording' && currentTripId) return;
  resuming = true;
  try {
    const savedId = await getSetting<string | null>('activeTripId', null);
    if (!savedId) return;
    const trip = await db.trips.get(savedId);
    if (!trip || trip.endedAt) {
      await setSetting('activeTripId', null);
      return;
    }
    const rows = await db.points.where('tripId').equals(savedId).toArray();
    const points: TrackPoint[] = rows
      .sort((a, b) => a.t - b.t)
      .map((p) => ({ t: p.t, lat: p.lat, lng: p.lng, speed: p.speed, accuracy: p.accuracy }));
    const recovered = stateFromPoints(points);
    beginSession(savedId, trip.startedAt, points, recovered);
  } finally {
    resuming = false;
  }
}

export function subscribeRecorder(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getRecorderSnapshot(): RecorderSnapshot {
  return snap;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && snap.status === 'recording') {
      void requestWake();
    }
  });
}
