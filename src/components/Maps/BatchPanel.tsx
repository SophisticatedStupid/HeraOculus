import React, { useMemo, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';
import { useJob } from '../../hooks/useJob';
import { Batch, BatchPlace, BatchRow, batchSource, MAX_PLACES, MAX_VARIABLES, parsePlaces, runBatch, yearlyTable } from '../../services/climate/batch';
import { formatP } from '../../services/climate/trend';
import { EARTH_VARIABLES } from '../../services/nasaData';
import { banglaBatch } from '../../services/bangla';
import { AnalysisRecord, csvCell, fileName, saveFile } from '../../services/results';
import type { EarthVariable, VariableId } from '../../types/earthScience';
import { DIVERGING, NEUTRAL } from '../../theme/chart';
import { POWER_REFERENCE, signed, TREND_REFERENCE } from '../ClimateLab/shared';
import { Choice, Controls, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';

// Leaflet needs a browser, and only this part needs Leaflet.
const PlaceMap = React.lazy(() => import('./PlaceMap'));

const VARIABLES = EARTH_VARIABLES.filter((v) => batchSource(v.id));
const variableOf = (id: VariableId) => VARIABLES.find((v) => v.id === id)!;
const MORE_IS_BLUE = /^(precip|soil_moist|humidity|specific_humidity|evap|snow)/;
const EXAMPLE = `name, latitude, longitude
Dhaka, 23.81, 90.41
Chattogram, 22.36, 91.78
Delhi, 28.61, 77.21
Karachi, 24.86, 67.01
Jakarta, -6.21, 106.85
Lagos, 6.52, 3.38
Cairo, 30.04, 31.24
Madrid, 40.42, -3.70
Phoenix, 33.45, -112.07
São Paulo, -23.55, -46.63`;
const START_YEARS = [1981, 1991, 2001].map((y) => ({ value: y, label: `Since ${y}` }));

const isClear = (r: BatchRow) => Boolean(r.trend && r.trend.pAdjusted < 0.05);
/** Rates of small quantities, such as aerosols, need more digits. */
const rate = (v: number) => signed(v, v !== 0 && Math.abs(v) < 0.01 ? 4 : undefined);
const colorOf = (r: BatchRow) => {
  if (!isClear(r) || r.trend!.perDecade === 0) return NEUTRAL;
  return DIVERGING[(r.trend!.perDecade > 0) === !MORE_IS_BLUE.test(r.variable) ? 2 : 0];
};
const GROUPS = [
  { label: 'Clear rise', has: (r: BatchRow) => isClear(r) && r.trend!.perDecade > 0 },
  { label: 'Clear fall', has: (r: BatchRow) => isClear(r) && r.trend!.perDecade < 0 },
  { label: 'Not clear', has: (r: BatchRow) => !isClear(r) || r.trend!.perDecade === 0 },
];
const describe = (r: BatchRow, unit: string) =>
  r.trend
    ? `${rate(r.trend.perDecade)} ${unit} per decade (${rate(r.trend.range[0])} to ${rate(r.trend.range[1])}), p ${formatP(r.trend.pAdjusted)}${r.jump ? `. Sudden jump around ${r.jump}` : ''}${r.sameAs ? `. Same grid cell as ${r.sameAs}` : ''}`
    : r.problem ?? 'No trend';

export function batchRecord(b: Batch, places: BatchPlace[]): AnalysisRecord {
  const jumps = b.rows.filter((r) => r.jump);
  const failed = b.rows.filter((r) => !r.trend);
  const shared = [...new Set(b.rows.filter((r) => r.sameAs).map((r) => `${r.place.name} (as ${r.sameAs})`))];
  const some = (items: string[]) => `${items.slice(0, 5).join('; ')}${items.length > 5 ? `; and ${items.length - 5} more` : ''}`;
  const warning = [
    ...(jumps.length ? [`Caution: ${jumps.length} of the ${b.rows.length} records jump suddenly: ${some(jumps.map((r) => `${r.place.name}, ${variableOf(r.variable).shortName}, around ${r.jump}`))}. That is often a change in the input data and not in the climate. The means of the places include these records.`] : []),
    ...(failed.length ? [`No trend for ${failed.length} of the ${b.rows.length} records: ${some(failed.map((r) => `${r.place.name}, ${variableOf(r.variable).shortName}: ${r.problem}`))}`] : []),
  ].join(' ');
  return {
    kind: 'batch',
    title: `Batch study: ${b.summaries.map((s) => variableOf(s.variable).shortName).join(', ')}`,
    place: places.length === 1 ? places[0].name : `${places.length} places: ${places.slice(0, 3).map((p) => p.name).join(', ')}${places.length > 3 ? '...' : ''}`,
    warning: warning || undefined,
    findings: [
      ...b.summaries.map((s) => {
        const v = variableOf(s.variable);
        if (s.tested === 0) return `${v.name}: no trend could be computed at any place.`;
        const t = s.together;
        return `${v.name}: clear rise at ${s.rising}, clear fall at ${s.falling}, nothing clear at ${s.tested - s.rising - s.falling} of ${s.tested} places.${
          t ? ` Mean of the places: ${rate(t.perDecade)} ${v.unit} per decade (95% range ${rate(t.range[0])} to ${rate(t.range[1])}, p ${formatP(t.pAdjusted)}, ${s.years!.join('-')}).` : ''}`;
      }),
      ...(shared.length ? [`Counted once, because the data are the same grid cell: ${some(shared)}.`] : []),
    ],
    bangla: banglaBatch(b, new Map(VARIABLES.map((v) => [v.id, v]))),
    method:
      `Yearly means of complete years since ${b.from}. Theil-Sen slope and Mann-Kendall test with AR(1) persistence for every place and variable. ` +
      '"Clear" means p < 0.05 after Benjamini-Hochberg correction over all trends of the study, so about 5% of the clear trends may be false. ' +
      'The mean of the places averages their differences from normal over the years that all of them have, which keeps the weather that they share; its tests are corrected over the variables.',
    limits: [
      'Places that are close to each other share their weather. Many clear trends in one region are not that many independent findings.',
      'The mean describes the places on this list and not a region or the world, because nobody drew them at random.',
      'Each value is the mean of a wide grid cell (about 55 km for reanalysis). Mountains, coasts and cities can differ from it.',
    ],
    references: [
      TREND_REFERENCE,
      'Many tests at related places: Wilks (2016), Bull. Amer. Meteor. Soc. 97, 2263-2273.',
      ...(b.summaries.some((s) => s.variable !== 'ozone') ? [POWER_REFERENCE] : []),
      ...(b.summaries.some((s) => s.variable === 'ozone') ? ['Tropospheric ozone: NASA Goddard OMI/MLS, doi:10.5281/zenodo.14872260.'] : []),
    ],
    table: {
      columns: ['Name', 'Latitude', 'Longitude', 'Variable', 'Unit', 'First year', 'Last year', 'Complete years', 'Change per decade', 'Low 95%', 'High 95%', 'p', 'p corrected', 'Sudden jump', 'Same cell as', 'Note'],
      rows: b.rows.map((r) => {
        const t = r.trend;
        const v = variableOf(r.variable);
        return [r.place.name, r.place.lat, r.place.lon, v.name, v.unit, r.years[0] ?? null, r.years[r.years.length - 1] ?? null, r.values.filter(Number.isFinite).length,
          ...(t ? [t.perDecade, ...t.range, t.p, t.pAdjusted].map((x) => +x.toPrecision(4)) : [null, null, null, null, null]), r.jump, r.sameAs, r.problem];
      }),
    },
    source: [...new Set(b.summaries.map((s) => s.source))].join('; '),
    dataVersion: [...new Set(b.summaries.flatMap((s) => (s.version ? [s.version] : [])))].join('; ') || undefined,
    downloadedAt: b.downloadedAt,
  };
}

const Overview: React.FC<{ batch: Batch; places: BatchPlace[]; selected: VariableId; onSelect: (id: VariableId) => void }> = ({ batch, places, selected, onSelect }) => {
  const at = new Map(batch.rows.map((r) => [`${r.variable}_${r.place.name}`, r]));
  return (
    <div className="max-h-[32rem] overflow-auto rounded-xl border border-ink-700">
      <table className="w-full text-left text-xs tabular-nums">
        <thead className="sticky top-0 z-10 bg-ink-800 text-silver-300">
          <tr>
            <th className="px-3 py-2">Change per decade</th>
            {batch.summaries.map(({ variable }) => (
              <th key={variable} className="px-3 py-2">
                <button type="button" aria-pressed={selected === variable} onClick={() => onSelect(variable)} className={`text-left underline underline-offset-2 ${selected === variable ? 'text-gold-400' : 'decoration-ink-700 hover:decoration-gold-400'}`}>
                  {variableOf(variable).shortName}
                </button>
                <span className="block font-normal text-silver-500">{variableOf(variable).unit}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {places.map((p) => (
            <tr key={p.name} className="border-t border-ink-700">
              <th scope="row" className="px-3 py-1.5 font-medium text-silver-100">{p.name}</th>
              {batch.summaries.map(({ variable }) => {
                const r = at.get(`${variable}_${p.name}`)!;
                const clear = isClear(r);
                return (
                  <td key={variable} title={describe(r, variableOf(variable).unit)} className={`whitespace-nowrap px-3 py-1.5 ${clear ? 'font-semibold text-silver-100' : 'text-silver-500'}`}>
                    {clear && <span style={{ color: colorOf(r) }} aria-label={r.trend!.perDecade > 0 ? 'clear rise' : 'clear fall'}>{r.trend!.perDecade > 0 ? '▲ ' : '▼ '}</span>}
                    {r.trend ? rate(r.trend.perDecade) : 'no trend'}{r.jump ? ' ⚠' : ''}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const Detail: React.FC<{ batch: Batch; variable: EarthVariable }> = ({ batch, variable }) => {
  const rows = useMemo(() => batch.rows.filter((r) => r.variable === variable.id && r.trend).sort((a, b) => b.trend!.perDecade - a.trend!.perDecade), [batch, variable]);
  const marks = useMemo(
    () => batch.rows.filter((r) => r.variable === variable.id).map((r) => ({ ...r.place, color: colorOf(r), filled: isClear(r), note: describe(r, variable.unit) })),
    [batch, variable]
  );
  if (rows.length === 0) return null;
  const biggest = Math.max(...rows.map((r) => Math.abs(r.trend!.perDecade)));
  return (
    <div className="space-y-4">
      <h4 className="text-sm font-semibold text-silver-100">{variable.name} at every place</h4>
      <p className="text-xs text-silver-500">Coloured and filled: clear trend. Grey: nothing clear. Point at a place for its numbers.</p>
      <React.Suspense fallback={<div className="h-80" />}><PlaceMap marks={marks} title={`Map of the trend in ${variable.name}`} /></React.Suspense>
      <SeriesChart
        title={`Trend in ${variable.name} at every place`}
        labels={rows.map((r) => r.place.name)}
        yLabel={`Change per decade, ${variable.unit}, with 95% range`}
        height={Math.max(200, rows.length * 22 + 70)}
        decimals={biggest < 0.1 ? 4 : 2}
        horizontal
        series={GROUPS.flatMap(({ label, has }) => {
          const only = (value: (r: BatchRow) => number) => rows.map((r) => (has(r) ? value(r) : null));
          const example = rows.find(has);
          return example ? [{ label, kind: 'points' as const, color: colorOf(example), data: only((r) => r.trend!.perDecade), ranges: { low: only((r) => r.trend!.range[0]), high: only((r) => r.trend!.range[1]) } }] : [];
        })}
      />
    </div>
  );
};

export const BatchPanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<VariableId[]>(['temp_air', 'precip']);
  const [from, setFrom] = useState(1981);
  const [selected, setSelected] = useState<VariableId>('temp_air');
  const [fileError, setFileError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const job = useJob<{ batch: Batch; places: BatchPlace[]; record: AnalysisRecord }>();
  const { places, problems } = useMemo(() => parsePlaces(text), [text]);
  const r = job.result;
  const run = () => job.run('Downloading...', async ({ signal, progress }) => {
    const batch = await runBatch(places, chosen, from, { signal, progress });
    if (batch.rows.every((x) => !x.trend)) throw new Error(`No trend could be computed. ${batch.rows[0].problem ?? ''}`);
    setSelected(chosen[0]);
    return { batch, places, record: batchRecord(batch, places) };
  });
  const read = async (f: File | undefined) => {
    if (!f) return;
    setFileError(null);
    if (f.size > 1_000_000) { setFileError('This file is too large for a list of places.'); return; }
    setText(await f.text());
  };
  const here = explorer.region;
  const saveYearly = () => {
    const t = yearlyTable(r!.batch);
    saveFile(`${fileName('batch_yearly_values')}.csv`, `${[t.columns, ...t.rows].map((row) => row.map(csvCell).join(',')).join('\n')}\n`, 'text/csv;charset=utf-8');
  };
  const small = 'inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800';
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-4">
        <label className="block space-y-1 text-xs font-medium text-silver-300">
          <span>Places, one on each line: name, latitude, longitude (up to {MAX_PLACES})</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} spellCheck={false} placeholder={'Dhaka, 23.81, 90.41\nDelhi, 28.61, 77.21'} className="w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-silver-100" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={small} onClick={() => file.current?.click()}><Upload className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Open a CSV file</button>
          <input ref={file} type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" className="hidden" aria-label="CSV file with places" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
          <button type="button" className={small} onClick={() => setText(EXAMPLE)}>Example: 10 cities</button>
          {here.hasCoordinates !== false && !here.country && (
            <button type="button" className={small} onClick={() => setText((t) => `${t.trimEnd()}${t.trim() ? '\n' : ''}${here.name.replaceAll(',', ' ')}, ${here.coordinates[0].toFixed(3)}, ${here.coordinates[1].toFixed(3)}`)}>Add the place from the explorer</button>
          )}
          <span className="text-xs text-silver-500">{places.length} {places.length === 1 ? 'place' : 'places'} read</span>
        </div>
        {(problems.length > 0 || fileError) && (
          <ul role="alert" className="space-y-0.5 text-xs text-gold-400">
            {[...(fileError ? [fileError] : []), ...problems.slice(0, 6)].map((p) => <li key={p}>{p}</li>)}
            {problems.length > 6 && <li>and {problems.length - 6} more</li>}
          </ul>
        )}
      </div>
      <Controls>
        <fieldset className="space-y-1 text-xs text-silver-300 sm:col-span-2 lg:col-span-4">
          <legend className="mb-1 font-medium">Variables (up to {MAX_VARIABLES})</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {VARIABLES.map((v) => (
              <label key={v.id} className="inline-flex items-center gap-2" title={v.name}>
                <input
                  type="checkbox" className="h-4 w-4 accent-gold-400" checked={chosen.includes(v.id)} disabled={!chosen.includes(v.id) && chosen.length >= MAX_VARIABLES}
                  onChange={(e) => setChosen(VARIABLES.map((x) => x.id).filter((id) => (id === v.id ? e.target.checked : chosen.includes(id))))}
                />
                {v.shortName}
              </label>
            ))}
          </div>
        </fieldset>
        <Choice label="Years" value={from} onChange={setFrom} options={START_YEARS} help="Satellite rain starts in 1998 and ozone in 2004." />
        <RunButton disabled={job.running || places.length === 0 || chosen.length === 0} onClick={() => void run()}>Run {places.length * chosen.length || ''} trends</RunButton>
      </Controls>
      <JobStatus job={job} />
      {r && (
        <ResultCard record={r.record}>
          <Overview batch={r.batch} places={r.places} selected={selected} onSelect={setSelected} />
          <p className="text-xs text-silver-500">▲ and ▼ mark clear trends. ⚠ marks a sudden jump in the data. Choose a variable at the top of the table to see its map and chart.</p>
          <Detail batch={r.batch} variable={variableOf(selected)} />
          <button type="button" className={small} onClick={saveYearly}><Download className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Yearly values of every place (CSV)</button>
        </ResultCard>
      )}
    </div>
  );
};
