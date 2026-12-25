/** Months that are hot and dry (or hot and wet, ...) at once, and whether that happens more often than by chance. */
import { DailySeries, toMonthly } from './daily';
import { range, seeded } from './drought';
import { quantile } from './extremes';
import { senSlopeExact } from '../statistics';
import { YearlyTrend, yearlyTrend } from './trend';

export interface CompoundResult {
  percent: number;
  months: string[];
  /** Standing of each month among the same calendar month in all years, 0 to 1. */
  temperatureRank: number[];
  rainRank: number[];
  events: string[];
  /** Hot and dry months divided by the number expected if heat and dryness were unrelated, trends removed. */
  dependence: { ratio: number; range: [number, number]; observed: number; expected: number };
  years: number[];
  perYear: number[];
  trend: YearlyTrend | null;
  first: { label: string; count: number };
  second: { label: string; count: number };
}

const byCalendarMonth = (months: string[], f: (at: number[]) => void) => {
  for (let m = 1; m <= 12; m++) f(months.flatMap((x, i) => (Number(x.slice(5)) === m ? [i] : [])));
};

/** Marks values beyond the percentile of their own calendar month. */
function extremesOf(months: string[], values: number[], p: number, above: boolean): boolean[] {
  const out = new Array<boolean>(values.length).fill(false);
  byCalendarMonth(months, (at) => {
    const limit = quantile(at.map((i) => values[i]).filter(isFinite).sort((a, b) => a - b), above ? 1 - p : p);
    for (const i of at) out[i] = above ? values[i] > limit : values[i] < limit;
  });
  return out;
}

/** The same series with each calendar month's own trend taken out. */
function detrend(months: string[], values: number[]): number[] {
  const out = [...values];
  byCalendarMonth(months, (at) => {
    const slope = senSlopeExact(at.map((i) => values[i]));
    at.forEach((i, year) => { out[i] = values[i] - slope * year; });
  });
  return out;
}

export function hotDryMonths(d: DailySeries, percent = 20): CompoundResult {
  const t = toMonthly(d.dates, d.tmax, 'mean');
  const r = toMonthly(d.dates, d.rain, 'sum');
  const keep = t.months.flatMap((_, i) => (isFinite(t.values[i]) && isFinite(r.values[i]) ? [i] : []));
  const months = keep.map((i) => t.months[i]);
  const temperature = keep.map((i) => t.values[i]);
  const rain = keep.map((i) => r.values[i]);
  if (months.length < 240) throw new Error('At least 20 years of data are needed for compound events.');
  const p = percent / 100;

  const hot = extremesOf(months, temperature, p, true);
  const dry = extremesOf(months, rain, p, false);
  const both = months.map((_, i) => hot[i] && dry[i]);

  // Warming alone makes hot months coincide with dry ones more often, so the link itself is measured without trends.
  const hotFree = extremesOf(months, detrend(months, temperature), p, true);
  const dryFree = extremesOf(months, detrend(months, rain), p, false);
  const allYears = [...new Set(months.map((m) => Number(m.slice(0, 4))))];
  const perYear = allYears.map((y) => {
    const at = months.flatMap((m, i) => (Number(m.slice(0, 4)) === y ? [i] : []));
    return { n: at.length, hot: at.filter((i) => hotFree[i]).length, dry: at.filter((i) => dryFree[i]).length, both: at.filter((i) => hotFree[i] && dryFree[i]).length };
  });
  const ratio = (rows: typeof perYear) => {
    const s = rows.reduce((a, b) => ({ n: a.n + b.n, hot: a.hot + b.hot, dry: a.dry + b.dry, both: a.both + b.both }));
    const expected = (s.hot * s.dry) / s.n;
    return { ratio: s.both / expected, observed: s.both, expected };
  };
  const random = seeded(5);
  // Whole years are resampled, so months that belong to one drought stay together.
  const draws = Array.from({ length: 1000 }, () => ratio(perYear.map(() => perYear[Math.floor(random() * perYear.length)])).ratio);

  const rankOf = (values: number[]) => {
    const out = new Array<number>(values.length).fill(NaN);
    byCalendarMonth(months, (at) => {
      for (const i of at) out[i] = at.filter((j) => values[j] < values[i]).length / Math.max(1, at.length - 1);
    });
    return out;
  };
  const years = allYears.filter((y) => months.filter((m) => m.startsWith(String(y))).length === 12);
  const counts = years.map((y) => months.filter((m, i) => m.startsWith(String(y)) && both[i]).length);
  const half = Math.floor(years.length / 2);
  const part = (from: number, to: number) => ({ label: `${years[from]}-${years[to - 1]}`, count: counts.slice(from, to).reduce((a, b) => a + b, 0) });
  return {
    percent,
    months,
    temperatureRank: rankOf(temperature),
    rainRank: rankOf(rain),
    events: months.filter((_, i) => both[i]),
    dependence: { ...ratio(perYear), range: range(draws, 0.025, 0.975) },
    years,
    perYear: counts,
    trend: yearlyTrend(counts),
    first: part(years.length - 2 * half, years.length - half),
    second: part(years.length - half, years.length),
  };
}
