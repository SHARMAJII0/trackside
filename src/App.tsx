import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getActiveVehicleId, setSetting, type Units } from './lib/db';
import { AppCtx, readRoute, routeToHash, type Route } from './state';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { Drive } from './pages/Drive';
import { History } from './pages/History';
import { TripDetail } from './pages/TripDetail';
import { Fuel } from './pages/Fuel';
import { AddFill } from './pages/AddFill';
import { Insights } from './pages/Insights';
import { Onboarding, Vehicles } from './pages/Vehicles';
import { Settings } from './pages/Settings';
import { resumeIfNeeded } from './lib/recorder';

export default function App() {
  const [route, setRoute] = useState<Route>(readRoute);
  const vehiclesQuery = useLiveQuery(() => db.vehicles.orderBy('createdAt').toArray(), []);
  const vehicles = useMemo(() => vehiclesQuery ?? [], [vehiclesQuery]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const unitsQuery = useLiveQuery(() => db.settings.get('units'), []);
  const units = (unitsQuery?.value as Units) ?? 'kmpl';

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    void resumeIfNeeded();
  }, []);

  useEffect(() => {
    if (navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
  }, []);

  useEffect(() => {
    if (vehiclesQuery === undefined) return;
    if (activeId && vehicles.some((v) => v.id === activeId)) return;
    let cancelled = false;
    void (async () => {
      const saved = await getActiveVehicleId();
      if (cancelled) return;
      const next = saved ?? vehicles[0]?.id ?? null;
      setActiveId(next);
      if (next) await setSetting('activeVehicleId', next);
    })();
    return () => {
      cancelled = true;
    };
  }, [vehiclesQuery, vehicles, activeId]);

  const nav = (next: Route) => {
    const hash = routeToHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
    setRoute(next);
  };

  const setActiveVehicle = (id: string) => {
    setActiveId(id);
    void setSetting('activeVehicleId', id);
  };

  const setUnits = (value: Units) => {
    void setSetting('units', value);
  };

  const vehicle = vehicles.find((v) => v.id === activeId) ?? vehicles[0] ?? null;

  if (vehiclesQuery === undefined) {
    return (
      <div className="boot">
        <div className="brand large">
          <span className="brand-mark">TS</span>
          <span className="brand-text">
            TRACK<span>SIDE</span>
          </span>
        </div>
        <p className="muted">Warming up the pit wall…</p>
      </div>
    );
  }

  if (vehicles.length === 0) {
    return <Onboarding />;
  }

  const page = (() => {
    switch (route.name) {
      case 'home':
        return <Dashboard />;
      case 'drive':
        return <Drive />;
      case 'history':
        return <History />;
      case 'fuel':
        return <Fuel />;
      case 'addfill':
        return <AddFill />;
      case 'insights':
        return <Insights />;
      case 'vehicles':
        return <Vehicles />;
      case 'settings':
        return <Settings />;
      case 'trip':
        return <TripDetail key={route.id} id={route.id} />;
      default:
        return <Dashboard />;
    }
  })();

  return (
    <AppCtx.Provider
      value={{
        route,
        nav,
        vehicles,
        vehicle,
        activeVehicleId: vehicle?.id ?? null,
        setActiveVehicle,
        units,
        setUnits
      }}
    >
      <Layout vehicles={vehicles}>{page}</Layout>
    </AppCtx.Provider>
  );
}
