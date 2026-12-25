/**
 * Drought indices from daily data.
 *
 * SPI  (McKee et al. 1993): rain accumulated over k months, a gamma distribution
 *      per calendar month, zeros handled as in Stagge et al. (2015).
 * SPEI (Vicente-Serrano et al. 2010): rain minus potential evapotranspiration,
 *      a generalized logistic distribution per calendar month from unbiased
 *      L-moments. PET is Hargreaves-Samani (1985).
 */
import { incompleteGamma, normalQuantile } from '../statistics';
import { DailySeries, toMonthly } from './daily';

export type DroughtIndex = 'spi' | 'spei';
export const INDEX_LIMIT = 3; // values beyond ±3 are extrapolation (Stagge et al. 2015)
const MIN_YEARS = 20;

/** Daily extraterrestrial radiation in MJ/m² (FAO-56, eq. 21). */
export function extraterrestrialRadiation(latitude: number, dayOfYear: number): number {
  const phi = (Math.max(-66, Math.min(66, latitude)) * Math.PI) / 180;
  const distance = 1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365);
  const declination = 0.409 * Math.sin((2 * Math.PI * dayOfYear) / 365 - 1.39);
  const sunset = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(declination))));
  return ((24 * 60) / Math.PI) * 0.082 * distance *
    (sunset * Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.sin(sunset));
}

const dayOfYear = (date: string) => Math.round((Date.parse(date) - Date.parse(`${date.slice(0, 4)}-01-01`)) / 86_400_000) + 1;

/** Hargreaves-Samani reference evapotranspiration, mm per day (FAO-56, eq. 52). */
export function hargreaves(tmin: number, tmax: number, radiation: number): number {
  return Math.max(0, 0.0023 * 0.408 * radiation * ((tmin + tmax) / 2 + 17.8) * Math.sqrt(Math.max(0, tmax - tmin)));
}

/** Sum of each month and the k - 1 before it; NaN while any of them is missing. */
export function accumulate(values: number[], k: number): number[] {
  return values.map((_, i) => {
    if (i < k - 1) return NaN;
    let sum = 0;
    for (let j = i - k + 1; j <= i; j++) sum += values[j];
    return sum;
  });
}

type Distribution = (x: number) => number;

/** Cumulative probability from a gamma fit (Thom's maximum-likelihood approximation), zeros included. */
export function gammaDistribution(sample: number[]): Distribution | null {
  const wet = sample.filter((v) => v > 0);
  const n = sample.length;
  const dry = n - wet.length;
  if (wet.length < 10) return null;
  const mean = wet.reduce((a, b) => a + b, 0) / wet.length;
  const a = Math.log(mean) - wet.reduce((s, v) => s + Math.log(v), 0) / wet.length;
  if (!(a > 0)) return null;
  const shape = (1 + Math.sqrt(1 + (4 * a) / 3)) / (4 * a);
  const scale = mean / shape;
  const pDry = dry / (n + 1);
  // A zero gets the middle of the probability all zeros share, so the index keeps a mean of zero.
  return (x) => (x > 0 ? pDry + (1 - pDry) * incompleteGamma(shape, x / scale) : (dry + 1) / (2 * (n + 1)));
}

/** Cumulative probability from a generalized logistic fit by unbiased L-moments (Hosking 1997). */
export function logisticDistribution(sample: number[]): Distribution | null {
  const x = [...sample].sort((p, q) => p - q);
  const n = x.length;
  if (n < 10 || x[0] === x[n - 1]) return null;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  x.forEach((v, i) => {
    b0 += v / n;
    b1 += (v * i) / (n - 1) / n;
    b2 += (v * i * (i - 1)) / ((n - 1) * (n - 2)) / n;
  });
  const l2 = 2 * b1 - b0;
  const k = -(6 * b2 - 6 * b1 + b0) / l2;
  if (Math.abs(k) < 1e-6) return (v) => 1 / (1 + Math.exp(-(v - b0) / l2));
  const alpha = (l2 * Math.sin(k * Math.PI)) / (k * Math.PI);
  const xi = b0 - alpha * (1 / k - Math.PI / Math.sin(k * Math.PI));
  return (v) => {
    const t = 1 - (k * (v - xi)) / alpha;
    if (t <= 0) return k > 0 ? 1 : 0; // beyond the end of the distribution
    return 1 / (1 + Math.exp(Math.log(t) / k));
  };
}

const toIndex = (p: number) => Math.max(-INDEX_LIMIT, Math.min(INDEX_LIMIT, normalQuantile(p)));

/** Index for accumulated monthly values; each calendar month is compared only with itself. */
export function standardize(months: string[], values: number[], index: DroughtIndex, reference: [number, number]): number[] {
  const fit = index === 'spi' ? gammaDistribution : logisticDistribution;
  const out = new Array<number>(values.length).fill(NaN);
  for (let m = 1; m <= 12; m++) {
    const at = months.flatMap((month, i) => (Number(month.slice(5)) === m && isFinite(values[i]) ? [i] : []));
    const sample = at.filter((i) => Number(months[i].slice(0, 4)) >= reference[0] && Number(months[i].slice(0, 4)) <= reference[1]);
    if (sample.length < MIN_YEARS) continue;
    const cdf = fit(sample.map((i) => values[i]));
    if (cdf) for (const i of at) out[i] = toIndex(cdf(values[i]));
  }
  return out;
}

export interface DroughtEvent {
  start: string;
  end: string;
  /** False while the last month of the record is still in drought. */
  ended: boolean;
  months: number;
  peak: number;
  /** Sum of the index over the event, sign reversed. */
  severity: number;
}

/** McKee's definition: a run below zero that reaches -1 at least once. */
export function droughtEvents(months: string[], index: number[]): DroughtEvent[] {
  const events: DroughtEvent[] = [];
  let start = -1;
  const close = (stop: number, ended: boolean) => {
    const run = index.slice(start, stop);
    const peak = Math.min(...run);
    if (peak <= -1) {
      events.push({ start: months[start], end: months[stop - 1], ended, months: run.length, peak, severity: -run.reduce((a, b) => a + b, 0) });
    }
    start = -1;
  };
  index.forEach((v, i) => {
    if (v < 0 && start < 0) start = i;
    else if (!(v < 0) && start >= 0) close(i, true);
  });
  if (start >= 0) close(index.length, false);
  return events;
}

export function droughtClass(v: number): string {
  if (v <= -2) return 'Extremely dry';
  if (v <= -1.5) return 'Severely dry';
  if (v <= -1) return 'Moderately dry';
  if (v < 1) return 'Near normal';
  if (v < 1.5) return 'Moderately wet';
  if (v < 2) return 'Very wet';
  return 'Extremely wet';
}

export interface DroughtResult {
  index: DroughtIndex;
  scale: number;
  reference: [number, number];
  months: string[];
  values: number[];
  events: DroughtEvent[];
  latest: { month: string; value: number; range: [number, number] } | null;
}

/** Seeded generator, so a repeated analysis gives the same ranges. */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 5% to 95% of a list of numbers, or any other pair of quantiles. */
export function range(values: number[], low = 0.05, high = 0.95): [number, number] {
  const v = values.filter(isFinite).sort((a, b) => a - b);
  const at = (p: number) => {
    const r = p * (v.length - 1);
    return v[Math.floor(r)] + (r % 1) * ((v[Math.ceil(r)] ?? NaN) - v[Math.floor(r)]);
  };
  return [at(low), at(high)];
}

export function analyzeDrought(daily: DailySeries, index: DroughtIndex, scale: number, reference?: [number, number]): DroughtResult {
  const rain = toMonthly(daily.dates, daily.rain, 'sum');
  let water = rain.values;
  if (index === 'spei') {
    const pet = daily.dates.map((d, i) => hargreaves(daily.tmin[i], daily.tmax[i], extraterrestrialRadiation(daily.lat, dayOfYear(d))));
    const monthlyPet = toMonthly(daily.dates, pet, 'sum').values;
    water = rain.values.map((v, i) => v - monthlyPet[i]);
  }
  const { months } = rain;
  const used: [number, number] = reference ?? [Number(months[0].slice(0, 4)), Number(months[months.length - 1].slice(0, 4))];
  const sums = accumulate(water, scale);
  const values = standardize(months, sums, index, used);
  let last = values.length - 1;
  while (last >= 0 && !isFinite(values[last])) last--;

  let latest: DroughtResult['latest'] = null;
  if (last >= 0) {
    // How much the latest value depends on which years happened to be in the record.
    const m = months[last].slice(5);
    const sample = sums.filter((v, i) => months[i].slice(5) === m && isFinite(v) && Number(months[i].slice(0, 4)) >= used[0] && Number(months[i].slice(0, 4)) <= used[1]);
    const random = seeded(11);
    const fit = index === 'spi' ? gammaDistribution : logisticDistribution;
    const draws = Array.from({ length: 500 }, () => {
      const cdf = fit(sample.map(() => sample[Math.floor(random() * sample.length)]));
      return cdf ? toIndex(cdf(sums[last])) : NaN;
    });
    latest = { month: months[last], value: values[last], range: range(draws) };
  }
  return { index, scale, reference: used, months, values, events: droughtEvents(months, values), latest };
}
