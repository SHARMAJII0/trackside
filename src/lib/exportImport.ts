import { db, type FuelFill, type Setting, type Stop, type Trip, type TripPoint, type Vehicle } from './db';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  return res.blob();
}

interface ExportShape {
  app: string;
  version: number;
  exportedAt: string;
  vehicles: Vehicle[];
  trips: Trip[];
  points: TripPoint[];
  stops: Stop[];
  fills: (Omit<FuelFill, 'odoPhoto' | 'billPhoto'> & { odoPhoto?: string; billPhoto?: string })[];
  settings: Setting[];
}

export async function exportData(): Promise<Blob> {
  const fills = await db.fills.toArray();
  const encodedFills: ExportShape['fills'] = [];
  for (const fill of fills) {
    encodedFills.push({
      ...fill,
      odoPhoto: fill.odoPhoto ? await blobToDataUrl(fill.odoPhoto) : undefined,
      billPhoto: fill.billPhoto ? await blobToDataUrl(fill.billPhoto) : undefined
    });
  }
  const payload: ExportShape = {
    app: 'trackside',
    version: 1,
    exportedAt: new Date().toISOString(),
    vehicles: await db.vehicles.toArray(),
    trips: await db.trips.toArray(),
    points: await db.points.toArray(),
    stops: await db.stops.toArray(),
    fills: encodedFills,
    settings: await db.settings.toArray()
  };
  return new Blob([JSON.stringify(payload)], { type: 'application/json' });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function importData(file: File): Promise<{ vehicles: number; trips: number; fills: number }> {
  const text = await file.text();
  const data = JSON.parse(text) as Partial<ExportShape>;
  if (data.app !== 'trackside' || !Array.isArray(data.vehicles)) {
    throw new Error('This file is not a TrackSide backup.');
  }
  const fills: FuelFill[] = [];
  for (const f of data.fills ?? []) {
    fills.push({
      ...f,
      odoPhoto: f.odoPhoto ? await dataUrlToBlob(f.odoPhoto) : undefined,
      billPhoto: f.billPhoto ? await dataUrlToBlob(f.billPhoto) : undefined
    });
  }
  await db.transaction('rw', db.vehicles, db.trips, db.points, db.stops, db.fills, async () => {
    await Promise.all([
      db.vehicles.clear(),
      db.trips.clear(),
      db.points.clear(),
      db.stops.clear(),
      db.fills.clear()
    ]);
    await db.vehicles.bulkPut(data.vehicles ?? []);
    await db.trips.bulkPut(data.trips ?? []);
    if (data.points?.length) await db.points.bulkAdd((data.points ?? []).map(({ id: _id, ...p }) => p));
    if (data.stops?.length) await db.stops.bulkAdd((data.stops ?? []).map(({ id: _id, ...s }) => s));
    await db.fills.bulkPut(fills);
  });
  for (const s of data.settings ?? []) {
    if (s.key === 'activeTripId') continue;
    await db.settings.put(s);
  }
  return {
    vehicles: data.vehicles?.length ?? 0,
    trips: data.trips?.length ?? 0,
    fills: fills.length
  };
}

export async function clearAllData(): Promise<void> {
  await db.delete();
}
