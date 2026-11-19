import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface MapPoint {
  lat: number;
  lng: number;
}

export interface MapStop extends MapPoint {
  label?: string;
  dwellS?: number;
}

export function MapView({
  points,
  stops = [],
  follow = false,
  height = 320,
  className = ''
}: {
  points: MapPoint[];
  stops?: MapStop[];
  follow?: boolean;
  height?: number;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const lineRef = useRef<L.Polyline | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const stopLayer = useRef<L.LayerGroup | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = container.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, { zoomControl: true, attributionControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    map.setView([20.5937, 78.9629], 4);
    lineRef.current = L.polyline([], { color: '#e10600', weight: 4, opacity: 0.9 }).addTo(map);
    markerRef.current = L.circleMarker([0, 0], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: '#e10600',
      fillOpacity: 1
    });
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
      markerRef.current = null;
      stopLayer.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const latlngs = points.map((p) => [p.lat, p.lng] as [number, number]);
    lineRef.current?.setLatLngs(latlngs);
    const marker = markerRef.current;
    if (marker) {
      if (latlngs.length) {
        marker.setLatLng(latlngs[latlngs.length - 1]);
        if (!map.hasLayer(marker)) marker.addTo(map);
      } else if (map.hasLayer(marker)) {
        map.removeLayer(marker);
      }
    }
    if (latlngs.length > 0) {
      map.invalidateSize();
      if (follow) {
        map.setView(latlngs[latlngs.length - 1], Math.max(map.getZoom(), 15), { animate: true });
      } else if (latlngs.length > 1) {
        map.fitBounds(L.latLngBounds(latlngs), { padding: [28, 28] });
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

  return (
    <div className={`map-wrap ${className}`} style={{ height }}>
      <div ref={container} className="map-canvas" />
      {points.length === 0 && <div className="map-empty">No route points yet</div>}
    </div>
  );
}
