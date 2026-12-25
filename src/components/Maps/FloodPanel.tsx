import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Copy, Download } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';
import { useJob } from '../../hooks/useJob';
import { banglaFlood } from '../../services/bangla';
import { mainBounds } from '../../services/countries';
import { generateFloodScript } from '../../services/gee/floodScript';
import { FloodResponse, phase2Api } from '../../services/phase2Api';
import { AnalysisRecord, fileName, saveFile } from '../../services/results';
import { tokens } from '../../theme/tokens';
import { Choice, Controls, NumberBox, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';

const FLOOD = '#3987e5';
const PERMANENT = '#9085e9';
const km2 = (v: number) => `${v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString('en')} km²`;
const INPUT = 'w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-silver-100';

export function floodRecord(r: FloodResponse, names: [string, string]): AnalysisRecord {
  return {
    kind: 'flood-map',
    title: 'Flood map from radar',
    place: r.bounds ? `${((r.bounds[0][0] + r.bounds[1][0]) / 2).toFixed(2)}° latitude, ${((r.bounds[0][1] + r.bounds[1][1]) / 2).toFixed(2)}° longitude` : names[1],
    warning: r.cautions.length ? r.cautions.join(' ') : undefined,
    findings: [
      `New flood: ${km2(r.flood_km2)}, ${r.flood_pct.toFixed(1)}% of the mapped ${km2(r.mapped_km2)}. With a water boundary 1 dB lower or higher it is ${km2(r.flood_range_km2[0])} to ${km2(r.flood_range_km2[1])}.`,
      `Water in both images (rivers, lakes): ${km2(r.permanent_km2)}.`,
      ...(r.no_data_pct >= 1 ? [`${r.no_data_pct.toFixed(0)}% of the image has no data in at least one date.`] : []),
    ],
    bangla: banglaFlood(r),
    method: `Speckle averaged over 5 x 5 pixels in power. New flood is darker than ${r.boundary_db} dB (${r.polarization.toUpperCase()}) in the flood image, brighter before, and at least ${r.min_drop_db} dB darker than before. Patches under 16 pixels are dropped. Areas come from the size of each pixel on the ground.`,
    limits: [
      'Radar misses water under trees and crops, between buildings, and water roughened by wind, so the real flood is usually larger. Smooth dry ground such as sand, tarmac or an airfield can look like water, and steep slopes throw shadows.',
      'Skill of the water step on 90 hand-drawn test scenes: with VH, 78% of the mapped water is real and 70% of the real water is found; with VV, 76% and 56%.',
      'The image shows one moment. The highest water may have come before or after it.',
    ],
    references: ['Bonafilia et al. (2020), Sen1Floods11, CVPR Workshops, 210-211 (choice of the boundary and test).', 'UN-SPIDER Recommended Practice: flood mapping with Sentinel-1.'],
    table: {
      columns: ['Class', 'Area_km2'],
      rows: [['New flood', +r.flood_km2.toFixed(4)], ['New flood, boundary 1 dB lower or higher: smallest', +r.flood_range_km2[0].toFixed(4)], ['New flood, boundary 1 dB lower or higher: largest', +r.flood_range_km2[1].toFixed(4)], ['Water in both images', +r.permanent_km2.toFixed(4)], ['Mapped area', +r.mapped_km2.toFixed(4)]],
    },
    source: `Radar images supplied by the user: ${names.join(' and ')}`,
  };
}

const Legend: React.FC = () => (
  <p className="flex flex-wrap gap-4 text-sm text-silver-300">
    {[['New flood', FLOOD], ['Water in both images', PERMANENT]].map(([label, colour]) => (
      <span key={label} className="inline-flex items-center gap-2"><span aria-hidden className="h-3 w-3 rounded-sm" style={{ background: colour }} /> {label}</span>
    ))}
  </p>
);

const FloodMap: React.FC<{ r: FloodResponse }> = ({ r }) => {
  const box = useRef<HTMLDivElement | null>(null);
  const picture = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    // The report needs a picture without tiles from other sites.
    const image = new Image();
    image.onload = () => {
      const node = picture.current;
      const g = node?.getContext('2d');
      if (!node || !g) return;
      node.width = image.width;
      node.height = image.height;
      g.fillStyle = tokens.ink800;
      g.fillRect(0, 0, node.width, node.height);
      g.drawImage(image, 0, 0);
    };
    image.src = r.picture;
    if (!box.current || !r.bounds) return;
    const map = L.map(box.current, { scrollWheelZoom: false }).fitBounds(r.bounds);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '&copy; OpenStreetMap contributors &copy; CARTO', maxZoom: 18 }).addTo(map);
    L.imageOverlay(r.picture, r.bounds, { opacity: 0.85 }).addTo(map);
    L.rectangle(r.bounds, { color: tokens.gold400, weight: 1, fill: false }).addTo(map);
    return () => void map.remove();
  }, [r]);
  return (
    <>
      <div ref={box} className={r.bounds ? 'relative z-0 h-[28rem] overflow-hidden rounded-xl border border-ink-700' : 'hidden'} />
      <canvas ref={picture} role="img" aria-label="Flood map" className={r.bounds ? 'hidden' : 'w-full rounded-xl border border-ink-700'} style={{ imageRendering: 'pixelated' }} />
    </>
  );
};

const ScriptMaker: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const { region } = explorer;
  const start = useMemo(() => {
    if (region.country) return mainBounds(region.country);
    const [lat, lon] = region.coordinates;
    const wide = 0.07 / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    return [[lat - 0.07, lon - wide], [lat + 0.07, lon + wide]] as [[number, number], [number, number]];
  }, [region]);
  const [dates, setDates] = useState({ before0: '2022-04-01', before1: '2022-05-10', during0: '2022-06-15', during1: '2022-06-30' });
  const [orbit, setOrbit] = useState<'ASCENDING' | 'DESCENDING'>('ASCENDING');
  const [polarization, setPolarization] = useState<'vh' | 'vv'>('vh');
  const [copied, setCopied] = useState(false);
  let script = '';
  let error = '';
  try {
    script = generateFloodScript({ south: start[0][0], west: start[0][1], north: start[1][0], east: start[1][1], before: [dates.before0, dates.before1], during: [dates.during0, dates.during1], orbit, polarization, name: region.name });
  } catch (e) {
    error = (e as Error).message;
  }
  useEffect(() => setCopied(false), [script]);
  return (
    <details className="rounded-2xl border border-ink-700 bg-ink-900 p-4">
      <summary className="cursor-pointer text-sm font-semibold text-silver-100">No radar images yet? Get them, or map a large area, with Google Earth Engine</summary>
      <div className="mt-4 space-y-4">
        <p className="text-sm leading-relaxed text-silver-300">This free script (you need a Google Earth Engine account) maps the flood around {region.name} with the same rule and also exports the two images for upload here. Pick a dry period and the days of the flood. Sentinel-1 passes every 6 to 12 days.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {([['before0', 'Dry period from'], ['before1', 'Dry period to'], ['during0', 'Flood from'], ['during1', 'Flood to']] as const).map(([key, label]) => (
            <label key={key} className="space-y-1 text-xs font-medium text-silver-300"><span>{label}</span><input type="date" className={INPUT} value={dates[key]} onChange={(e) => setDates({ ...dates, [key]: e.target.value })} /></label>
          ))}
          <Choice label="Orbit" value={orbit} onChange={setOrbit} options={[{ value: 'ASCENDING', label: 'Evening pass (ascending)' }, { value: 'DESCENDING', label: 'Morning pass (descending)' }]} />
          <Choice label="Polarization" value={polarization} onChange={setPolarization} options={[{ value: 'vh', label: 'VH (better in our test)' }, { value: 'vv', label: 'VV' }]} />
        </div>
        {error ? <p role="alert" className="text-sm text-silver-100">{error}</p> : (
          <>
            <div className="flex flex-wrap gap-3">
              <RunButton onClick={() => void navigator.clipboard.writeText(script).then(() => setCopied(true))}><Copy className="h-4 w-4" aria-hidden /> {copied ? 'Copied' : 'Copy script'}</RunButton>
              <a href="https://code.earthengine.google.com" target="_blank" rel="noreferrer" className="self-center text-sm text-gold-400 underline underline-offset-2">Open Earth Engine</a>
            </div>
            <pre className="max-h-64 overflow-auto rounded-xl border border-ink-700 bg-ink-950 p-3 text-xs text-silver-300">{script}</pre>
          </>
        )}
      </div>
    </details>
  );
};

export const FloodPanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const [before, setBefore] = useState<File | null>(null);
  const [during, setDuring] = useState<File | null>(null);
  const [polarization, setPolarization] = useState<'vh' | 'vv'>('vh');
  const [boundary, setBoundary] = useState('');
  const [units, setUnits] = useState<'auto' | 'db' | 'linear'>('auto');
  const job = useJob<{ r: FloodResponse; names: [string, string] }>();
  const result = job.result;
  const record = useMemo(() => result && floodRecord(result.r, result.names), [result]);
  const run = () =>
    before && during && job.run('Mapping the flood...', async ({ signal }) => {
      const r = await phase2Api.runFlood(before, during, { polarization, input_units: units, ...(boundary !== '' ? { boundary_db: Number(boundary) } : {}) });
      signal.throwIfAborted();
      return { r, names: [before.name, during.name] as [string, string] };
    });
  const file = (label: string, set: (f: File | null) => void) => (
    <label className="block min-w-0 space-y-1 text-xs font-medium text-silver-300">
      <span>{label}</span>
      <input type="file" accept=".tif,.tiff,image/tiff" className={INPUT} onChange={(e) => { set(e.target.files?.[0] ?? null); job.setResult(null); }} />
    </label>
  );
  return (
    <div className="space-y-4">
      <Controls>
        {file('Radar image before the flood (GeoTIFF)', setBefore)}
        {file('Radar image during the flood (GeoTIFF)', setDuring)}
        <Choice label="Polarization of the images" value={polarization} onChange={setPolarization} options={[{ value: 'vh', label: 'VH (better in our test)' }, { value: 'vv', label: 'VV' }]} />
        <Choice label="Units" value={units} onChange={setUnits} options={[{ value: 'auto', label: 'Find out by itself' }, { value: 'db', label: 'Decibels' }, { value: 'linear', label: 'Linear power' }]} />
        <NumberBox label="Water boundary in dB (optional)" value={boundary} onChange={setBoundary} help={`Empty: ${polarization === 'vh' ? -22 : -15} dB, tested on real floods`} />
        <RunButton disabled={!before || !during || job.running} onClick={run}>Map the flood</RunButton>
      </Controls>
      <JobStatus job={job} />
      {result && record && (
        <ResultCard record={record}>
          <FloodMap r={result.r} />
          <Legend />
          {result.r.geotiff && (
            <button type="button" onClick={() => saveFile(`${fileName('flood')}.tif`, Uint8Array.from(atob(result.r.geotiff!), (c) => c.charCodeAt(0)), 'image/tiff')} className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800">
              <Download className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Map for GIS (GeoTIFF)
            </button>
          )}
        </ResultCard>
      )}
      <ScriptMaker explorer={explorer} />
    </div>
  );
};
