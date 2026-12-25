import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { useJob } from '../../hooks/useJob';
import { batchSource } from '../../services/climate/batch';
import { CausalLink, CausalResult, findLinks, normalScores, prepare } from '../../services/climate/causal';
import { CausalInput, CYCLE_NAMES, fromPlace, fromTable, usableColumns } from '../../services/climate/causalData';
import { CycleId, CYCLES, loadCycles } from '../../services/climate/cycles';
import { formatP } from '../../services/climate/trend';
import { ParsedTable, parseTable } from '../../services/csvTable';
import type { Network } from '../../services/figures/network';
import { EARTH_VARIABLES } from '../../services/nasaData';
import { banglaCausal } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import type { VariableId } from '../../types/earthScience';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { NetworkChart } from './NetworkChart';
import { cellName, PanelProps, POWER_REFERENCE, signed, useResetOnPlace, Working } from './shared';

const VARIABLES = EARTH_VARIABLES.filter((v) => batchSource(v.id));
const CYCLE_IDS = Object.keys(CYCLES) as CycleId[];
const MOST_SERIES = 8;
type Shape = 'ranks' | 'values';
interface Settings { maxLag: number; shape: Shape }
interface Value { input: CausalInput; result: CausalResult; settings: Settings }

const isClear = (l: CausalLink) => l.pAdjusted < 0.05;
const plural = (n: number, step: string) => `${n} ${step}${n === 1 ? '' : 's'}`;

/** Clear links that one pair test finds and the network explains by memory or by a shared driver. */
export const vanished = (r: CausalResult) => r.pairs.filter((p) => p.pAdjusted < 0.05 && !r.links.some((l) => l.from === p.from && l.to === p.to && l.lag > 0 && isClear(l)));

export function causalRecord({ input, result: r, settings }: Value, place: string, own: boolean): AnalysisRecord {
  const { step } = input;
  const clear = r.links.filter(isClear).sort((a, b) => a.p - b.p);
  const name = (i: number) => r.names[i];
  const sentence = (l: CausalLink) =>
    (l.lag
      ? `${name(l.from)} leads ${name(l.to)} by ${plural(l.lag, step)}: more ${name(l.from)}, ${l.strength > 0 ? 'more' : 'less'} ${name(l.to)}`
      : `${name(l.from)} and ${name(l.to)} move ${l.strength > 0 ? 'together' : 'in opposite directions'} in the same ${step}`) +
    ` (strength ${signed(l.strength)}, 95% range ${signed(l.range[0])} to ${signed(l.range[1])}${l.steady ? ', and clear in both halves of the record' : ''}).`;
  const lost = vanished(r);
  const memory = r.memory.map((m, i) => ({ m, i })).sort((a, b) => b.m - a.m)[0];
  return {
    kind: 'causal-links',
    title: `Cause and effect: ${r.names.join(', ')}`,
    place,
    warning: [
      ...(input.problems.length ? [`Left out: ${input.problems.join('; ')}`] : []),
      ...(r.twins.length ? [`Caution: ${r.twins.map(([a, b, c]) => `${name(a)} and ${name(b)} (${c.toFixed(2)})`).join('; ')} are nearly the same quantity. Links of both become unreliable; keep one of them.`] : []),
    ].join(' ') || undefined,
    findings: [
      clear.length
        ? `${clear.length} of ${r.links.length} possible links are clear once memory and the other ${r.names.length - 2 > 0 ? 'series are' : 'past is'} taken into account.`
        : `None of the ${r.links.length} possible links is clear. That can mean that there is no link, or that the record is too short to see it.`,
      ...clear.slice(0, 6).map(sentence),
      ...(clear.length > 6 ? [`The other ${clear.length - 6} clear links are in the table.`] : []),
      ...(lost.length ? [`Testing each pair alone would also have suggested: ${lost.map((p) => `${name(p.from)} leads ${name(p.to)}`).join('; ')}. The network does not confirm ${lost.length === 1 ? 'it' : 'them'}.`] : []),
      `Strongest memory: ${name(memory.i)} (${signed(memory.m)} from one ${step} to the next).`,
    ],
    bangla: banglaCausal(r, step),
    method:
      `PCMCI with partial correlation (Runge et al. 2019), for lags up to ${plural(settings.maxLag, step)}: first the past values that matter for each series are selected (alpha 0.2), then each link is tested given the selected past of both ends. ` +
      `${step === 'month' ? 'The mean and the usual swing of each calendar month and the straight-line trend were removed' : 'The straight-line trend was removed'} first${settings.shape === 'ranks' ? ', and values were replaced by the normal scores of their ranks, so that a few extremes do not decide' : ''}. ` +
      `Benjamini-Hochberg correction over all links. ${r.n} ${step}s have every series and its past. The comparison is a Granger F test of each pair alone. Links from a place to a climate cycle are not tested, because one place cannot drive an ocean.`,
    limits: [
      '"Leads" is a cause only if every common cause is among the chosen series. A missing one can create a link, so treat the arrows as hypotheses to test and not as proof.',
      `Links within the same ${step} have no direction: the data are too coarse to tell what came first.`,
      'Partial correlation sees links that go one way, up or down. It misses ones that turn round, and links that exist only in some seasons can look weak.',
      ...(own ? [] : ['Most variables come from one weather model steered by observations (MERRA-2). Some links show how that model works, above all between its own rain, soil and evaporation.']),
    ],
    references: [
      'PCMCI: Runge et al. (2019), Sci. Adv. 5, eaau4996, doi:10.1126/sciadv.aau4996.',
      'Granger test: Granger (1969), Econometrica 37, 424-438, doi:10.2307/1912791.',
      'Causal inference in Earth system sciences: Runge et al. (2019), Nat. Commun. 10, 2553, doi:10.1038/s41467-019-10105-3.',
      ...(own ? [] : [POWER_REFERENCE]),
    ],
    table: {
      columns: ['From', 'To', `Lag (${step}s)`, 'Strength', 'Low 95%', 'High 95%', 'p', 'p corrected', 'First half', 'Second half', 'Clear in both halves', 'Pair alone (Granger), p corrected'],
      rows: [...r.links].sort((a, b) => a.p - b.p).map((l) => [
        name(l.from), name(l.to), l.lag, ...[l.strength, ...l.range, l.p, l.pAdjusted, ...l.halves].map((v) => +v.toPrecision(3)), l.steady ? 'yes' : 'no',
        l.lag ? +r.pairs.find((p) => p.from === l.from && p.to === l.to)!.pAdjusted.toPrecision(3) : null,
      ]),
    },
    source: input.source, dataVersion: input.version, downloadedAt: input.downloadedAt,
  };
}

/** One arrow for each pair and direction; its label lists the lags. */
export function networkOf(r: CausalResult, series: { global?: boolean }[], step: string): Network {
  const groups = new Map<string, CausalLink[]>();
  for (const l of r.links.filter(isClear)) {
    const key = `${l.from}_${l.to}_${l.lag > 0}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return {
    nodes: r.names,
    note: `Number: ${step}s until the effect. 0, no arrow: same ${step}, direction unknown.`,
    links: [...groups.values()].map((g) => {
      const top = g.reduce((a, b) => (Math.abs(b.strength) > Math.abs(a.strength) ? b : a));
      const known = Boolean(series[top.from].global && !series[top.to].global);
      return { from: top.from, to: top.to, strength: top.strength, low: top.range[0], high: top.range[1], label: g.map((l) => l.lag).sort((a, b) => a - b).join(', '), arrow: top.lag > 0 || known, straight: top.lag === 0 };
    }),
  };
}

const LinkTable: React.FC<{ r: CausalResult; step: string }> = ({ r, step }) => {
  const clear = r.links.filter(isClear).sort((a, b) => a.p - b.p);
  if (clear.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-xl border border-ink-700">
      <table className="w-full min-w-[36rem] text-left text-xs tabular-nums">
        <thead className="bg-ink-800 text-silver-300">
          <tr>{['Clear link', `Lag, ${step}s`, 'Strength (95% range)', 'p, corrected', 'Both halves'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr>
        </thead>
        <tbody>
          {clear.map((l) => (
            <tr key={`${l.from}_${l.to}_${l.lag}`} className="border-t border-ink-700 text-silver-100">
              <td className="px-3 py-1.5">{r.names[l.from]} {l.lag ? '→' : '–'} {r.names[l.to]}</td>
              <td className="px-3 py-1.5">{l.lag || 'same'}</td>
              <td className="px-3 py-1.5">{signed(l.strength)} ({signed(l.range[0])} to {signed(l.range[1])})</td>
              <td className="px-3 py-1.5">{formatP(l.pAdjusted)}</td>
              <td className="px-3 py-1.5" title={`${signed(l.halves[0])} and ${signed(l.halves[1])}`}>{l.steady ? 'Clear in both' : Math.sign(l.halves[0]) === Math.sign(l.halves[1]) ? 'Same direction' : 'Changes direction'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const Checks: React.FC<{ legend: string; options: { id: string; label: string; title?: string }[]; chosen: string[]; full: boolean; onChange: (ids: string[]) => void }> = ({ legend, options, chosen, full, onChange }) => (
  <fieldset className="space-y-1 text-xs text-silver-300 sm:col-span-2 lg:col-span-4">
    <legend className="mb-1 font-medium">{legend}</legend>
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {options.map((o) => (
        <label key={o.id} className="inline-flex items-center gap-2" title={o.title}>
          <input type="checkbox" className="h-4 w-4 accent-gold-400" checked={chosen.includes(o.id)} disabled={full && !chosen.includes(o.id)} onChange={(e) => onChange(options.map((x) => x.id).filter((id) => (id === o.id ? e.target.checked : chosen.includes(id))))} />
          {o.label}
        </label>
      ))}
    </div>
  </fieldset>
);

export const CausalPanel: React.FC<PanelProps> = ({ place }) => {
  const [from, setFrom] = useState<'place' | 'table'>('place');
  const [variables, setVariables] = useState<string[]>(['temp_air', 'precip', 'soil_moist_top']);
  const [cycles, setCycles] = useState<string[]>(['nino34', 'dmi']);
  const [table, setTable] = useState<{ name: string; data: ParsedTable; names: string[] } | null>(null);
  const [columns, setColumns] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [maxLag, setMaxLag] = useState(3);
  const [shape, setShape] = useState<Shape>('ranks');
  const file = useRef<HTMLInputElement | null>(null);
  const job = useJob<Value & { record: AnalysisRecord }>();
  const clear = () => { job.cancel(); job.setResult(null); };
  useResetOnPlace(place, clear);
  useEffect(clear, [from]);
  const own = from === 'table';
  const yearly = own && table?.data.time?.step === 'year';
  const usedCycles = yearly ? [] : cycles;
  const count = (own ? columns.length : variables.length) + usedCycles.length;
  const read = async (f: File | undefined) => {
    if (!f) return;
    setFileError(null);
    setTable(null);
    clear();
    try {
      if (f.size > 10_000_000) throw new Error('This file is larger than 10 MB.');
      const data = parseTable(await f.text());
      const { names, problem } = usableColumns(data);
      if (problem) throw new Error(problem);
      setTable({ name: f.name, data, names });
      setColumns(names.slice(0, 5));
    } catch (e) {
      setFileError(e instanceof Error ? e.message : String(e));
    }
  };
  const run = () => job.run(own ? 'Reading the table...' : 'Downloading monthly data since 1981...', async ({ signal, progress }) => {
    const ids = usedCycles as CycleId[];
    const cycleData = ids.length ? await loadCycles() : null;
    const input = own
      ? fromTable(table!.data, columns, ids, cycleData, table!.name)
      : await fromPlace(place, (variables as VariableId[]).map((id) => VARIABLES.find((v) => v.id === id)!), ids, cycleData, signal);
    await progress(0, 0, 'Testing every link...');
    const period = input.step === 'month' ? 12 : 1;
    const ready = input.series.map((s) => { const v = prepare(s.values, period); return { ...s, values: shape === 'ranks' ? normalScores(v) : v }; });
    const value = { input, result: findLinks(ready, maxLag), settings: { maxLag, shape } };
    return { ...value, record: causalRecord(value, own ? table!.name : cellName(place), own) };
  });
  const r = job.result;
  const network = useMemo(() => r && networkOf(r.result, r.input.series, r.input.step), [r]);
  return (
    <div className="space-y-4">
      <Intro title="Cause and effect">Finds which variables lead others, and by how many months. It removes each one's own memory and shared drivers first, so that two things that merely follow El Niño do not look like cause and effect.</Intro>
      <Controls>
        <Choice label="Data" value={from} onChange={setFrom} options={[{ value: 'place', label: 'Monthly data of this place' }, { value: 'table', label: 'My own table (CSV)' }]} />
        <Choice label="Longest delay" value={maxLag} onChange={setMaxLag} options={[1, 2, 3, 4, 6].map((v) => ({ value: v, label: plural(v, yearly ? 'year' : 'month') }))} />
        <Choice label="Compare" value={shape} onChange={setShape} options={[{ value: 'ranks', label: 'Ranks (safe with extremes)' }, { value: 'values', label: 'The values themselves' }]} />
        {own && (
          <button type="button" onClick={() => file.current?.click()} className="inline-flex items-center justify-center gap-2 rounded-xl border border-ink-700 px-4 py-2 text-sm font-semibold text-silver-100 hover:bg-ink-800">
            <Upload className="h-4 w-4 text-gold-400" aria-hidden /> {table ? table.name : 'Open a CSV file'}
          </button>
        )}
        <input ref={file} type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" className="hidden" aria-label="Table with one row per month or year" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        {own
          ? table && <Checks legend="Columns" options={table.names.map((n) => ({ id: n, label: n }))} chosen={columns} full={count >= MOST_SERIES} onChange={setColumns} />
          : <Checks legend={`Variables here (up to ${MOST_SERIES} series in all)`} options={VARIABLES.map((v) => ({ id: v.id, label: v.shortName, title: v.name }))} chosen={variables} full={count >= MOST_SERIES} onChange={setVariables} />}
        {!yearly && <Checks legend="Climate cycles" options={CYCLE_IDS.map((id) => ({ id, label: CYCLE_NAMES[id], title: CYCLES[id].about }))} chosen={cycles} full={count >= MOST_SERIES} onChange={setCycles} />}
        <RunButton disabled={job.running || count < 2 || (own && (!table || columns.length === 0)) || (!own && variables.length === 0)} onClick={() => void run()}>Find the links</RunButton>
      </Controls>
      {own && !table && !fileError && <p className="text-xs text-silver-500">One row per month or year, with a date column (or year and month columns) and one column for each variable.</p>}
      {fileError && <p role="alert" className="rounded-xl border border-gold-400 bg-ink-950 p-3 text-sm text-silver-100">{fileError}</p>}
      <Working job={job} />
      {r && network && (
        <ResultCard record={r.record}>
          <NetworkChart network={network} title="Clear links between the series" />
          <LinkTable r={r.result} step={r.input.step} />
        </ResultCard>
      )}
    </div>
  );
};
