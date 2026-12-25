/** Series for the cause-and-effect lab: variables of one place, climate cycles, or columns of a table. */
import type { VariableId } from '../connectors/types';
import type { ParsedTable } from '../csvTable';
import { toRegularSeries } from '../csvTable';
import { batchSource } from './batch';
import type { CausalSeries } from './causal';
import { CycleData, CycleId } from './cycles';

export interface CausalInput {
  series: CausalSeries[];
  step: 'month' | 'year';
  labels: string[];
  /** Series that could not be used, with the reason. */
  problems: string[];
  source: string;
  version?: string;
  downloadedAt?: string;
}
type Dated = CausalSeries & { dates: Map<string, number> };

export const CYCLE_NAMES: Record<CycleId, string> = {
  nino34: 'El Niño', soi: 'Southern Oscillation', dmi: 'Indian Ocean Dipole', tna: 'Tropical Atlantic', nao: 'North Atlantic Osc.',
};

const month = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;

export function cycleSeries(data: CycleData, id: CycleId): Dated {
  const [y, m] = data.first.split('-').map(Number);
  return { name: CYCLE_NAMES[id], global: true, values: [], dates: new Map(data.indices[id].map((v, i) => [month(y * 12 + m - 1 + i), v ?? NaN])) };
}

/** Puts every series on the months from the first January to the last month of any of them. */
export function align(series: Dated[]): { labels: string[]; series: CausalSeries[] } {
  const all = series.flatMap((s) => [...s.dates.keys()]).sort();
  if (all.length === 0) return { labels: [], series: [] };
  const last = Number(all[all.length - 1].slice(0, 4)) * 12 + Number(all[all.length - 1].slice(5, 7)) - 1;
  const first = Number(all[0].slice(0, 4)) * 12;
  const labels = Array.from({ length: last - first + 1 }, (_, i) => month(first + i));
  return { labels, series: series.map(({ dates, ...s }) => ({ ...s, values: labels.map((l) => dates.get(l) ?? NaN) })) };
}

export async function fromPlace(place: { lat: number; lon: number }, variables: { id: VariableId; shortName: string }[], cycles: CycleId[], cycleData: CycleData | null, signal?: AbortSignal): Promise<CausalInput> {
  const answers = await Promise.all(variables.map(async (v) => ({ v, a: await batchSource(v.id)!.fetchTimeSeries({ lat: place.lat, lon: place.lon, variableId: v.id, startYear: 1981, signal }) })));
  signal?.throwIfAborted();
  const good = answers.filter(({ a }) => a.points.length > 0);
  const aligned = align([
    ...(cycleData ? cycles.map((id) => cycleSeries(cycleData, id)) : []),
    ...good.map(({ v, a }) => ({ name: v.shortName, values: [], dates: new Map(a.points.map((p) => [p.date.slice(0, 7), p.raw ?? NaN])) })),
  ]);
  const unique = (values: (string | undefined)[]) => [...new Set(values.filter(Boolean))].join('; ');
  return {
    ...aligned, step: 'month',
    problems: answers.filter(({ a }) => a.points.length === 0).map(({ v, a }) => `${v.shortName}: ${a.statusMessage}`),
    source: unique([...good.map(({ a }) => a.sourceLabel), cycles.length && cycleData ? `climate cycles from ${cycleData.source}` : undefined]),
    version: unique(good.map(({ a }) => a.dataVersion)) || undefined,
    downloadedAt: good.flatMap(({ a }) => (a.downloadedAt ? [a.downloadedAt] : [])).sort()[0],
  };
}

/** Columns that can take part, or the reason why the table cannot be used. */
export function usableColumns(table: ParsedTable): { names: string[]; problem: string | null } {
  if (!table.time) return { names: [], problem: table.timeNote };
  if (table.time.step === 'day') return { names: [], problem: 'This table has daily rows. Average it to months first: from day to day, weather systems passing by would look like causes.' };
  return { names: table.columns.filter((c) => c.type === 'numeric' && !table.dateColumns.includes(c.name) && c.missing < table.rowCount).map((c) => c.name), problem: null };
}

export function fromTable(table: ParsedTable, columns: string[], cycles: CycleId[], cycleData: CycleData | null, fileName: string): CausalInput {
  const time = table.time!;
  const made = table.columns.filter((c) => columns.includes(c.name)).map((c) => ({ name: c.name, ...toRegularSeries(time, c.values) }));
  if (time.step === 'year' || !cycles.length || !cycleData) {
    return { series: made.map(({ name, values }) => ({ name, values })), labels: made[0]?.labels ?? [], step: time.step === 'year' ? 'year' : 'month', problems: [], source: `Your table "${fileName}"` };
  }
  const own = made.map((s) => ({ name: s.name, values: [], dates: new Map(s.labels.map((l, i) => [l, s.values[i]])) }));
  return { ...align([...cycles.map((id) => cycleSeries(cycleData, id)), ...own]), step: 'month', problems: [], source: `Your table "${fileName}"; climate cycles from ${cycleData.source}` };
}
