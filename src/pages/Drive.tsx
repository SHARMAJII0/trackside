import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { useApp } from '../state';
import { Card, Icon, Modal, PageHead, Stat } from '../components/UI';
import { MapView } from '../components/MapView';
import { fmtDistance, fmtDuration } from '../lib/format';
import { discardTrip, endTrip, startTrip } from '../lib/recorder';
import { useRecorder } from '../lib/useRecorder';
import { lastOdometer } from '../lib/fuel';

export function Drive() {
  const { vehicle, nav } = useApp();
  const rec = useRecorder();
  const [odoStart, setOdoStart] = useState('');
  const [busy, setBusy] = useState(false);
  const [finishOpen, setFinishOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [odoEnd, setOdoEnd] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [permission, setPermission] = useState<PermissionState | 'unknown'>('unknown');

  const fills = useLiveQuery(async () => {
    if (!vehicle) return [];
    return db.fills.where('vehicleId').equals(vehicle.id).toArray();
  }, [vehicle?.id]) ?? [];

  useEffect(() => {
    let status: PermissionStatus | null = null;
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((s) => {
          status = s;
          setPermission(s.state);
          s.onchange = () => setPermission(s.state);
        })
        .catch(() => setPermission('unknown'));
    }
    return () => {
      if (status) status.onchange = null;
    };
  }, []);

  if (!vehicle) return null;

  const recording = rec.status === 'recording' || rec.status === 'finishing';
  const elapsed = rec.startedAt ? Math.max(0, (rec.now - rec.startedAt) / 1000) : 0;
  const liveAvg = elapsed > 0 ? rec.stats.distanceKm / (elapsed / 3600) : 0;
  const estimatedOdo = lastOdometer(fills, vehicle.initialOdo) + rec.stats.distanceKm;

  const begin = async () => {
    setBusy(true);
    setFormError(null);
    try {
      const parsed = Number(odoStart);
      await startTrip(vehicle.id, isFinite(parsed) ? parsed : undefined);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not start recording.');
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setFormError(null);
    const parsed = odoEnd.trim() ? Number(odoEnd) : undefined;
    try {
      const id = await endTrip({ odoEnd: parsed, notes });
      setFinishOpen(false);
      setNotes('');
      setOdoEnd('');
      if (id) nav({ name: 'trip', id });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save this drive.');
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    setBusy(true);
    try {
      await discardTrip();
      setDiscardOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (!recording) {
    return (
      <div className="page">
        <PageHead
          eyebrow="Telemetry"
          title="Ready to roll"
          sub="TrackSide records GPS points every few seconds and turns them into distance, speed and stops."
        />

        {rec.error && (
          <div className="alert error" role="alert">
            {rec.error}
          </div>
        )}
        {permission === 'denied' && (
          <div className="alert warn">
            Location is blocked for this site. Open your browser settings, allow location for TrackSide, then reload.
          </div>
        )}

        <div className="start-grid">
          <Card title="Before you start">
            <ul className="check-list">
              <li>
                <Icon name="check" size={16} /> Keep the phone mounted and the screen on — TrackSide asks the browser to hold a wake lock.
              </li>
              <li>
                <Icon name="check" size={16} /> Safari and Chrome may pause GPS if you lock the screen or switch apps. Keep TrackSide in the foreground.
              </li>
              <li>
                <Icon name="check" size={16} /> First fix can take up to 30 seconds outdoors. Distance is skipped until accuracy is good.
              </li>
              <li>
                <Icon name="check" size={16} /> Ending the drive saves the trip instantly; stops are detected after 45 seconds.
              </li>
            </ul>
          </Card>

          <Card title="Start a recording">
            <label className="field">
              <span className="field-label">Starting odometer (optional)</span>
              <input
                className="input num"
                type="number"
                inputMode="numeric"
                placeholder={`e.g. ${Math.round(lastOdometer(fills, vehicle.initialOdo))}`}
                value={odoStart}
                onChange={(e) => setOdoStart(e.target.value)}
              />
              <span className="field-hint">Enter it now and the end reading later for odometer-accurate distance.</span>
            </label>
            {formError && <div className="alert error">{formError}</div>}
            <button type="button" className="btn primary block lg" onClick={() => void begin()} disabled={busy}>
              <Icon name="drive" size={19} />
              {busy ? 'Starting…' : 'Start recording'}
            </button>
            <p className="muted small center">Recording continues while you browse other tabs in TrackSide.</p>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="page live-page">
      <PageHead
        eyebrow="Recording"
        title="Drive in progress"
        sub={`${fmtDuration(elapsed)} elapsed · ${rec.points.length} GPS points`}
        action={
          <span className="pill live">
            <span className="live-dot" />
            LIVE
          </span>
        }
      />

      {rec.error && (
        <div className="alert error" role="alert">
          {rec.error}
        </div>
      )}

      <MapView points={rec.points} follow height={300} className="card-padless" />

      <div className="stats-grid hero-stats">
        <Stat label="Distance" value={rec.stats.distanceKm.toFixed(2)} unit="km" tone="red" />
        <Stat label="Top speed" value={Math.round(rec.stats.topSpeed)} unit="km/h" />
        <Stat label="Live avg" value={Math.round(liveAvg)} unit="km/h" />
        <Stat label="Moving avg" value={Math.round(rec.stats.movingAvg)} unit="km/h" />
        <Stat label="Moving time" value={fmtDuration(rec.stats.movingS)} />
        <Stat label="Stopped" value={fmtDuration(rec.stats.idleS)} />
      </div>

      {rec.points.length === 0 && (
        <div className="alert info">
          Waiting for a GPS fix… go outdoors or check that location permission is allowed.
        </div>
      )}

      <div className="row-actions sticky-actions">
        <button type="button" className="btn danger" onClick={() => setDiscardOpen(true)} disabled={busy}>
          Discard
        </button>
        <button type="button" className="btn primary" onClick={() => setFinishOpen(true)} disabled={busy || rec.status === 'finishing'}>
          <Icon name="check" size={18} />
          Finish drive
        </button>
      </div>

      <Modal
        open={finishOpen}
        title="Finish this drive"
        onClose={() => setFinishOpen(false)}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setFinishOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={() => void finish()} disabled={busy}>
              {busy ? 'Saving…' : 'Save drive'}
            </button>
          </>
        }
      >
        <div className="summary-strip">
          <div>
            <span className="stat-label">Distance</span>
            <strong className="num">{fmtDistance(rec.stats.distanceKm)}</strong>
          </div>
          <div>
            <span className="stat-label">Duration</span>
            <strong className="num">{fmtDuration(elapsed)}</strong>
          </div>
          <div>
            <span className="stat-label">Top speed</span>
            <strong className="num">{Math.round(rec.stats.topSpeed)} km/h</strong>
          </div>
        </div>
        {formError && <div className="alert error">{formError}</div>}
        <label className="field">
          <span className="field-label">Ending odometer (optional)</span>
          <input
            className="input num"
            type="number"
            inputMode="numeric"
            placeholder={`≈ ${Math.round(estimatedOdo)}`}
            value={odoEnd}
            onChange={(e) => setOdoEnd(e.target.value)}
          />
          <span className="field-hint">If entered (and a start reading exists), odometer distance replaces GPS distance.</span>
        </label>
        <label className="field">
          <span className="field-label">Notes</span>
          <textarea
            className="input"
            rows={3}
            placeholder="Anything worth remembering about this drive…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
      </Modal>

      <Modal
        open={discardOpen}
        title="Discard this recording?"
        onClose={() => setDiscardOpen(false)}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setDiscardOpen(false)} disabled={busy}>
              Keep recording
            </button>
            <button type="button" className="btn danger" onClick={() => void discard()} disabled={busy}>
              Discard
            </button>
          </>
        }
      >
        <p className="muted">The GPS points and stats will be deleted. This cannot be undone.</p>
      </Modal>
    </div>
  );
}
