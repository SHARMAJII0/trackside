import type { ReactNode } from 'react';
import { Icon } from './UI';
import { useApp, type Route, type RouteName } from '../state';
import type { Vehicle } from '../lib/db';
import { useRecorder } from '../lib/useRecorder';

const tabs: { name: RouteName; label: string; icon: string }[] = [
  { name: 'home', label: 'Home', icon: 'home' },
  { name: 'drive', label: 'Drive', icon: 'drive' },
  { name: 'history', label: 'Trips', icon: 'list' },
  { name: 'fuel', label: 'Fuel', icon: 'fuel' },
  { name: 'insights', label: 'Stats', icon: 'chart' }
];

export function Layout({
  children,
  vehicles
}: {
  children: ReactNode;
  vehicles: Vehicle[];
}) {
  const { route, nav, activeVehicleId, setActiveVehicle } = useApp();
  const recorder = useRecorder();
  const recording = recorder.status === 'recording';
  const activeName = route.name === 'trip' ? 'history' : route.name;

  const onSelect = (value: string) => {
    if (value === '__add') {
      nav({ name: 'vehicles' });
      return;
    }
    setActiveVehicle(value);
  };

  return (
    <div className="app">
      <header className="topbar">
        <button type="button" className="brand" onClick={() => nav({ name: 'home' })}>
          <span className="brand-mark">
            <Icon name="drive" size={17} />
          </span>
          <span className="brand-text">
            TRACK<span>SIDE</span>
          </span>
        </button>
        <div className="topbar-right">
          <select
            className="vehicle-select"
            value={activeVehicleId ?? ''}
            onChange={(e) => onSelect(e.target.value)}
            aria-label="Active vehicle"
          >
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
            <option value="__add">+ Add vehicle</option>
          </select>
          <button
            type="button"
            className={`icon-btn ${route.name === 'settings' ? 'active' : ''}`}
            aria-label="Settings"
            onClick={() => nav({ name: 'settings' })}
          >
            <Icon name="gear" />
          </button>
        </div>
      </header>

      <nav className="nav" aria-label="Main">
        {tabs.map((tab) => (
          <button
            key={tab.name}
            type="button"
            className={`nav-item ${activeName === tab.name ? 'active' : ''}`}
            onClick={() => nav({ name: tab.name } as Route)}
          >
            <Icon name={tab.icon} size={18} />
            <span>{tab.label}</span>
            {tab.name === 'drive' && recording && <span className="live-dot" />}
          </button>
        ))}
      </nav>

      <main className="main">{children}</main>

      <nav className="bottom-nav" aria-label="Main">
        {tabs.map((tab) => (
          <button
            key={tab.name}
            type="button"
            className={`bottom-item ${activeName === tab.name ? 'active' : ''}`}
            onClick={() => nav({ name: tab.name } as Route)}
          >
            <span className="bottom-icon">
              <Icon name={tab.icon} size={21} />
              {tab.name === 'drive' && recording && <span className="live-dot" />}
            </span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
