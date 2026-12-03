import { useEffect, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface MapPoint {
  lat: number;
  lng: number;
  speed?: number;
  t?: number;
}

export interface MapStop extends MapPoint {
  label?: string;
  dwellS?: number;
}

const SPEED_BANDS = [
  { max: 20, color: '#3b82f6', label: '0–20' },
  { max: 40, color: '#22c55e', label: '20–40' },
  { max: 60, color: '#eab308', label: '40–60' },
  { max: 80, color: '#f97316', label: '60–80' },
  { max: Number.POSITIVE_INFINITY, color: '#e10600', label: '80+' }
];

function bandIndex(speed?: number): number {
  const value = Number.isFinite(speed) ? Math.max(0, speed as number) : 0;
  for (let i = 0; i < SPEED_BANDS.length; i++) {
    if (value < SPEED_BANDS[i].max) return i;
  }
  return SPEED_BANDS.length - 1;
}

function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.floor(i * step)]);
  out.push(items[items.length - 1]);
  return out;
}

export function MapView({
  points,
  stops = [],
  follow = false,
  height = 320,
  className = '',
  overlay
}: {
  points: MapPoint[];
  stops?: MapStop[];
  follow?: boolean;
  height?: number;
  className?: string;
  overlay?: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const lineRef = useRef<L.Polyline | null>(null);
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const startRef = useRef<L.Marker | null>(null);
  const endRef = useRef<L.Marker | null>(null);
  const stopLayer = useRef<L.LayerGroup | null>(null);
  const fitKey = useRef('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = container.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true
    });
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    map.setView([20.5937, 78.9629], 4);
    lineRef.current = L.polyline([], { color: '#e10600', weight: 4, opacity: 0.9 }).addTo(map);
    routeLayer.current = L.layerGroup().addTo(map);
    markerRef.current = L.circleMarker([0, 0], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: '#e10600',
      fillOpacity: 1
    });
    startRef.current = L.marker([0, 0], {
      icon: L.divIcon({
        className: 'map-flag-icon',
        html: '<span class="map-flag start">S</span>',
        iconSize: [26, 26],
        iconAnchor: [13, 26]
      })
    }).bindTooltip('Start');
    endRef.current = L.marker([0, 0], {
      icon: L.divIcon({
        className: 'map-flag-icon',
        html: '<span class="map-flag end">E</span>',
        iconSize: [26, 26],
        iconAnchor: [13, 26]
      })
    }).bindTooltip('Finish');
    stopLayer.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(el);
    const timer = setTimeout(() => map.invalidateSize(), 50);
    setReady(true);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      lineRef.current = null;
      routeLayer.current = null;
      markerRef.current = null;
      startRef.current = null;
      endRef.current = null;
      stopLayer.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const latlngs = points.map((p) => [p.lat, p.lng] as [number, number]);
    const hasSpeed = points.some((p) => Number.isFinite(p.speed));
    const layer = routeLayer.current;
    layer?.clearLayers();

    if (hasSpeed && latlngs.length > 1) {
      lineRef.current?.setLatLngs([]);
      const sampled = thin(points, 700).map((p) => ({
        latlng: [p.lat, p.lng] as [number, number],
        band: bandIndex(p.speed)
      }));
      const runs: { band: number; pts: [number, number][] }[] = [];
      let band = sampled[0].band;
      let run: [number, number][] = [sampled[0].latlng];
      for (let i = 1; i < sampled.length; i++) {
        const point = sampled[i];
        if (point.band !== band) {
          run.push(point.latlng);
          runs.push({ band, pts: run });
          run = [sampled[i - 1].latlng, point.latlng];
          band = point.band;
        } else {
          run.push(point.latlng);
        }
      }
      runs.push({ band, pts: run });

      // Too many colour switches would create hundreds of layers. Fall back to
      // the single-colour route rather than slowing the map down.
      if (runs.length <= 320 && layer) {
        for (const part of runs) {
          if (part.pts.length < 2) continue;
          const color = SPEED_BANDS[part.band].color;
          L.polyline(part.pts, {
            color: '#05070a',
            weight: 8,
            opacity: 0.45,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(layer);
          L.polyline(part.pts, {
            color,
            weight: 4.5,
            opacity: 0.98,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(layer);
        }
      } else {
        lineRef.current?.setLatLngs(latlngs);
      }
    } else {
      lineRef.current?.setLatLngs(latlngs);
    }

    const marker = markerRef.current;
    const start = startRef.current;
    const end = endRef.current;
    if (marker) {
      if (follow && latlngs.length) {
        marker.setLatLng(latlngs[latlngs.length - 1]);
        if (!map.hasLayer(marker)) marker.addTo(map);
        if (start && map.hasLayer(start)) map.removeLayer(start);
        if (end && map.hasLayer(end)) map.removeLayer(end);
      } else if (map.hasLayer(marker)) {
        map.removeLayer(marker);
      }
    }

    if (start && end) {
      if (!follow && latlngs.length > 0) {
        start.setLatLng(latlngs[0]);
        end.setLatLng(latlngs[latlngs.length - 1]);
        if (!map.hasLayer(start)) start.addTo(map);
        if (!map.hasLayer(end)) end.addTo(map);
      } else {
        if (map.hasLayer(start)) map.removeLayer(start);
        if (map.hasLayer(end)) map.removeLayer(end);
      }
    }

    if (latlngs.length > 0) {
      map.invalidateSize();
      if (follow) {
        map.setView(latlngs[latlngs.length - 1], Math.max(map.getZoom(), 15), { animate: true });
      } else if (latlngs.length > 1) {
        const key = `${latlngs.length}:${latlngs[0][0]},${latlngs[0][1]}:${latlngs[latlngs.length - 1][0]},${latlngs[latlngs.length - 1][1]}`;
        if (fitKey.current !== key) {
          fitKey.current = key;
          map.fitBounds(L.latLngBounds(latlngs), { padding: [30, 30] });
        }
      } else {
        map.setView(latlngs[0], 16);
      }
    }
  }, [points, follow, ready]);

  useEffect(() => {
    const layer = stopLayer.current;
    if (!ready || !layer) return;
    layer.clearLayers();
    for (const stop of stops) {
      const marker = L.circleMarker([stop.lat, stop.lng], {
        radius: 6,
        color: '#0b0c0f',
        weight: 2,
        fillColor: '#f59e0b',
        fillOpacity: 1
      });
      const bits = [stop.label || 'Stop'];
      if (stop.dwellS) bits.push(`${Math.round(stop.dwellS / 60)} min`);
      marker.bindTooltip(bits.join(' · '));
      marker.addTo(layer);
    }
  }, [stops, ready]);

  const hasSpeed = points.some((p) => Number.isFinite(p.speed));

  return (
    <div className={`map-wrap ${className}`} style={{ height }}>
      <div ref={container} className="map-canvas" />
      {points.length === 0 && <div className="map-empty">No route points yet</div>}
      {overlay && <div className="map-overlay">{overlay}</div>}
      {hasSpeed && points.length > 1 && (
        <div className="map-legend" aria-label="Route speed colours">
          <span className="map-legend-title">Speed</span>
          {SPEED_BANDS.map((band) => (
            <span key={band.label} className="map-legend-item">
              <i style={{ background: band.color }} />
              {band.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
