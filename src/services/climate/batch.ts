/**
 * Batch study: the trend of several variables at many places, tested together.
 *
 * Every variable comes from the same source at all places, so that a difference between places is not a
 * difference between sources. Places in one grid cell have the same data and count once.
 */
import { benjaminiHochberg, pettittChangePoint } from '../statistics';
import { ozoneConnector } from '../connectors/ozoneConnector';
import { powerConnector } from '../connectors/powerConnector';
import type { ConnectorFetchResult, VariableId } from '../connectors/types';
import { splitLine } from '../csvTable';
import { yearlyMeans } from './maps';
import { correctTogether, YearlyTrend, yearlyTrend } from './trend';

export interface BatchPlace { name: string; lat: number; lon: number }
export const MAX_PLACES = 100;
export const MAX_VARIABLES = 6;
const AT_ONCE = 4;

export const batchSource = (id: VariableId) => (ozoneConnector.supportsVariable(id) ? ozoneConnector : powerConnector.supportsVariable(id) ? powerConnector : null);

const LAT = /^lat(itude)?\b|^y$|অক্ষাংশ/i;
const LON = /^(lon|lng|long)(gitude)?\b|^x$|দ্রাঘিমাংশ/i;
const NAME = /name|place|city|site|station|location|^id$|নাম/i;

/** Reads "name, latitude, longitude" lines, or a table with a header. Lines that cannot be read are listed. */
export function parsePlaces(text: string): { places: BatchPlace[]; problems: string[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const problems: string[] = [];
  const places: BatchPlace[] = [];
  if (lines.length === 0) return { places, problems };
  const separator = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const number = (cell: string | undefined) => (cell?.trim() ? Number(separator === ',' ? cell : cell.replace(',', '.')) : NaN);
  const header = splitLine(lines[0], separator);
  const [latAt, lonAt] = [header.findIndex((h) => LAT.test(h)), header.findIndex((h) => LON.test(h))];
  const hasHeader = latAt >= 0 && lonAt >= 0;
  const nameAt = hasHeader ? header.findIndex((h, i) => i !== latAt && i !== lonAt && NAME.test(h)) : -1;
  const used = new Map<string, number>();
  lines.slice(hasHeader ? 1 : 0).forEach((line, i) => {
    const row = i + (hasHeader ? 2 : 1);
    const cells = splitLine(line, separator);
    // Without a header the last two cells are the position, so a name may contain commas.
    const [lat, lon] = hasHeader ? [number(cells[latAt]), number(cells[lonAt])] : cells.slice(-2).map(number);
    const given = hasHeader ? cells[nameAt] ?? '' : cells.slice(0, -2).join(', ');
    const problem = !Number.isFinite(lat) || !Number.isFinite(lon)
      ? 'needs a latitude and a longitude in decimal degrees'
      : Math.abs(lat) > 90
        ? `latitude ${lat} is outside -90 to 90${Math.abs(lon) <= 90 ? '. Are the two numbers the wrong way round?' : ''}`
        : lon < -180 || lon > 360 ? `longitude ${lon} is outside -180 to 180` : null;
    if (problem) { problems.push(`Line ${row}: ${problem}`); return; }
    const east = lon > 180 ? lon - 360 : lon;
    const name = given.trim() || `${lat.toFixed(2)}, ${east.toFixed(2)}`;
    const seen = (used.get(name) ?? 0) + 1;
    used.set(name, seen);
    places.push({ name: seen > 1 ? `${name} (${seen})` : name, lat, lon: east });
  });
  if (places.length > MAX_PLACES) problems.push(`Only the first ${MAX_PLACES} of ${places.length} places are used`);
  return { places: places.slice(0, MAX_PLACES), problems };
}

export interface BatchRow {
  place: BatchPlace;
  variable: VariableId;
  years: number[];
  values: number[];
  trend: YearlyTrend | null;
  /** Year of a sudden jump that a steady trend does not explain. */
  jump: number | null;
  /** Name of an earlier place with exactly the same data. */
  sameAs: string | null;
  /** Why there is no trend. */
  problem: string | null;
}
export interface BatchSummary {
  variable: VariableId;
  /** Places with a trend; those that share a grid cell count once. */
  tested: number;
  rising: number;
  falling: number;
  /** Trend of the mean of all places, over the years that all of them have. */
  together: YearlyTrend | null;
  years: [number, number] | null;
  source: string;
  version?: string;
}
export interface Batch { rows: BatchRow[]; summaries: BatchSummary[]; from: number; downloadedAt?: string }

type Fetch = (place: BatchPlace, variable: VariableId, from: number, signal?: AbortSignal) => Promise<ConnectorFetchResult>;
const fetchReal: Fetch = async ({ lat, lon }, variableId, startYear, signal) => {
  const source = batchSource(variableId);
  if (!source) throw new Error('no source');
  return source.fetchTimeSeries({ lat, lon, variableId, startYear, signal });
};

/** Mean over the places of their differences from normal, for the years that all of them have. */
export function meanOfPlaces(rows: { years: number[]; values: number[] }[]): { years: number[]; values: number[] } {
  const at = rows.map((r) => new Map(r.years.map((y, i) => [y, r.values[i]])));
  const all = [...new Set(rows.flatMap((r) => r.years))].sort((a, b) => a - b);
  const shared = all.filter((y) => at.every((m) => Number.isFinite(m.get(y))));
  if (shared.length === 0) return { years: [], values: [] };
  const normal = at.map((m) => shared.reduce((a, y) => a + m.get(y)!, 0) / shared.length);
  const years = Array.from({ length: shared[shared.length - 1] - shared[0] + 1 }, (_, i) => shared[0] + i);
  return { years, values: years.map((y) => (shared.includes(y) ? at.reduce((a, m, k) => a + m.get(y)! - normal[k], 0) / at.length : NaN)) };
}

export async function runBatch(
  places: BatchPlace[], variables: VariableId[], from: number,
  { signal, progress, fetch = fetchReal }: { signal?: AbortSignal; progress?: (done: number, total: number, message: string) => Promise<void>; fetch?: Fetch } = {},
): Promise<Batch> {
  if (places.length === 0) throw new Error('Add at least one place.');
  if (variables.length === 0) throw new Error('Choose at least one variable.');
  const tasks = variables.flatMap((variable) => places.map((place) => ({ place, variable })));
  const rows = new Array<BatchRow>(tasks.length);
  const answers = new Map<VariableId, ConnectorFetchResult>();
  const dates: string[] = [];
  let [next, done] = [0, 0];
  const work = async () => {
    while (next < tasks.length) {
      const at = next++;
      const { place, variable } = tasks[at];
      const row: BatchRow = { place, variable, years: [], values: [], trend: null, jump: null, sameAs: null, problem: null };
      try {
        const answer = await fetch(place, variable, from, signal);
        const points = answer.points.filter((p) => Number(p.date.slice(0, 4)) >= from);
        const yearly = yearlyMeans(points.map((p) => p.date), points.map((p) => p.raw));
        Object.assign(row, yearly);
        row.trend = yearlyTrend(yearly.values);
        if (answer.points.length === 0) row.problem = answer.statusMessage;
        else {
          answers.set(variable, answer);
          if (answer.downloadedAt) dates.push(answer.downloadedAt);
          if (!row.trend) row.problem = `Only ${yearly.values.filter(Number.isFinite).length} complete years; at least 10 are needed.`;
        }
      } catch (err) {
        signal?.throwIfAborted();
        row.problem = err instanceof Error ? err.message : String(err);
      }
      signal?.throwIfAborted();
      rows[at] = row;
      done++;
      await progress?.(done, tasks.length, `Downloading ${done} of ${tasks.length} records...`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, tasks.length) }, work));
  return { ...assess(rows, variables, answers), from, downloadedAt: dates.sort()[0] };
}

function assess(all: BatchRow[], variables: VariableId[], answers: Map<VariableId, ConnectorFetchResult>): Pick<Batch, 'rows' | 'summaries'> {
  const seen = new Map<string, BatchRow>();
  const first = new Map<BatchRow, BatchRow>();
  for (const r of all) {
    if (!r.trend) continue;
    // Equal in every digit in every year: the same grid cell. Constant records, such as no snow, can be equal anywhere.
    const constant = r.values.every((v) => !Number.isFinite(v) || v === r.values[0]);
    const key = constant ? `${r.variable}_${r.place.lat}_${r.place.lon}` : `${r.variable}_${r.years[0]}_${r.values.join()}`;
    const twin = seen.get(key);
    if (twin) { first.set(r, twin); r.sameAs = twin.place.name; } else seen.set(key, r);
  }
  const distinct = all.filter((r) => r.trend && !r.sameAs);
  const corrected = correctTogether(distinct);
  const steps = distinct.map((r) => {
    const known = r.values.flatMap((v, i) => (Number.isFinite(v) ? [i] : []));
    return known.length >= 20 && r.values.length - known.length <= 2 ? pettittChangePoint(known.map((i) => r.values[i]), known.map((i) => String(r.years[i]))) : null;
  });
  const jumps = distinct.length ? benjaminiHochberg(steps.map((s) => s?.pValue ?? 1)).adjusted : [];
  const finished = new Map(distinct.map((r, i) => [r, { ...corrected[i], jump: steps[i] && jumps[i] < 0.05 && !steps[i]!.warnings?.length ? Number(steps[i]!.changePointDate) : null }]));
  const rows = all.map((r) => {
    const from = finished.get(first.get(r) ?? r);
    return from ? { ...r, trend: from.trend, jump: from.jump } : r;
  });
  const summaries = variables.map((variable): BatchSummary & { trend: YearlyTrend | null } => {
    const mine = rows.filter((r) => r.variable === variable && r.trend && !r.sameAs);
    const clear = (sign: number) => mine.filter((r) => r.trend!.pAdjusted < 0.05 && Math.sign(r.trend!.perDecade) === sign).length;
    const mean = meanOfPlaces(mine);
    const answer = answers.get(variable);
    return {
      variable, tested: mine.length, rising: clear(1), falling: clear(-1), together: null, trend: mine.length > 1 ? yearlyTrend(mean.values) : null,
      years: mean.years.length ? [mean.years[0], mean.years[mean.years.length - 1]] : null,
      source: answer?.sourceLabel ?? 'no answer', version: answer?.dataVersion,
    };
  });
  return { rows, summaries: correctTogether(summaries).map(({ trend, ...s }) => ({ ...s, together: trend })) };
}

/** One line per place, variable and year, for further work elsewhere. */
export function yearlyTable(batch: Batch): { columns: string[]; rows: (string | number | null)[][] } {
  return {
    columns: ['place', 'latitude', 'longitude', 'variable', 'year', 'value'],
    rows: batch.rows.flatMap((r) => r.years.map((y, i) => [r.place.name, r.place.lat, r.place.lon, r.variable, y, Number.isFinite(r.values[i]) ? +r.values[i].toPrecision(8) : null])),
  };
}
