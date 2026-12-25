import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Video } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';
import { useJob } from '../../hooks/useJob';
import { fetchCountryCells, CountryCells, hasGrid, meanOfCells } from '../../services/connectors/powerCountry';
import { Country, loadCountries } from '../../services/countries';
import { RankedArea, rankAreas, TrendMap, trendMap, yearFrames, YearFrames, yearlyMeans } from '../../services/climate/maps';
import { formatP } from '../../services/climate/trend';
import { EARTH_VARIABLES } from '../../services/nasaData';
import { banglaMap, banglaRanking } from '../../services/bangla';
import { AnalysisRecord, fileName, saveFile } from '../../services/results';
import type { EarthVariable } from '../../types/earthScience';
import { SERIES } from '../../theme/chart';
import { AreaSelector } from '../AreaSelector';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { Tabs } from '../ui/Tabs';
import { signed, TREND_REFERENCE } from '../ClimateLab/shared';
import { AirPanel } from './AirPanel';
import { BatchPanel } from './BatchPanel';
import { FloodPanel } from './FloodPanel';
import { GridMap } from './GridMap';

const VARIABLES = EARTH_VARIABLES.filter((v) => hasGrid(v.id));
const MORE_IS_BLUE = /^(precip|soil_moist|ndvi|humidity|evap|snow)/;
const START_YEARS = [1981, 1991, 2001].map((y) => ({ value: y, label: `Since ${y}` }));
const percent = (v: number) => `${Math.round(100 * v)}%`;

const VariableChoice: React.FC<{ value: EarthVariable; onChange: (v: EarthVariable) => void }> = ({ value, onChange }) => (
  <Choice label="Variable" value={value.id} onChange={(id) => onChange(VARIABLES.find((v) => v.id === id)!)} options={VARIABLES.map((v) => ({ value: v.id, label: `${v.name} (${v.unit})` }))} />
);

function useVariable(explorer: Explorer) {
  return useState<EarthVariable>(() => VARIABLES.find((v) => v.id === explorer.variable.id) ?? VARIABLES[0]);
}

const NeedArea: React.FC = () => (
  <p className="rounded-2xl border border-ink-700 bg-ink-900 p-5 text-sm text-silver-300">Choose “Whole area” above, then a country, state, basin or your own shapefile.</p>
);

function mapRecord(m: TrendMap, grid: CountryCells, area: Country, v: EarthVariable): AnalysisRecord {
  const tested = m.cells.filter((c) => c.trend);
  const total = tested.reduce((s, c) => s + c.weight, 0);
  const mean = tested.reduce((s, c) => s + c.weight * c.trend!.perDecade, 0) / total;
  return {
    kind: 'trend-map',
    title: `Trend map: ${v.name}`,
    place: area.name,
    warning: m.jumping > 0.1 ? `Caution: ${percent(m.jumping)} of the area has a sudden jump that a steady trend does not explain. That is often a change in the input data and not in the climate. Point at a cell to see the year.` : undefined,
    findings: [
      `${v.name} clearly rises in ${percent(m.rising)} of ${area.name}, clearly falls in ${percent(m.falling)}, and shows no clear trend in ${percent(m.unclear)} (${m.years[0]}-${m.years[1]}).`,
      `Average over the area: ${signed(mean)} ${v.unit} per decade; single cells go from ${signed(Math.min(...tested.map((c) => c.trend!.perDecade)))} to ${signed(Math.max(...tested.map((c) => c.trend!.perDecade)))}.`,
    ],
    bangla: banglaMap(m, v.name, area.name),
    method: `Theil-Sen slope of the yearly means of each ${grid.gridLabel} cell, with a persistence-corrected Mann-Kendall test. A dot marks a cell that stays clear at a false discovery rate of 5% over all ${tested.length} cells.`,
    limits: ['Neighbouring cells are related, so a patch of dots is one piece of evidence and not many.', grid.about.limit],
    references: ['Wilks (2016), Bull. Amer. Meteor. Soc. 97, 2263-2273 (field significance).', TREND_REFERENCE, grid.about.reference],
    table: {
      columns: ['Latitude', 'Longitude', 'Area_km2', `Trend_${v.unit}_per_decade`, 'Low_95', 'High_95', 'p', 'p_corrected', 'Sudden_jump_year'],
      rows: m.cells.map((c) => [c.lat, c.lon, Math.round(c.weight), ...(c.trend ? [+c.trend.perDecade.toPrecision(4), +c.trend.range[0].toPrecision(4), +c.trend.range[1].toPrecision(4), +c.trend.p.toPrecision(3), +c.trend.pAdjusted.toPrecision(3)] : [null, null, null, null, null]), c.jump]),
    },
    source: grid.about.source, dataVersion: grid.dataVersion, downloadedAt: grid.downloadedAt,
  };
}

const TrendMapPanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const area = explorer.region.country;
  const [variable, setVariable] = useVariable(explorer);
  const [start, setStart] = useState(1991);
  const job = useJob<{ map: TrendMap; grid: CountryCells; area: Country; variable: EarthVariable }>();
  const r = job.result;
  const record = useMemo(() => r && mapRecord(r.map, r.grid, r.area, r.variable), [r]);
  const cells = useMemo(
    () => r?.map.cells.map((c) => ({
      lat: c.lat, lon: c.lon, value: c.trend?.perDecade ?? NaN, marked: Boolean(c.trend && c.trend.pAdjusted < 0.05),
      note: c.trend ? `95% range ${signed(c.trend.range[0])} to ${signed(c.trend.range[1])}, p ${formatP(c.trend.pAdjusted)}${c.jump ? `. Jump around ${c.jump}` : ''}` : undefined,
    })) ?? [],
    [r]
  );
  const sizes = cells.map((c) => Math.abs(c.value)).filter(isFinite).sort((a, b) => a - b);
  const limit = sizes[Math.floor(0.98 * (sizes.length - 1))] || 1;
  if (!area) return <NeedArea />;
  const run = () => job.run('Downloading every grid cell...', async ({ signal, progress }) => {
    const grid = await fetchCountryCells(area, variable.id, { startYear: start, signal, onProgress: (d, t) => void progress(d, t, 'Downloading every grid cell...').catch(() => {}) });
    return { map: await trendMap(grid, (d, t) => progress(d, t, 'Testing every cell...')), grid, area, variable };
  });
  return (
    <div className="space-y-4">
      <Controls>
        <VariableChoice value={variable} onChange={setVariable} />
        <Choice label="Years" value={start} onChange={setStart} options={START_YEARS} />
        <RunButton disabled={job.running} onClick={() => void run()}>Map the trend</RunButton>
      </Controls>
      <JobStatus job={job} />
      {r && record && (
        <ResultCard record={record}>
          <GridMap area={r.area} cells={cells} latStep={r.grid.latStep} lonStep={r.grid.lonStep} limit={limit} moreIsBlue={MORE_IS_BLUE.test(r.variable.id)} decimals={limit < 0.1 ? 3 : 2} unit={`${r.variable.unit} per decade`} title={`${r.variable.name}, ${r.area.name}, ${r.map.years.join('-')}`} caption={`Dots: clear trend at a 5% false discovery rate. ${r.grid.about.short}`} />
        </ResultCard>
      )}
    </div>
  );
};

const MAX_AREAS = 12;

function rankRecord(rows: RankedArea[], grids: CountryCells[], v: EarthVariable): AnalysisRecord {
  const jumps = rows.filter((r) => r.jump !== null);
  const [first] = rows;
  const last = rows[rows.length - 1];
  const describe = (r: RankedArea) => (r.trend ? `${r.name} (${signed(r.trend.perDecade)} ${v.unit} per decade, 95% range ${signed(r.trend.range[0])} to ${signed(r.trend.range[1])})` : r.name);
  return {
    kind: 'comparison',
    title: `Comparison: ${v.name}`,
    place: rows.map((r) => r.name).join(', '),
    warning: jumps.length ? `Caution: the yearly values jump suddenly in ${jumps.map((r) => `${r.name} (around ${r.jump})`).join(', ')}. That is often a change in the input data and not in the climate, and it can decide the ranking.` : undefined,
    findings: [
      `Fastest rise: ${describe(first)}. Fastest fall or slowest rise: ${describe(last)}.`,
      first.rankRange[1] === 1
        ? `${first.name} keeps the first place in at least 95% of simulations.`
        : `The first place is not certain: ${first.name} lands anywhere from ${first.rankRange[0]} to ${first.rankRange[1]} once the uncertainty of the trends is counted.`,
    ],
    bangla: banglaRanking(rows, v.name, v.unit),
    method: 'Area-weighted means over each whole area, Theil-Sen trends of yearly means, persistence-corrected tests, Benjamini-Hochberg correction over all areas. Rank ranges come from 2,000 draws of each trend from its own uncertainty.',
    limits: ['Rank ranges treat areas as independent. Neighbours share weather, so their real ranks are a little more certain than shown.', grids[0].about.limit],
    references: [TREND_REFERENCE, 'Goldstein & Spiegelhalter (1996), J. R. Stat. Soc. A 159, 385-443 (uncertainty of rankings).', grids[0].about.reference],
    table: {
      columns: ['Area', 'Rank', 'Rank_low', 'Rank_high', `Mean_${v.unit}`, 'Trend_per_decade', 'Low_95', 'High_95', 'p_corrected'],
      rows: rows.map((r) => [r.name, r.rank, ...r.rankRange, +r.mean.toFixed(3), ...(r.trend ? [+r.trend.perDecade.toPrecision(4), +r.trend.range[0].toPrecision(4), +r.trend.range[1].toPrecision(4), +r.trend.pAdjusted.toPrecision(3)] : [null, null, null, null])]),
    },
    source: grids[0].about.source, dataVersion: grids[0].dataVersion, downloadedAt: grids.map((g) => g.downloadedAt).sort()[0],
  };
}

const ComparePanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const [variable, setVariable] = useVariable(explorer);
  const [start, setStart] = useState(1991);
  const [countries, setCountries] = useState<Country[]>([]);
  const [chosen, setChosen] = useState<Country[]>(() => (explorer.region.country ? [explorer.region.country] : []));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { loadCountries().then(setCountries, (e) => setError(String(e.message ?? e))); }, []);
  // The areas of the map (states, basins, an uploaded file) can be compared as well as countries.
  const offered = explorer.areaSet && explorer.areaMode === 'country' ? explorer.areaSet.areas : countries;
  const job = useJob<{ rows: RankedArea[]; grids: CountryCells[]; variable: EarthVariable }>();
  const r = job.result;
  const record = useMemo(() => r && rankRecord(r.rows, r.grids, r.variable), [r]);
  const add = (id: string) => {
    const next = offered.find((c) => c.id === id);
    if (next && !chosen.some((c) => c.id === id) && chosen.length < MAX_AREAS) setChosen([...chosen, next]);
  };
  const run = () => job.run('Downloading...', async ({ signal, progress }) => {
    const grids: CountryCells[] = [];
    for (const [i, area] of chosen.entries()) {
      const text = `Downloading ${area.name} (${i + 1} of ${chosen.length})...`;
      grids.push(await fetchCountryCells(area, variable.id, { startYear: start, signal, onProgress: (d, t) => void progress(i + d / t, chosen.length, text).catch(() => {}) }));
    }
    const rows = chosen.map((area, i) => {
      const months = meanOfCells(grids[i]);
      return { name: area.name, ...yearlyMeans(months.map((m) => m.date), months.map((m) => m.value)) };
    });
    return { rows: rankAreas(rows), grids, variable };
  });
  const trends = r?.rows.flatMap((x) => (x.trend ? x.trend.range : [])) ?? [];
  const [low, high] = [Math.min(0, ...trends), Math.max(0, ...trends)];
  const at = (v: number) => `${(100 * (v - low)) / (high - low || 1)}%`;
  return (
    <div className="space-y-4">
      <Controls>
        <label className="block min-w-0 space-y-1 text-xs font-medium text-silver-300">
          <span>Add an area ({chosen.length} of {MAX_AREAS})</span>
          <select className="w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-silver-100" value="" disabled={chosen.length >= MAX_AREAS} onChange={(e) => add(e.target.value)}>
            <option value="">Choose…</option>
            {offered.filter((c) => !chosen.some((x) => x.id === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <VariableChoice value={variable} onChange={setVariable} />
        <Choice label="Years" value={start} onChange={setStart} options={START_YEARS} />
        <RunButton disabled={job.running || chosen.length < 2} onClick={() => void run()}>Compare</RunButton>
      </Controls>
      {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
      <ul className="flex flex-wrap gap-2" aria-label="Areas to compare">
        {chosen.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => setChosen(chosen.filter((x) => x.id !== c.id))} className="rounded-full border border-ink-700 bg-ink-900 px-3 py-1 text-xs text-silver-100 hover:bg-ink-800" aria-label={`Remove ${c.name}`}>{c.name} ✕</button>
          </li>
        ))}
        {chosen.length < 2 && <li className="text-xs text-silver-500">Add at least two areas. Large countries take longer to download.</li>}
      </ul>
      <JobStatus job={job} />
      {r && record && (
        <ResultCard record={record}>
          <div className="overflow-x-auto rounded-xl border border-ink-700">
            <table className="w-full min-w-[40rem] text-left text-xs tabular-nums text-silver-100">
              <thead className="bg-ink-800 text-silver-300"><tr>{['Rank (95% range)', 'Area', 'Average', `Change per decade, ${r.variable.unit}`, '95% range', 'p, corrected'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={x.name} className="border-t border-ink-700">
                    <td className="px-3 py-1.5">{x.rank} ({x.rankRange[0]} to {x.rankRange[1]})</td>
                    <td className="px-3 py-1.5 font-semibold">{x.name}</td>
                    <td className="px-3 py-1.5">{x.mean.toFixed(2)}</td>
                    <td className="px-3 py-1.5">{x.trend ? signed(x.trend.perDecade) : 'no data'}</td>
                    <td className="w-52 px-3 py-1.5">
                      {x.trend && (
                        <div className="relative h-4" title={`${signed(x.trend.range[0])} to ${signed(x.trend.range[1])}`}>
                          <span className="absolute inset-y-0 w-px bg-silver-600" style={{ left: at(0) }} />
                          <span className="absolute top-1.5 h-1 rounded-full" style={{ left: at(x.trend.range[0]), right: `calc(100% - ${at(x.trend.range[1])})`, background: SERIES[1] }} />
                          <span className="absolute top-1 h-2 w-2 -translate-x-1 rounded-full bg-silver-100" style={{ left: at(x.trend.perDecade) }} />
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-1.5">{x.trend ? formatP(x.trend.pAdjusted) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {r.rows.map((x) => (
              <div key={x.name} className="rounded-xl border border-ink-700 p-2">
                <p className="px-1 text-xs font-semibold text-silver-100">{x.name}</p>
                <SeriesChart title={`${r.variable.name} in ${x.name}`} labels={x.years} yLabel={r.variable.unit} height={150} series={[{ label: x.name, color: SERIES[1], data: x.values }]} />
              </div>
            ))}
          </div>
        </ResultCard>
      )}
    </div>
  );
};

function framesRecord(f: YearFrames, grid: CountryCells, area: Country, v: EarthVariable): AnalysisRecord {
  const total = grid.cells.reduce((s, c) => s + c.weight, 0);
  const means = f.frames.map((frame) => frame.reduce((s, x, i) => (isFinite(x) ? s + x * grid.cells[i].weight : s), 0) / total);
  const [hi, lo] = [means.indexOf(Math.max(...means)), means.indexOf(Math.min(...means))];
  return {
    kind: 'animation',
    title: `Year by year: ${v.name}`,
    place: area.name,
    findings: [`Highest year: ${f.years[hi]} (${signed(means[hi])} ${v.unit} from normal). Lowest year: ${f.years[lo]} (${signed(means[lo])} ${v.unit}).`],
    method: `Yearly mean of each ${grid.gridLabel} cell minus its ${f.base[0]}-${f.base[1]} mean. The colour scale is the same in every year; the most extreme 2% of values share the end colours.`,
    limits: [grid.about.limit],
    references: [grid.about.reference],
    table: { columns: ['Year', `Difference_from_${f.base.join('-')}_${v.unit}`], rows: f.years.map((y, i) => [y, +means[i].toFixed(3)]) },
    source: grid.about.source, dataVersion: grid.dataVersion, downloadedAt: grid.downloadedAt,
  };
}

const AnimatePanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const area = explorer.region.country;
  const [variable, setVariable] = useVariable(explorer);
  const [start, setStart] = useState(1991);
  const [at, setAt] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const job = useJob<{ f: YearFrames; grid: CountryCells; area: Country; variable: EarthVariable }>();
  const r = job.result;
  const count = r?.f.years.length ?? 0;
  const record = useMemo(() => r && framesRecord(r.f, r.grid, r.area, r.variable), [r]);
  const cells = useMemo(() => r?.grid.cells.map((c, i) => ({ lat: c.lat, lon: c.lon, value: r.f.frames[Math.min(at, count - 1)][i] })) ?? [], [r, at]);

  useEffect(() => {
    if (!isPlaying || count === 0) return;
    const timer = setInterval(() => setAt((v) => (v + 1) % count), 500);
    return () => clearInterval(timer);
  }, [isPlaying, count]);

  const videoType = typeof MediaRecorder === 'undefined' ? undefined : ['video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
  const saveVideo = async () => {
    if (!canvas.current || !videoType || !r) return;
    setIsPlaying(false);
    setIsRecording(true);
    const recorder = new MediaRecorder(canvas.current.captureStream(30), { mimeType: videoType, videoBitsPerSecond: 6_000_000 });
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < count; i++) {
      setAt(i);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    recorder.stop();
    await stopped;
    setIsRecording(false);
    saveFile(`${fileName('animation', r.area.name, r.variable.id)}.${videoType.slice(6)}`, new Blob(parts, { type: videoType }), videoType);
  };
  if (!area) return <NeedArea />;
  const run = () => job.run('Downloading every grid cell...', async ({ signal, progress }) => {
    const grid = await fetchCountryCells(area, variable.id, { startYear: start, signal, onProgress: (d, t) => void progress(d, t, 'Downloading every grid cell...').catch(() => {}) });
    setAt(0);
    return { f: yearFrames(grid), grid, area, variable };
  });
  return (
    <div className="space-y-4">
      <Controls>
        <VariableChoice value={variable} onChange={setVariable} />
        <Choice label="Years" value={start} onChange={setStart} options={START_YEARS} />
        <RunButton disabled={job.running || isRecording} onClick={() => void run()}>Build the animation</RunButton>
      </Controls>
      <JobStatus job={job} />
      {r && record && (
        <ResultCard record={record}>
          <GridMap ref={canvas} area={r.area} cells={cells} latStep={r.grid.latStep} lonStep={r.grid.lonStep} limit={r.f.limit} moreIsBlue={MORE_IS_BLUE.test(r.variable.id)} unit={r.variable.unit} title={`${r.variable.name}, ${r.area.name}`} corner={String(r.f.years[Math.min(at, count - 1)])} caption={`Difference from the ${r.f.base.join('-')} mean. ${r.grid.about.short}`} />
          <div className="flex flex-wrap items-center gap-3">
            <RunButton disabled={isRecording} onClick={() => setIsPlaying((v) => !v)}>
              {isPlaying ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />} {isPlaying ? 'Pause' : 'Play'}
            </RunButton>
            <input type="range" aria-label="Year" min={0} max={count - 1} value={Math.min(at, count - 1)} disabled={isRecording} onChange={(e) => { setIsPlaying(false); setAt(Number(e.target.value)); }} className="min-w-40 flex-1 accent-gold-400" />
            {videoType && (
              <button type="button" disabled={isRecording} onClick={() => void saveVideo()} className="inline-flex items-center gap-1.5 rounded-xl border border-ink-700 px-3 py-2 text-xs font-semibold text-silver-100 hover:bg-ink-800 disabled:opacity-60">
                <Video className="h-4 w-4 text-gold-400" aria-hidden /> {isRecording ? `Recording ${at + 1} of ${count}...` : 'Save as video'}
              </button>
            )}
          </div>
        </ResultCard>
      )}
    </div>
  );
};

const TABS = [
  { id: 'trend-map', label: 'Trend in every pixel', Panel: TrendMapPanel, about: 'Maps the change of every grid cell inside an area, and marks the ones that are clear.' },
  { id: 'compare', label: 'Compare and rank', Panel: ComparePanel, about: 'Puts countries, states or basins side by side, and shows how certain their order is.' },
  { id: 'batch', label: 'Batch study', Panel: BatchPanel, about: 'Paste a list of places, choose several variables, and get every trend in one run, tested together.' },
  { id: 'animate', label: 'Animation', Panel: AnimatePanel, about: 'Plays the years one after another. You can save it as a video.' },
  { id: 'flood', label: 'Flood from radar', Panel: FloodPanel, about: 'Compares a radar image from before a flood with one during it. Radar sees through clouds and at night.' },
  { id: 'air', label: 'Air quality and health', Panel: AirPanel, about: 'Fine particles (PM2.5) in every place since 1998, how many people breathe them, and the risk to their health.' },
];

export const MapLab: React.FC<{ explorer: Explorer; tab?: string; onTab: (tab: string) => void }> = ({ explorer, tab, onTab }) => {
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];
  return (
    <div className="space-y-5">
      <Intro title={active.label}>{active.about}</Intro>
      {active.id !== 'flood' && active.id !== 'batch' && <div className="rounded-2xl border border-ink-700 bg-ink-900 p-4"><AreaSelector explorer={explorer} /></div>}
      <Tabs tabs={TABS} active={active.id} onChange={onTab} />
      <active.Panel key={active.id} explorer={explorer} />
    </div>
  );
};

export default MapLab;
