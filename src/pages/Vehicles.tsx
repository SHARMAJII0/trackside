import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, setSetting, uid, type FuelType, type Vehicle, type VehicleType } from '../lib/db';
import { useApp } from '../state';
import { Card, Empty, Field, Icon, Modal, PageHead } from '../components/UI';
import { fmtDistance } from '../lib/format';
import { computeFuel } from '../lib/fuel';

export interface VehicleValues {
  name: string;
  type: VehicleType;
  fuelType: FuelType;
  plate: string;
  initialOdo: number;
  tankLitres?: number;
}

export function VehicleForm({
  initial,
  submitLabel,
  onSubmit,
  busy,
  error
}: {
  initial?: Vehicle;
  submitLabel: string;
  onSubmit: (values: VehicleValues) => Promise<void>;
  busy?: boolean;
  error?: string | null;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<VehicleType>(initial?.type ?? 'car');
  const [fuelType, setFuelType] = useState<FuelType>(initial?.fuelType ?? 'petrol');
  const [plate, setPlate] = useState(initial?.plate ?? '');
  const [initialOdo, setInitialOdo] = useState(initial ? String(initial.initialOdo) : '');
  const [tank, setTank] = useState(initial?.tankLitres ? String(initial.tankLitres) : '');
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim()) {
      setLocalError('Give the vehicle a name.');
      return;
    }
    const odo = Number(initialOdo);
    const tankValue = Number(tank);
    setLocalError(null);
    await onSubmit({
      name: name.trim(),
      type,
      fuelType,
      plate: plate.trim().toUpperCase(),
      initialOdo: isFinite(odo) && odo >= 0 ? odo : 0,
      tankLitres: isFinite(tankValue) && tankValue > 0 ? tankValue : undefined
    });
  };

  return (
    <div className="stack">
      <div className="form-grid">
        <Field label="Name">
          <input className="input" type="text" placeholder="Swift, Classic 350…" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Number plate (optional)">
          <input className="input" type="text" placeholder="PB 10 AB 1234" value={plate} onChange={(e) => setPlate(e.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Type">
          <select className="input" value={type} onChange={(e) => setType(e.target.value as VehicleType)}>
            <option value="car">Car</option>
            <option value="bike">Bike</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="Fuel">
          <select className="input" value={fuelType} onChange={(e) => setFuelType(e.target.value as FuelType)}>
            <option value="petrol">Petrol</option>
            <option value="diesel">Diesel</option>
            <option value="cng">CNG</option>
            <option value="ev">Electric</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="Current odometer (km)">
          <input className="input num" type="number" inputMode="numeric" placeholder="e.g. 24100" value={initialOdo} onChange={(e) => setInitialOdo(e.target.value)} />
        </Field>
        <Field label="Tank size (L, optional)" hint="Unlocks the full-tank range estimate.">
          <input className="input num" type="number" inputMode="decimal" step="0.1" placeholder="e.g. 42" value={tank} onChange={(e) => setTank(e.target.value)} />
        </Field>
      </div>
      {(localError || error) && <div className="alert error">{localError ?? error}</div>}
      <button type="button" className="btn primary block" onClick={() => void submit()} disabled={busy}>
        {busy ? 'Saving…' : submitLabel}
      </button>
    </div>
  );
}

export function Onboarding() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (values: VehicleValues) => {
    setBusy(true);
    setError(null);
    try {
      const id = uid();
      await db.vehicles.put({ ...values, id, createdAt: Date.now() });
      await setSetting('activeVehicleId', id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the vehicle.');
      setBusy(false);
    }
  };

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <div className="brand large">
          <span className="brand-mark">
            <Icon name="drive" size={20} />
          </span>
          <span className="brand-text">
            TRACK<span>SIDE</span>
          </span>
        </div>
        <p className="eyebrow">Every lap. Every litre.</p>
        <h1>Set up your garage</h1>
        <p className="muted">
          Add your first vehicle to start recording drives, fuel bills and real mileage. Everything stays on this device.
        </p>
        <VehicleForm submitLabel="Add vehicle" onSubmit={create} busy={busy} error={error} />
        <p className="muted small center">Private by design · no account · works offline</p>
      </div>
    </div>
  );
}

export function Vehicles() {
  const { vehicles, activeVehicleId, setActiveVehicle, nav } = useApp();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [deleting, setDeleting] = useState<Vehicle | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fills = useLiveQuery(() => db.fills.toArray(), []) ?? [];
  const trips = useLiveQuery(() => db.trips.toArray(), []) ?? [];

  const statsFor = (id: string) => {
    const vehicleFills = fills.filter((f) => f.vehicleId === id);
    const summary = computeFuel(vehicleFills);
    const km = trips.filter((t) => t.vehicleId === id).reduce((s, t) => s + t.distanceKm, 0);
    const odo = vehicleFills.length
      ? vehicleFills.reduce((max, f) => Math.max(max, f.odo), 0)
      : 0;
    return { km, odo, fills: vehicleFills.length, overall: summary.overallKmpl };
  };

  const create = async (values: VehicleValues) => {
    setBusy(true);
    setError(null);
    try {
      const id = uid();
      await db.vehicles.put({ ...values, id, createdAt: Date.now() });
      if (!activeVehicleId) await setActiveVehicle(id);
      setAdding(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const update = async (values: VehicleValues) => {
    if (!editing) return;
    setBusy(true);
    setError(null);
    try {
      await db.vehicles.put({ ...editing, ...values });
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      const vehicleTrips = await db.trips.where('vehicleId').equals(deleting.id).toArray();
      await db.transaction('rw', db.vehicles, db.trips, db.points, db.stops, db.fills, async () => {
        for (const trip of vehicleTrips) {
          await db.points.where('tripId').equals(trip.id).delete();
          await db.stops.where('tripId').equals(trip.id).delete();
        }
        await db.trips.where('vehicleId').equals(deleting.id).delete();
        await db.fills.where('vehicleId').equals(deleting.id).delete();
        await db.vehicles.delete(deleting.id);
      });
      if (activeVehicleId === deleting.id) await setSetting('activeVehicleId', null);
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHead
        eyebrow="Garage"
        title="Vehicles"
        sub="Each vehicle keeps its own trips, fill-ups and mileage."
        action={
          <div className="head-actions">
            <button type="button" className="btn ghost sm" onClick={() => nav({ name: 'settings' })}>
              Settings
            </button>
            <button type="button" className="btn primary" onClick={() => setAdding(true)}>
              <Icon name="plus" size={17} />
              Add
            </button>
          </div>
        }
      />

      {vehicles.length === 0 ? (
        <Empty icon="car" title="Garage is empty" body="Add a vehicle to get started.">
          <button type="button" className="btn primary" onClick={() => setAdding(true)}>
            Add vehicle
          </button>
        </Empty>
      ) : (
        <div className="vehicle-grid">
          {vehicles.map((vehicle) => {
            const stats = statsFor(vehicle.id);
            const active = vehicle.id === activeVehicleId;
            return (
              <Card key={vehicle.id} className={`vehicle-card ${active ? 'active' : ''}`}>
                <div className="vehicle-head">
                  <div className="vehicle-icon">
                    <Icon name="car" size={22} />
                  </div>
                  <div className="vehicle-title">
                    <h2>{vehicle.name}</h2>
                    <span className="muted small">
                      {vehicle.plate || 'No plate'} · {vehicle.fuelType.toUpperCase()} · {vehicle.type}
                    </span>
                  </div>
                  {active && <span className="badge red">Active</span>}
                </div>
                <div className="vehicle-stats">
                  <div>
                    <span className="stat-label">Drives</span>
                    <strong className="num">{trips.filter((t) => t.vehicleId === vehicle.id).length}</strong>
                  </div>
                  <div>
                    <span className="stat-label">Distance</span>
                    <strong className="num">{fmtDistance(stats.km)}</strong>
                  </div>
                  <div>
                    <span className="stat-label">Fills</span>
                    <strong className="num">{stats.fills}</strong>
                  </div>
                </div>
                <div className="vehicle-actions">
                  {!active && (
                    <button type="button" className="btn ghost sm" onClick={() => void setActiveVehicle(vehicle.id)}>
                      Set active
                    </button>
                  )}
                  <button type="button" className="btn ghost sm" onClick={() => setEditing(vehicle)}>
                    Edit
                  </button>
                  <button type="button" className="icon-btn danger" aria-label="Delete vehicle" onClick={() => setDeleting(vehicle)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={adding} title="Add vehicle" onClose={() => setAdding(false)}>
        <VehicleForm
          submitLabel="Save vehicle"
          onSubmit={async (values) => {
            await create(values);
          }}
          busy={busy}
          error={error}
        />
      </Modal>

      <Modal open={editing !== null} title="Edit vehicle" onClose={() => setEditing(null)}>
        {editing && (
          <VehicleForm
            initial={editing}
            submitLabel="Save changes"
            onSubmit={async (values) => {
              await update(values);
            }}
            busy={busy}
            error={error}
          />
        )}
      </Modal>

      <Modal
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? 'vehicle'}?`}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setDeleting(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn danger" onClick={() => void remove()} disabled={busy}>
              Delete vehicle
            </button>
          </>
        }
      >
        <p className="muted">All drives, routes, stops and fill-ups for this vehicle will be deleted permanently.</p>
      </Modal>
    </div>
  );
}
