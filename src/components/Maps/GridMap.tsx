import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Country } from '../../services/countries';
import { mainBounds } from '../../services/countries';
import { tokens } from '../../theme/tokens';
import { diverging } from '../../theme/chart';

export interface MapCell {
  lat: number;
  lon: number;
  value: number;
  /** Draws a dot: the value is clear after correction for testing every cell. */
  marked?: boolean;
  /** Extra line in the tooltip. */
  note?: string;
}

interface GridMapProps {
  area: Country;
  cells: MapCell[];
  latStep: number;
  lonStep: number;
  /** The colour scale runs from -limit to +limit. */
  limit: number;
  unit: string;
  title: string;
  /** Large text in the corner, such as the year of an animation. */
  corner?: string;
  caption: string;
  decimals?: number;
  /** Blue for more instead of red: for water and plants, more is not a warning. */
  moreIsBlue?: boolean;
  /** Fixed classes from low to high instead of the scale around zero. */
  classes?: { upTo: number; label: string; color: string }[];
}

/** Draws grid cells inside the outline of an area, with its own legend, so an exported picture stands on its own. */
export const GridMap = forwardRef<HTMLCanvasElement, GridMapProps>(({ area, cells, latStep, lonStep, limit, unit, title, corner, caption, decimals = limit < 0.2 ? 3 : 2, moreIsBlue = false, classes }, ref) => {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number; cell: MapCell } | null>(null);
  useImperativeHandle(ref, () => canvas.current!, []);

  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const [[south, west], [north, east]] = mainBounds(area);
  const inBox = (c: { lat: number; lon: number }) => c.lat >= south - latStep && c.lat <= north + latStep && c.lon >= west - lonStep && c.lon <= east + lonStep;
  const squeeze = Math.max(0.15, Math.cos(((south + north) / 2) * (Math.PI / 180)));
  const [spanX, spanY] = [(east - west + 2 * lonStep) * squeeze, north - south + 2 * latStep];
  const legendRows = classes ? Math.ceil(classes.length / (width < 560 ? 1 : 3)) : 0;
  const [top, bottom, side] = [34, classes ? 30 + 18 * legendRows : 62, 12];
  const shade = (share: number) => diverging(moreIsBlue ? -share : share);
  const fill = (v: number) => (classes ? classes.find((c) => v <= c.upTo)!.color : shade(v / limit));
  const scale = Math.min((width - 2 * side) / spanX, 460 / spanY);
  const height = Math.max(180, Math.round(spanY * scale)) + top + bottom;
  const left = (width - spanX * scale) / 2;
  const x = (lon: number) => left + (lon - west + lonStep) * squeeze * scale;
  const y = (lat: number) => top + (north + latStep - lat) * scale;

  useEffect(() => {
    const node = canvas.current;
    const g = node?.getContext('2d');
    if (!node || !g || width === 0) return;
    const ratio = Math.max(2, window.devicePixelRatio || 1);
    node.width = width * ratio;
    node.height = height * ratio;
    g.scale(ratio, ratio);
    g.fillStyle = tokens.ink900;
    g.fillRect(0, 0, width, height);

    const outline = new Path2D();
    for (const polygon of area.polygons) {
      for (const ring of polygon) {
        ring.forEach(([lon, lat], i) => (i === 0 ? outline.moveTo(x(lon), y(lat)) : outline.lineTo(x(lon), y(lat))));
        outline.closePath();
      }
    }
    g.save();
    g.clip(outline, 'evenodd');
    g.fillStyle = tokens.ink800;
    g.fillRect(0, 0, width, height);
    for (const c of cells) {
      if (!isFinite(c.value) || !inBox(c)) continue;
      g.fillStyle = fill(c.value);
      // Half a pixel of overlap hides seams between neighbours.
      g.fillRect(x(c.lon - lonStep / 2) - 0.25, y(c.lat + latStep / 2) - 0.25, lonStep * squeeze * scale + 0.5, latStep * scale + 0.5);
    }
    g.restore();
    const dot = Math.max(1, Math.min(2.2, latStep * scale * 0.12));
    g.fillStyle = tokens.silver100;
    for (const c of cells) {
      if (!c.marked || !inBox(c)) continue;
      g.beginPath();
      g.arc(x(c.lon), y(c.lat), dot, 0, 2 * Math.PI);
      g.fill();
    }
    g.strokeStyle = tokens.silver300;
    g.lineWidth = 1;
    g.stroke(outline);

    g.fillStyle = tokens.silver100;
    g.font = '600 13px sans-serif';
    g.textBaseline = 'alphabetic';
    g.fillText(title, side, 20, width - 2 * side - (corner ? 70 : 0));
    if (corner) {
      g.font = '700 24px sans-serif';
      g.textAlign = 'right';
      g.fillText(corner, width - side, 26);
      g.textAlign = 'left';
    }
    const barWidth = Math.min(280, width - 2 * side - 140);
    const barTop = height - bottom + 14;
    if (classes) {
      const columns = Math.ceil(classes.length / legendRows);
      const each = (width - 2 * side) / columns;
      g.font = '12px sans-serif';
      classes.forEach((c, i) => {
        const [cx, cy] = [side + Math.floor(i / legendRows) * each, barTop + (i % legendRows) * 18];
        g.fillStyle = c.color;
        g.fillRect(cx, cy, 11, 11);
        g.fillStyle = tokens.silver300;
        g.fillText(c.label, cx + 17, cy + 10, each - 22);
      });
      g.fillStyle = tokens.silver500;
      g.font = '11px sans-serif';
      g.fillText(caption, side, height - 6, width - 2 * side);
      return;
    }
    for (let i = 0; i < barWidth; i++) {
      g.fillStyle = shade((2 * i) / (barWidth - 1) - 1);
      g.fillRect(side + i, barTop, 1.5, 9);
    }
    g.fillStyle = tokens.silver300;
    g.font = '12px sans-serif';
    g.fillText(`-${limit.toFixed(decimals)}`, side, barTop + 23);
    g.textAlign = 'center';
    g.fillText('0', side + barWidth / 2, barTop + 23);
    g.textAlign = 'right';
    g.fillText(`+${limit.toFixed(decimals)}`, side + barWidth, barTop + 23);
    g.textAlign = 'left';
    g.fillText(unit, side + barWidth + 10, barTop + 9, width - 2 * side - barWidth - 10);
    g.fillStyle = tokens.silver500;
    g.font = '11px sans-serif';
    g.fillText(caption, side, barTop + 40, width - 2 * side);
  }, [area, cells, width, height, limit, unit, title, corner, caption, moreIsBlue, classes]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const [px, py] = [e.clientX - r.left, e.clientY - r.top];
    const lon = (px - left) / (squeeze * scale) + west - lonStep;
    const lat = north + latStep - (py - top) / scale;
    const cell = cells.find((c) => isFinite(c.value) && Math.abs(c.lat - lat) <= latStep / 2 && Math.abs(c.lon - lon) <= lonStep / 2);
    setHover(cell ? { x: px, y: py, cell } : null);
  };
  return (
    <div ref={box} className="relative w-full">
      <canvas ref={canvas} role="img" aria-label={`${title}. ${caption}`} style={{ width: '100%', height }} className="rounded-xl" onPointerMove={point} onPointerLeave={() => setHover(null)} />
      {hover && (
        <div className="pointer-events-none absolute z-10 rounded-lg border border-ink-700 bg-ink-950 px-2.5 py-1.5 text-xs text-silver-100 shadow-lg" style={{ left: Math.min(hover.x + 12, Math.max(0, width - 190)), top: hover.y + 12 }}>
          <div className="font-semibold tabular-nums">{hover.cell.value > 0 && !classes ? '+' : ''}{hover.cell.value.toFixed(decimals)} {unit}</div>
          <div className="text-silver-500">{Math.abs(hover.cell.lat).toFixed(2)}°{hover.cell.lat >= 0 ? 'N' : 'S'}, {Math.abs(hover.cell.lon).toFixed(2)}°{hover.cell.lon >= 0 ? 'E' : 'W'}</div>
          {hover.cell.note && <div className="text-silver-300">{hover.cell.note}</div>}
        </div>
      )}
    </div>
  );
});
GridMap.displayName = 'GridMap';
