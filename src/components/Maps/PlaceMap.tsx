import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { tokens } from '../../theme/tokens';

export interface PlaceMark { name: string; lat: number; lon: number; color: string; /** Filled when the trend is clear. */ filled: boolean; note: string }

/** Places as circles on a map. The same facts are in the table, for screen readers. */
export const PlaceMap: React.FC<{ marks: PlaceMark[]; title: string }> = ({ marks, title }) => {
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!box.current || marks.length === 0) return;
    const bounds = L.latLngBounds(marks.map((m) => [m.lat, m.lon] as [number, number]));
    const map = L.map(box.current, { scrollWheelZoom: false }).fitBounds(bounds.pad(0.15), { maxZoom: 8 });
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '&copy; OpenStreetMap contributors &copy; CARTO', maxZoom: 18 }).addTo(map);
    for (const m of marks) {
      const text = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = m.name;
      text.append(name, document.createElement('br'), m.note);
      L.circleMarker([m.lat, m.lon], { radius: 7, color: m.color, weight: 2, fillColor: m.filled ? m.color : tokens.ink950, fillOpacity: m.filled ? 0.9 : 0.6 }).bindTooltip(text).addTo(map);
    }
    return () => void map.remove();
  }, [marks]);
  return <div ref={box} role="group" aria-label={title} className="relative z-0 h-80 overflow-hidden rounded-xl border border-ink-700" />;
};

export default PlaceMap;
