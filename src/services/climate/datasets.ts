/** The same quantity from several independent datasets, and whether they agree about its trend. */
import { breakWarning } from './dataBreaks';
import { fetchDaily, DailySeries } from './daily';
import { downloadJson, powerVersion } from '../downloads';
import { Element, fetchStation, Station } from './stations';
import { YearlyTrend, yearlyTrend } from './trend';

export interface DatasetSeries {
  name: string;
  version: string;
  downloadedAt: string;
  /** Mean of each calendar month, "YYYY-MM". */
  monthly: Map<string, number>;
  /** A sudden jump in the input data, if there seems to be one. */
  caution?: string;
}

function monthlyMeans(days: Iterable<[string, number]>, minDays: number): Map<string, number> {
  const sums = new Map<string, [number, number]>();
  for (const [date, value] of days) {
    if (!isFinite(value)) continue;
    const s = sums.get(date.slice(0, 7)) ?? [0, 0];
    sums.set(date.slice(0, 7), [s[0] + value, s[1] + 1]);
  }
  return new Map([...sums].filter(([, [, n]]) => n >= minDays).map(([m, [sum, n]]) => [m, sum / n]));
}

const fromDaily = (name: string, d: DailySeries, element: Element): DatasetSeries => ({
  name, version: d.dataVersion, downloadedAt: d.downloadedAt,
  monthly: monthlyMeans(d.dates.map((date, i) => [date, d[element][i]]), 28),
  caution: breakWarning(d, element === 'tmean' ? ['tmax', 'tmin'] : [element]) ?? undefined,
});

async function fetchImerg(lat: number, lon: number, signal?: AbortSignal): Promise<DatasetSeries> {
  const url =
    `https://power.larc.nasa.gov/api/temporal/monthly/point?parameters=IMERG_PRECTOT&community=RE&longitude=${lon.toFixed(2)}&latitude=${lat.toFixed(2)}` +
    `&start=1998&end=${new Date().getFullYear() - 1}&format=JSON&time-standard=UTC`;
  type Answer = { properties?: { parameter?: { IMERG_PRECTOT?: Record<string, number> } }; header?: object };
  const { data, downloadedAt } = await downloadJson<Answer>(url, { signal });
  const values = Object.entries(data.properties?.parameter?.IMERG_PRECTOT ?? {});
  const monthly = new Map(values.flatMap(([k, v]): [string, number][] => (v > -900 && Number(k.slice(4)) <= 12 ? [[`${k.slice(0, 4)}-${k.slice(4)}`, v]] : [])));
  if (monthly.size === 0) throw new Error('no satellite rain here');
  return { name: 'GPM IMERG (satellite)', version: powerVersion(data), downloadedAt, monthly };
}

/** Every dataset that has the quantity. One that fails is named, never replaced. */
export async function fetchDatasets(lat: number, lon: number, element: Element, station: Station | null, signal?: AbortSignal, onDone?: () => void) {
  const jobs: { name: string; load: () => Promise<DatasetSeries> }[] = [
    { name: 'NASA MERRA-2', load: async () => fromDaily('NASA MERRA-2', await fetchDaily(lat, lon, signal), element) },
    { name: 'ECMWF ERA5', load: async () => fromDaily('ECMWF ERA5', await fetchDaily(lat, lon, signal, 'era5'), element) },
  ];
  if (element === 'rain') jobs.push({ name: 'GPM IMERG (satellite)', load: () => fetchImerg(lat, lon, signal) });
  if (station) {
    const name = `Station ${station.name}`;
    jobs.push({
      name,
      load: async () => {
        const { days, downloadedAt } = await fetchStation(station.id, signal);
        // Station months with a few missing days are kept: many records outside Europe and North America have gaps.
        return { name, version: `GHCN-Daily ${station.id}`, downloadedAt, monthly: monthlyMeans(Object.entries(days[element]), 20) };
      },
    });
  }
  const done = await Promise.allSettled(jobs.map(async (j) => { const s = await j.load(); onDone?.(); return s; }));
  signal?.throwIfAborted();
  return {
    series: done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : [])),
    failed: done.flatMap((d, i) => (d.status === 'rejected' ? [`${jobs[i].name}: ${d.reason instanceof Error ? d.reason.message : d.reason}`] : [])),
  };
}

export type Verdict = 'agree' | 'direction' | 'unclear' | 'disagree';
export interface Agreement {
  years: number[];
  rows: { name: string; version: string; downloadedAt: string; values: number[]; trend: YearlyTrend | null }[];
  verdict: Verdict;
  /** Smallest correlation between the yearly values of two datasets, and which two. */
  weakest: { r: number; pair: [string, string] } | null;
  excluded: string[];
}

function correlation(a: number[], b: number[]): number {
  const at = a.flatMap((v, i) => (isFinite(v) && isFinite(b[i]) ? [i] : []));
  if (at.length < 10) return NaN;
  const mean = (v: number[]) => at.reduce((s, i) => s + v[i], 0) / at.length;
  const [ma, mb] = [mean(a), mean(b)];
  const sum = (f: (i: number) => number) => at.reduce((s, i) => s + f(i), 0);
  return sum((i) => (a[i] - ma) * (b[i] - mb)) / Math.sqrt(sum((i) => (a[i] - ma) ** 2) * sum((i) => (b[i] - mb) ** 2));
}

/** Yearly anomalies over the years all datasets share, a trend for each, and one verdict. */
export function compareDatasets(all: DatasetSeries[]): Agreement {
  const span = (s: DatasetSeries) => [...s.monthly.keys()].map((m) => Number(m.slice(0, 4)));
  const usable = all.filter((s) => s.monthly.size >= 180);
  const excluded = all.filter((s) => !usable.includes(s)).map((s) => `${s.name} (only ${s.monthly.size} usable months)`);
  if (usable.length < 2) throw new Error('Fewer than two datasets have 15 years of data here, so there is nothing to compare.');
  const first = Math.max(...usable.map((s) => Math.min(...span(s))));
  const last = Math.min(...usable.map((s) => Math.max(...span(s))));
  const years = Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
  const rows = usable.map((s) => {
    const climate = Array.from({ length: 12 }, (_, m) => {
      const v = years.map((y) => s.monthly.get(`${y}-${String(m + 1).padStart(2, '0')}`)).filter((x): x is number => x !== undefined);
      return v.reduce((a, b) => a + b, 0) / v.length;
    });
    const values = years.map((y) => {
      const v = climate.flatMap((c, m) => {
        const x = s.monthly.get(`${y}-${String(m + 1).padStart(2, '0')}`);
        return x === undefined ? [] : [x - c];
      });
      return v.length >= 8 ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
    });
    return { name: s.name, version: s.version, downloadedAt: s.downloadedAt, values, trend: yearlyTrend(values) };
  });
  const trends = rows.flatMap((r) => (r.trend ? [r.trend] : []));
  if (trends.length < 2) throw new Error('The datasets share fewer than ten complete years here.');
  const isClear = (t: YearlyTrend) => t.p < 0.05;
  const signs = new Set(trends.filter(isClear).map((t) => Math.sign(t.perDecade)));
  const rangesMeet = Math.max(...trends.map((t) => t.range[0])) <= Math.min(...trends.map((t) => t.range[1]));
  const verdict: Verdict =
    signs.size > 1 || !rangesMeet ? 'disagree'
      : trends.every(isClear) ? 'agree'
        : trends.every((t) => Math.sign(t.perDecade) === Math.sign(trends[0].perDecade)) && signs.size === 1 ? 'direction'
          : 'unclear';
  let weakest: Agreement['weakest'] = null;
  rows.forEach((a, i) => rows.slice(i + 1).forEach((b) => {
    const r = correlation(a.values, b.values);
    if (isFinite(r) && (!weakest || r < weakest.r)) weakest = { r, pair: [a.name, b.name] };
  }));
  return { years, rows, verdict, weakest, excluded };
}
