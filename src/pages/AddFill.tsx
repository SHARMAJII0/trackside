import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, uid } from '../lib/db';
import { useApp } from '../state';
import { Card, Field, Icon, PageHead, PhotoField, Spinner } from '../components/UI';
import { fmtMileage } from '../lib/format';
import { readBill, readOdometer } from '../lib/ocr';

function toInputValue(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AddFill() {
  const { vehicle, nav, units } = useApp();
  const [at, setAt] = useState(toInputValue(Date.now()));
  const [odo, setOdo] = useState('');
  const [litres, setLitres] = useState('');
  const [amount, setAmount] = useState('');
  const [price, setPrice] = useState('');
  const [priceAuto, setPriceAuto] = useState(true);
  const [station, setStation] = useState('');
  const [isFull, setIsFull] = useState(true);
  const [odoPhoto, setOdoPhoto] = useState<Blob | undefined>();
  const [billPhoto, setBillPhoto] = useState<Blob | undefined>();
  const [ocrStatus, setOcrStatus] = useState<string | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const fills = useLiveQuery(async () => {
    if (!vehicle) return [];
    return db.fills.where('vehicleId').equals(vehicle.id).toArray();
  }, [vehicle?.id]) ?? [];

  useEffect(() => {
    if (!priceAuto) return;
    const l = Number(litres);
    const a = Number(amount);
    if (l > 0 && a > 0) setPrice((a / l).toFixed(2));
    else setPrice('');
  }, [litres, amount, priceAuto]);

  const preview = useMemo(() => {
    const draftOdo = Number(odo);
    const draftLitres = Number(litres);
    if (!isFull || draftOdo <= 0 || draftLitres <= 0) return null;
    const previous = fills
      .filter((f) => f.isFull && f.odo < draftOdo)
      .sort((a, b) => b.odo - a.odo)[0];
    if (!previous) return null;
    const partialLitres = fills
      .filter((f) => f.odo > previous.odo && f.odo <= draftOdo)
      .reduce((sum, f) => sum + f.litres, 0);
    const totalLitres = partialLitres + draftLitres;
    const distance = draftOdo - previous.odo;
    if (totalLitres <= 0 || distance <= 0) return null;
    return { kmpl: distance / totalLitres, distance, totalLitres };
  }, [fills, isFull, odo, litres]);

  const maxOdo = fills.reduce((max, f) => Math.max(max, f.odo), 0);
  const lowerThanLast = Number(odo) > 0 && maxOdo > 0 && Number(odo) < maxOdo;

  if (!vehicle) return null;

  const scanOdometer = async () => {
    if (!odoPhoto) return;
    setOcrBusy(true);
    setOcrStatus('Starting OCR…');
    try {
      const result = await readOdometer(odoPhoto, setOcrStatus);
      if (result.value !== null) {
        setOdo(String(result.value));
        setOcrStatus(`Odometer read: ${result.value.toLocaleString('en-IN')} km`);
      } else {
        setOcrStatus('Could not read the digits — type the reading manually.');
      }
    } catch (err) {
      setOcrStatus(err instanceof Error ? err.message : 'OCR failed.');
    } finally {
      setOcrBusy(false);
    }
  };

  const scanBill = async () => {
    if (!billPhoto) return;
    setOcrBusy(true);
    setOcrStatus('Starting OCR…');
    try {
      const { fields } = await readBill(billPhoto, setOcrStatus);
      let found = 0;
      if (fields.litres !== null) {
        setLitres(String(fields.litres));
        found++;
      }
      if (fields.amount !== null) {
        setAmount(String(fields.amount));
        found++;
      }
      if (fields.pricePerL !== null && (fields.litres === null || fields.amount === null)) {
        setPrice(String(fields.pricePerL.toFixed(2)));
        setPriceAuto(false);
        found++;
      }
      if (fields.date !== null) {
        setAt(toInputValue(fields.date));
        found++;
      }
      setOcrStatus(
        found > 0
          ? `Read ${found} field${found === 1 ? '' : 's'} — check the values before saving.`
          : 'Could not read the bill. Enter the values manually.'
      );
    } catch (err) {
      setOcrStatus(err instanceof Error ? err.message : 'OCR failed.');
    } finally {
      setOcrBusy(false);
    }
  };

  const save = async () => {
    const parsedOdo = Number(odo);
    const parsedLitres = Number(litres);
    const parsedAmount = Number(amount);
    const parsedPrice = Number(price);
    const parsedAt = new Date(at).getTime();
    if (!isFinite(parsedOdo) || parsedOdo <= 0) return setError('Enter a valid odometer reading.');
    if (!isFinite(parsedLitres) || parsedLitres <= 0) return setError('Enter the litres filled.');
    if (!isFinite(parsedAmount) || parsedAmount <= 0) return setError('Enter the amount paid.');
    if (!isFinite(parsedAt)) return setError('Enter a valid date.');
    setError(null);
    setSaving(true);
    try {
      await db.fills.put({
        id: uid(),
        vehicleId: vehicle.id,
        at: parsedAt,
        odo: parsedOdo,
        litres: parsedLitres,
        amount: parsedAmount,
        pricePerL: isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : parsedAmount / parsedLitres,
        station: station.trim(),
        isFull,
        odoPhoto,
        billPhoto,
        createdAt: Date.now()
      });
      nav({ name: 'fuel' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this fill-up.');
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <PageHead
        eyebrow="Fuel log"
        title="Add fill-up"
        sub="Photograph the odometer and the bill, confirm the numbers, save."
        action={
          <button type="button" className="btn ghost sm" onClick={() => nav({ name: 'fuel' })}>
            <Icon name="back" size={16} />
            Back
          </button>
        }
      />

      <div className="two-col form-layout">
        <div className="stack">
          <Card title="Fuel station">
            <div className="form-grid">
              <Field label="Date & time">
                <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
              </Field>
              <Field label="Station (optional)">
                <input
                  className="input"
                  type="text"
                  placeholder="HP, Indian Oil, Shell…"
                  value={station}
                  onChange={(e) => setStation(e.target.value)}
                />
              </Field>
            </div>

            <div className="form-grid">
              <Field label="Odometer (km)">
                <input
                  className="input num"
                  type="number"
                  inputMode="numeric"
                  placeholder="e.g. 24530"
                  value={odo}
                  onChange={(e) => setOdo(e.target.value)}
                />
              </Field>
              <Field label="Litres">
                <input
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  placeholder="e.g. 12.45"
                  value={litres}
                  onChange={(e) => setLitres(e.target.value)}
                />
              </Field>
              <Field label="Amount (₹)">
                <input
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  placeholder="e.g. 1300"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </Field>
              <Field label="Price per litre" hint={priceAuto ? 'Auto-calculated from amount ÷ litres' : undefined}>
                <input
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  placeholder="Auto"
                  value={price}
                  onChange={(e) => {
                    setPrice(e.target.value);
                    setPriceAuto(false);
                  }}
                />
              </Field>
            </div>

            <label className="toggle">
              <input type="checkbox" checked={isFull} onChange={(e) => setIsFull(e.target.checked)} />
              <span>
                <strong>Full tank</strong>
                <small>Required for real mileage — untick for partial fills.</small>
              </span>
            </label>

            {lowerThanLast && (
              <div className="alert warn">This odometer is lower than your last fill ({maxOdo.toLocaleString('en-IN')} km). Double-check it.</div>
            )}
            {error && <div className="alert error">{error}</div>}

            <button type="button" className="btn primary block lg" onClick={() => void save()} disabled={saving}>
              <Icon name="check" size={18} />
              {saving ? 'Saving…' : 'Save fill-up'}
            </button>
          </Card>
        </div>

        <div className="stack">
          <Card title="Odometer photo">
            <PhotoField label="Odometer" blob={odoPhoto} onChange={setOdoPhoto} disabled={ocrBusy} />
            <button type="button" className="btn ghost sm" onClick={() => void scanOdometer()} disabled={!odoPhoto || ocrBusy}>
              <Icon name="camera" size={16} />
              Read odometer
            </button>
            <p className="muted small">Close-up, digits straight and well-lit works best. Always check the number.</p>
          </Card>

          <Card title="Fuel bill">
            <PhotoField label="Fuel bill" blob={billPhoto} onChange={setBillPhoto} disabled={ocrBusy} />
            <button type="button" className="btn ghost sm" onClick={() => void scanBill()} disabled={!billPhoto || ocrBusy}>
              <Icon name="camera" size={16} />
              Read bill
            </button>
            <p className="muted small">The full bill in frame. OCR fills litres, amount and rate when it can.</p>
          </Card>

          {ocrStatus && (
            <div className="ocr-status" role="status">
              {ocrBusy ? <Spinner label={ocrStatus} /> : <span>{ocrStatus}</span>}
            </div>
          )}

          {preview && (
            <Card title="Mileage preview" className="preview-card">
              <div className="preview-value num">
                {fmtMileage(preview.kmpl, units)}
                <span className="preview-note">since last full tank</span>
              </div>
              <p className="muted small">
                {preview.distance.toFixed(0)} km ÷ {preview.totalLitres.toFixed(2)} L (including partial fills)
              </p>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
