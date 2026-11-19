import type { Units } from './db';

export function fmtDistance(km: number): string {
  if (!isFinite(km)) return '—';
  if (Math.abs(km) < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

export function fmtSpeed(kmh: number): string {
  if (!isFinite(kmh)) return '—';
  return `${Math.round(kmh)} km/h`;
}

export function fmtDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

export function fmtMoney(n: number, decimals = 0): string {
  if (!isFinite(n)) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: decimals,
    minimumFractionDigits: decimals
  }).format(n);
}

export function fmtMileage(kmpl: number | null | undefined, units: Units): string {
  if (kmpl === null || kmpl === undefined || !isFinite(kmpl) || kmpl <= 0) return '—';
  if (units === 'l100') return `${(100 / kmpl).toFixed(1)} L/100km`;
  if (units === 'mpg') return `${(kmpl * 2.352).toFixed(1)} mpg`;
  return `${kmpl.toFixed(1)} km/L`;
}

export function mileageUnit(units: Units): string {
  if (units === 'l100') return 'L/100km';
  if (units === 'mpg') return 'mpg';
  return 'km/L';
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDateTime(ts: number): string {
  return `${fmtDate(ts)} · ${fmtTime(ts)}`;
}

export function monthLabel(ts: number): string {
  return new Date(ts).toLocaleDateString('en-IN', { month: 'short' });
}

export function startOfDay(ts = Date.now()): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function startOfWeek(ts = Date.now()): number {
  const d = new Date(startOfDay(ts));
  const day = d.getDay();
  const diff = (day + 6) % 7;
  d.setDate(d.getDate() - diff);
  return d.getTime();
}

export function monthStart(ts = Date.now()): number {
  const d = new Date(ts);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function relativeDay(ts: number): string {
  const today = startOfDay();
  const day = startOfDay(ts);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return fmtDate(ts);
}
