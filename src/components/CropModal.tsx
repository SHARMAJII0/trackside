import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useObjectUrl } from '../lib/hooks';
import { cropPhoto, type CropArea } from '../lib/photo';
import { Modal } from './UI';

interface Point {
  x: number;
  y: number;
}

export function CropModal({
  open,
  blob,
  title,
  onClose,
  onApply
}: {
  open: boolean;
  blob?: Blob;
  title: string;
  onClose: () => void;
  onApply: (blob: Blob) => void;
}) {
  const url = useObjectUrl(blob);
  const stage = useRef<HTMLDivElement>(null);
  const dragStart = useRef<Point | null>(null);
  const [area, setArea] = useState<CropArea | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setArea(null);
      setBusy(false);
      setError(null);
      dragStart.current = null;
    }
  }, [open]);

  useEffect(() => {
    setArea(null);
    dragStart.current = null;
  }, [blob]);

  const pointFrom = (event: ReactPointerEvent<HTMLDivElement>): Point | null => {
    const rect = stage.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    };
  };

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (busy) return;
    const point = pointFrom(event);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = point;
    setArea({ x: point.x, y: point.y, w: 0, h: 0 });
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const startPoint = dragStart.current;
    if (!startPoint || busy) return;
    const point = pointFrom(event);
    if (!point) return;
    setArea({
      x: Math.min(startPoint.x, point.x),
      y: Math.min(startPoint.y, point.y),
      w: Math.abs(point.x - startPoint.x),
      h: Math.abs(point.y - startPoint.y)
    });
  };

  const end = () => {
    dragStart.current = null;
    setArea((current) => (current && current.w > 0.03 && current.h > 0.03 ? current : null));
  };

  const apply = async () => {
    if (!blob || !area) return;
    setBusy(true);
    setError(null);
    try {
      const cropped = await cropPhoto(blob, area);
      onApply(cropped);
      onClose();
    } catch {
      setError('Could not crop this photo. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(blob)}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => setArea(null)} disabled={!area || busy}>
            Reset
          </button>
          <button type="button" className="btn primary" onClick={() => void apply()} disabled={!area || busy}>
            {busy ? 'Cropping…' : 'Use crop'}
          </button>
        </>
      }
    >
      <p className="muted small crop-hint">Drag a box around only the numbers or the bill table. A tight, straight crop reads best.</p>
      <div
        ref={stage}
        className="crop-stage"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        {url && (
          <img
            className="crop-img"
            src={url}
            alt="Photo to crop"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
          />
        )}
        {area && area.w > 0.005 && area.h > 0.005 && (
          <div
            className="crop-selection"
            style={{
              left: `${area.x * 100}%`,
              top: `${area.y * 100}%`,
              width: `${area.w * 100}%`,
              height: `${area.h * 100}%`
            }}
          />
        )}
      </div>
      {error && <div className="alert error crop-error">{error}</div>}
    </Modal>
  );
}
