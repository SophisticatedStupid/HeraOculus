/** Real weather stations (NOAA GHCN-Daily) and their comparison with gridded data. */
import { ar1Persistence, computeCorrelation, pettittChangePoint, tQuantile } from '../statistics';
import { loadBundled } from '../areas';
import { downloadJson } from '../downloads';
import { YearlyTrend, yearlyTrend } from './trend';

export type Element = 'tmax' | 'tmin' | 'tmean' | 'rain';
export const ELEMENTS: Record<Element, { name: string; unit: string }> = {
  tmax: { name: 'Daily maximum temperature', unit: '°C' },
  tmin: { name: 'Daily minimum temperature', unit: '°C' },
  tmean: { name: 'Daily mean temperature', unit: '°C' },
  rain: { name: 'Rain', unit: 'mm/day' },
};

export interface Station {
  id: string;
  name: string;
  lat: number;
  lon: number;
  elevation: number | null;
  has: { temperature: boolean; rain: boolean };
  /** km from the place asked for. */
  distance: number;
}

interface StationFile {
  source: string;
  listed: string;
  stations: [string, string, number, number, number | null, number][];
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

export async function nearestStations(lat: number, lon: number, count = 8, limitKm = 300): Promise<Station[]> {
  const { stations } = await loadBundled<StationFile>('stations.json');
  return stations
    .map(([id, name, sLat, sLon, elevation, flags]) => ({
      id, name, lat: sLat, lon: sLon, elevation,
      has: { temperature: Boolean(flags & 5), rain: Boolean(flags & 2) },
      distance: distanceKm(lat, lon, sLat, sLon),
    }))
    .filter((s) => s.distance <= limitKm)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, count);
}

export const STATION_SOURCE = 'NOAA GHCN-Daily station record';
const FACTOR = 0.1; // tenths of °C and tenths of mm
const CODES: Record<string, Element> = { TMAX: 'tmax', TMIN: 'tmin', TAVG: 'tmean', PRCP: 'rain' };

export type StationDays = Record<Element, Record<string, number>>;

/** One line per station, day and element. Values that failed NOAA's quality checks are left out. */
export function parseStationCsv(text: string, firstYear = 1981): StationDays {
  const out: StationDays = { tmax: {}, tmin: {}, tmean: {}, rain: {} };
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const [, date, code, raw, , quality] = text.slice(start, end).split(',');
    start = end + 1;
    const element = CODES[code];
    if (!element || quality || Number(date.slice(0, 4)) < firstYear) continue;
    const value = Number(raw);
    if (raw === '' || !isFinite(value) || value <= -9999) continue;
    out[element][`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`] = value * FACTOR;
  }
  return out;
}

export async function fetchStation(id: string, signal?: AbortSignal): Promise<{ days: StationDays; downloadedAt: string }> {
  const { data, downloadedAt } = await downloadJson<StationDays>(`https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/${id}.csv`, {
    signal, timeoutMs: 120_000, parse: parseStationCsv,
  });
  return { days: data, downloadedAt };
}

/**
 * "agree" needs proof: the whole 95% range of the drift must be small. A wide
 * range with no clear drift only means that the records cannot settle it.
 */
export type CheckVerdict = 'agree' | 'unsettled' | 'disagree';

export interface Comparison {
  verdict: CheckVerdict;
  /** Largest drift still called agreement, per decade. */
  tolerance: number;
  element: Element;
  /** Months with enough days in both. */
  months: string[];
  station: number[];
  grid: number[];
  /** Grid minus station, with a 95% range that allows for persistence. */
  bias: { value: number; range: [number, number] };
  meanAbsoluteError: number;
  /** Correlation after removing the seasonal cycle, which would otherwise inflate it. */
  correlation: number;
  years: number[];
  yearlyStation: number[];
  yearlyGrid: number[];
  stationTrend: YearlyTrend | null;
  gridTrend: YearlyTrend | null;
  /** Trend and jump of the difference: weather cancels out, so faults in either record stand out. */
  differenceTrend: YearlyTrend | null;
  differenceJump: { year: number; size: number; p: number } | null;
}

const MIN_DAYS = { tmax: 10, tmin: 10, tmean: 10, rain: 20 };
const average = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Removes the mean of each calendar month. */
function withoutSeason(months: string[], values: number[]): number[] {
  const groups = new Map<string, number[]>();
  months.forEach((m, i) => groups.set(m.slice(5), [...(groups.get(m.slice(5)) ?? []), values[i]]));
  const mean = new Map([...groups].map(([k, v]) => [k, average(v)]));
  return values.map((v, i) => v - mean.get(months[i].slice(5))!);
}

/** Compares on the days that both have, so missing station days do not create a false difference. */
export function compareWithGrid(station: Record<string, number>, dates: string[], grid: number[], element: Element): Comparison {
  const sums = new Map<string, { s: number; g: number; n: number }>();
  dates.forEach((date, i) => {
    const value = station[date];
    if (value === undefined || !isFinite(grid[i])) return;
    const m = sums.get(date.slice(0, 7)) ?? { s: 0, g: 0, n: 0 };
    m.s += value;
    m.g += grid[i];
    m.n++;
    sums.set(date.slice(0, 7), m);
  });
  const kept = [...sums].filter(([, m]) => m.n >= MIN_DAYS[element]).sort(([a], [b]) => a.localeCompare(b));
  if (kept.length < 60) throw new Error(`This station and the gridded data share only ${kept.length} usable months of ${ELEMENTS[element].name.toLowerCase()}. At least 60 are needed. Try another station or variable.`);
  const months = kept.map(([m]) => m);
  const s = kept.map(([, m]) => m.s / m.n);
  const g = kept.map(([, m]) => m.g / m.n);
  const difference = g.map((v, i) => v - s[i]);
  const anomaliesS = withoutSeason(months, s);
  const anomaliesG = withoutSeason(months, g);
  const anomaliesD = withoutSeason(months, difference);

  const years: number[] = [];
  const yearly = { s: [] as number[], g: [] as number[], d: [] as number[] };
  const first = Number(months[0].slice(0, 4));
  const last = Number(months[months.length - 1].slice(0, 4));
  for (let y = first; y <= last; y++) {
    const at = months.flatMap((m, i) => (Number(m.slice(0, 4)) === y ? [i] : []));
    years.push(y);
    // Eight months of anomalies describe a year; the seasonal cycle is already removed.
    const mean = (v: number[]) => (at.length >= 8 ? average(at.map((i) => v[i])) : NaN);
    yearly.s.push(mean(anomaliesS));
    yearly.g.push(mean(anomaliesG));
    yearly.d.push(mean(anomaliesD));
  }

  const bias = average(difference);
  const sd = Math.sqrt(difference.reduce((t, v) => t + (v - bias) ** 2, 0) / (difference.length - 1));
  const { varianceFactor, degreesOfFreedom } = ar1Persistence(anomaliesD);
  const half = tQuantile(0.975, degreesOfFreedom) * sd * Math.sqrt(varianceFactor / difference.length);

  const at = yearly.d.flatMap((v, i) => (isFinite(v) ? [i] : []));
  let differenceJump: Comparison['differenceJump'] = null;
  if (at.length >= 15) {
    const step = pettittChangePoint(at.map((i) => yearly.d[i]), at.map((i) => String(years[i])));
    if (step.pValue < 0.05) differenceJump = { year: Number(step.changePointDate), size: step.shift, p: step.pValue };
  }
  const differenceTrend = yearlyTrend(yearly.d);
  const tolerance = element === 'rain' ? 0.1 * average(s) : 0.2;
  const verdict: CheckVerdict =
    differenceJump || (differenceTrend && differenceTrend.p < 0.05 && Math.abs(differenceTrend.perDecade) > tolerance / 4) ? 'disagree'
      : differenceTrend && Math.max(...differenceTrend.range.map(Math.abs)) <= tolerance ? 'agree'
        : 'unsettled';
  return {
    verdict, tolerance, element, months, station: s, grid: g,
    bias: { value: bias, range: [bias - half, bias + half] },
    meanAbsoluteError: average(difference.map(Math.abs)),
    correlation: computeCorrelation(anomaliesS, anomaliesG).pearsonR,
    years, yearlyStation: yearly.s, yearlyGrid: yearly.g,
    stationTrend: yearlyTrend(yearly.s), gridTrend: yearlyTrend(yearly.g), differenceTrend,
    differenceJump,
  };
}
