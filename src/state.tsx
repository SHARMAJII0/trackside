import { createContext, useContext } from 'react';
import type { Units, Vehicle } from './lib/db';

export type Route =
  | { name: 'home' }
  | { name: 'drive' }
  | { name: 'history' }
  | { name: 'fuel' }
  | { name: 'addfill' }
  | { name: 'insights' }
  | { name: 'vehicles' }
  | { name: 'settings' }
  | { name: 'trip'; id: string };

export type RouteName = Route['name'];

export function routeToHash(route: Route): string {
  if (route.name === 'trip') return `#/trip/${route.id}`;
  return `#/${route.name}`;
}

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const name = parts[0];
  switch (name) {
    case 'drive':
    case 'history':
    case 'fuel':
    case 'addfill':
    case 'insights':
    case 'vehicles':
    case 'settings':
      return { name };
    case 'trip':
      if (parts[1]) return { name: 'trip', id: parts[1] };
      return { name: 'history' };
    default:
      return { name: 'home' };
  }
}

export function readRoute(): Route {
  return parseHash(window.location.hash);
}

export interface AppApi {
  route: Route;
  nav: (route: Route) => void;
  vehicles: Vehicle[];
  vehicle: Vehicle | null;
  activeVehicleId: string | null;
  setActiveVehicle: (id: string) => void;
  units: Units;
  setUnits: (units: Units) => void;
}

export const AppCtx = createContext<AppApi | null>(null);

export function useApp(): AppApi {
  const value = useContext(AppCtx);
  if (!value) throw new Error('AppCtx is missing');
  return value;
}
