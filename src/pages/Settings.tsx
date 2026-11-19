import { useEffect, useState } from 'react';
import { useApp } from '../state';
import { Card, Icon, Modal, PageHead, Segmented } from '../components/UI';
import type { Units } from '../lib/db';
import { useInstallPrompt } from '../lib/hooks';
import { clearAllData, downloadBlob, exportData, importData } from '../lib/exportImport';
import { fmtDate } from '../lib/format';

export function Settings() {
  const { units, setUnits, nav } = useApp();
  const { available, promptInstall } = useInstallPrompt();
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  useEffect(() => {
    if (!navigator.storage?.persisted) return;
    let cancelled = false;
    void navigator.storage.persisted().then((value) => {
      if (!cancelled) setPersisted(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const doExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob = await exportData();
      const date = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `trackside-backup-${date}.json`);
      setStatus('Backup downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importData(file);
      setStatus(`Imported ${result.vehicles} vehicles, ${result.trips} drives, ${result.fills} fill-ups. Reloading…`);
      setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
      setBusy(false);
    }
  };

  const doClear = async () => {
    setBusy(true);
    try {
      await clearAllData();
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear data.');
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHead
        eyebrow="Settings"
        title="Preferences & data"
        sub="Local-first: your drives, receipts and photos never leave this device unless you export them."
        action={
          <button type="button" className="btn ghost sm" onClick={() => nav({ name: 'home' })}>
            <Icon name="back" size={16} />
            Back
          </button>
        }
      />

      <Card title="Units">
        <Segmented<Units>
          value={units}
          onChange={(value) => void setUnits(value)}
          options={[
            { value: 'kmpl', label: 'km/L' },
            { value: 'l100', label: 'L/100 km' },
            { value: 'mpg', label: 'mpg' }
          ]}
        />
        <p className="muted small">Mileage is always calculated in km/L and converted for display.</p>
      </Card>

      <Card title="App">
        <div className="settings-rows">
          <button type="button" className="settings-row" onClick={() => nav({ name: 'vehicles' })}>
            <span className="settings-row-main">
              <Icon name="car" size={18} />
              Manage vehicles
            </span>
            <Icon name="back" size={16} className="flip" />
          </button>
          {available && (
            <button type="button" className="settings-row" onClick={() => void promptInstall()}>
              <span className="settings-row-main">
                <Icon name="download" size={18} />
                Install TrackSide on this device
              </span>
              <span className="badge red">PWA</span>
            </button>
          )}
        </div>
        {!standalone && (
          <div className="note-box">
            <h3>Install on your phone</h3>
            <p>
              Android: browser menu → <strong>Install app</strong>. iPhone/iPad: Share → <strong>Add to Home Screen</strong>. Installed
              mode gets a full-screen app and keeps the screen awake while recording.
            </p>
          </div>
        )}
      </Card>

      <Card title="Backup">
        <p className="muted">
          Export everything (vehicles, drives, GPS routes, fill-ups and receipt photos) as one JSON file. Import replaces the current data.
        </p>
        <div className="row-actions">
          <button type="button" className="btn ghost" onClick={() => void doExport()} disabled={busy}>
            <Icon name="download" size={17} />
            Export backup
          </button>
          <label className={`btn ghost ${busy ? 'disabled' : ''}`}>
            <Icon name="upload" size={17} />
            Import backup
            <input type="file" accept="application/json,.json" hidden disabled={busy} onChange={(e) => void doImport(e.target.files?.[0])} />
          </label>
        </div>
        {status && <p className="status ok">{status}</p>}
        {error && <p className="status err">{error}</p>}
      </Card>

      <Card title="About">
        <div className="about-grid">
          <div>
            <span className="stat-label">Version</span>
            <strong>0.1.0</strong>
          </div>
          <div>
            <span className="stat-label">Storage</span>
            <strong>{persisted ? 'Protected' : 'On this device'}</strong>
          </div>
          <div>
            <span className="stat-label">Maps</span>
            <strong>OpenStreetMap</strong>
          </div>
          <div>
            <span className="stat-label">Today</span>
            <strong>{fmtDate(Date.now())}</strong>
          </div>
        </div>
        <div className="note-box">
          <h3>Limits worth knowing</h3>
          <ul>
            <li>As a web app, GPS pauses if you lock the screen or switch apps. Keep TrackSide open while driving.</li>
            <li>OCR runs through an online engine the first time; after that the browser caches it. Always confirm numbers.</li>
            <li>Mileage is an estimate between full tanks and gets better with more fill-ups.</li>
            <li>Map tiles need a connection. Saved trips and stats work offline.</li>
            <li>Browser data can be wiped by clearing site data — export a backup regularly.</li>
          </ul>
        </div>
      </Card>

      <Card title="Danger zone">
        <p className="muted">Remove every vehicle, drive, photo and fill-up from this device.</p>
        <button type="button" className="btn danger" onClick={() => setClearOpen(true)} disabled={busy}>
          <Icon name="trash" size={17} />
          Clear all data
        </button>
      </Card>

      <Modal
        open={clearOpen}
        title="Clear all data?"
        onClose={() => setClearOpen(false)}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setClearOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn danger" onClick={() => void doClear()} disabled={busy}>
              Delete everything
            </button>
          </>
        }
      >
        <p className="muted">This cannot be undone. Export a backup first if you might want this data later.</p>
      </Modal>
    </div>
  );
}
