/**
 * The 27 ETCCDI climate extremes indices (Zhang et al. 2011) and heatwaves and
 * cold spells (Perkins & Alexander 2013), from daily data for one place.
 */
import type { DailySeries } from './daily';
import { correctTogether, YearlyTrend, yearlyTrend } from './trend';

export type Progress = (done: number, total: number, message: string) => Promise<void>;

const DAYS = 365;
const CUMULATIVE = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

/** 0-364. 29 February shares the slot of 28 February, so every year has the same calendar. */
export function calendarDay(date: string): number {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return CUMULATIVE[month - 1] + Math.min(day, month === 2 ? 28 : 31) - 1;
}

/** Position and weight of a quantile in a sorted sample (Hyndman & Fan 1996 type 8, as ETCCDI uses). */
function quantilePosition(n: number, p: number): { rank: number; weight: number } {
  const position = Math.max(1, Math.min(n, (n + 1 / 3) * p + 1 / 3));
  return { rank: Math.floor(position), weight: position - Math.floor(position) };
}

export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const { rank, weight } = quantilePosition(sorted.length, p);
  return sorted[rank - 1] + weight * ((sorted[rank] ?? sorted[rank - 1]) - sorted[rank - 1]);
}

/** For each calendar day, the base-period values within a window around it, sorted, with the year each came from. */
function pools(dates: string[], values: number[], base: [number, number], halfWindow: number): { value: number; year: number }[][] {
  const pool: { value: number; year: number }[][] = Array.from({ length: DAYS }, () => []);
  dates.forEach((date, i) => {
    const year = Number(date.slice(0, 4));
    if (year < base[0] || year > base[1] || date.endsWith('02-29')) return;
    const day = calendarDay(date);
    for (let j = Math.max(0, i - halfWindow); j <= Math.min(values.length - 1, i + halfWindow); j++) {
      if (isFinite(values[j])) pool[day].push({ value: values[j], year });
    }
  });
  for (const p of pool) p.sort((a, b) => a.value - b.value);
  return pool;
}

export function dailyThresholds(dates: string[], values: number[], base: [number, number], p: number, halfWindow: number): number[] {
  return pools(dates, values, base, halfWindow).map((pool) => quantile(pool.map((x) => x.value), p));
}

/**
 * Share of days per year beyond a calendar-day percentile (TX90p and its kin), in percent.
 *
 * Inside the base period the thresholds are made without the year being judged
 * (Zhang et al. 2005). Without this the rate jumps where the base period ends,
 * which looks like a climate change.
 */
export function percentileExceedance(dates: string[], values: number[], years: number[], base: [number, number], p: number, above: boolean): number[] {
  const pool = pools(dates, values, base, 2);
  const thresholds = pool.map((x) => quantile(x.map((v) => v.value), p));
  const baseYears = years.filter((y) => y >= base[0] && y <= base[1]);
  const isBeyond = (v: number, t: number) => (above ? v > t : v < t);
  const byYear = new Map<number, number[]>(years.map((y) => [y, []]));
  dates.forEach((date, i) => byYear.get(Number(date.slice(0, 4)))?.push(i));

  return years.map((year) => {
    const at = byYear.get(year)!.filter((i) => isFinite(values[i]));
    if (at.length < 350) return NaN;
    if (!baseYears.includes(year)) return (100 * at.filter((i) => isBeyond(values[i], thresholds[calendarDay(dates[i])])).length) / at.length;
    let hits = 0;
    const others = baseYears.filter((y) => y !== year);
    for (const i of at) {
      const day = pool[calendarDay(dates[i])];
      const size = day.reduce((n, x) => n + (x.year === year ? 0 : 1), 0);
      for (const twice of others) {
        // The year being judged is left out and another one counts double, so the sample size stays the same.
        const extra = day.reduce((n, x) => n + (x.year === twice ? 1 : 0), 0);
        const { rank, weight } = quantilePosition(size + extra, p);
        let seen = 0;
        let low = NaN;
        let high = NaN;
        for (const x of day) {
          if (x.year === year) continue;
          seen += x.year === twice ? 2 : 1;
          if (isNaN(low) && seen >= rank) low = x.value;
          if (seen >= rank + 1) {
            high = x.value;
            break;
          }
        }
        if (isBeyond(values[i], low + weight * ((isNaN(high) ? low : high) - low))) hits++;
      }
    }
    return (100 * hits) / (others.length * at.length);
  });
}

/** Runs of true, as [first, last] positions. */
export function runs(flags: boolean[], minimum: number): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (flags[i] && start < 0) start = i;
    else if (!flags[i] && start >= 0) {
      if (i - start >= minimum) out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

export interface IndexRow {
  id: string;
  name: string;
  unit: string;
  values: number[];
  trend: YearlyTrend | null;
}

export interface EtccdiResult {
  years: number[];
  base: [number, number];
  rows: IndexRow[];
}

/** Calendar years with every day present. */
export function completeYears(dates: string[]): number[] {
  const count = new Map<number, number>();
  for (const d of dates) count.set(Number(d.slice(0, 4)), (count.get(Number(d.slice(0, 4))) ?? 0) + 1);
  return [...count].filter(([y, n]) => n === (new Date(y, 1, 29).getMonth() === 1 ? 366 : 365)).map(([y]) => y);
}

/** Growing season length: first spell of 6 days above 5 °C to the first of 6 days below it after midsummer. */
function growingSeason(d: DailySeries, year: number): number {
  const south = d.lat < 0;
  const first = d.dates.indexOf(south ? `${year}-07-01` : `${year}-01-01`);
  const end = d.dates.indexOf(south ? `${year + 1}-06-30` : `${year}-12-31`);
  const middle = d.dates.indexOf(south ? `${year + 1}-01-01` : `${year}-07-01`);
  if (first < 0 || end < 0) return NaN;
  const t = d.tmean.slice(first, end + 1);
  const warm = runs(t.map((v) => v > 5), 6)[0];
  if (!warm) return 0;
  const cold = runs(t.map((v, i) => i >= middle - first && v < 5), 6)[0];
  return (cold ? cold[0] : t.length) - warm[0];
}

export async function etccdi(d: DailySeries, base: [number, number], progress?: Progress): Promise<EtccdiResult> {
  const years = completeYears(d.dates);
  const covered = years.filter((y) => y >= base[0] && y <= base[1]).length;
  if (covered < 20) throw new Error(`The reference period ${base[0]}-${base[1]} has only ${covered} complete years here; at least 20 are needed.`);
  const slices = years.map((y) => [d.dates.indexOf(`${y}-01-01`), d.dates.indexOf(`${y}-12-31`) + 1] as const);
  const each = (values: number[], f: (v: number[]) => number) =>
    slices.map(([a, b]) => {
      const v = values.slice(a, b);
      return v.every(isFinite) ? f(v) : NaN;
    });
  const count = (test: (v: number) => boolean) => (v: number[]) => v.filter(test).length;
  const highest = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
  const lowest = (v: number[]) => v.reduce((a, b) => Math.min(a, b));
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const longest = (test: (v: number) => boolean) => (v: number[]) => Math.max(0, ...runs(v.map(test), 1).map(([a, b]) => b - a + 1));

  const wet = d.rain.filter((v, i) => v >= 1 && Number(d.dates[i].slice(0, 4)) >= base[0] && Number(d.dates[i].slice(0, 4)) <= base[1]).sort((a, b) => a - b);
  const r95 = quantile(wet, 0.95);
  const r99 = quantile(wet, 0.99);
  const spellDays = (values: number[], p: number, above: boolean) => {
    const limits = dailyThresholds(d.dates, values, base, p, 2);
    const flags = values.map((v, i) => (above ? v > limits[calendarDay(d.dates[i])] : v < limits[calendarDay(d.dates[i])]));
    return slices.map(([a, b]) => runs(flags.slice(a, b), 6).reduce((n, [s, e]) => n + e - s + 1, 0));
  };

  const list: Omit<IndexRow, 'trend'>[] = [];
  const add = (id: string, name: string, unit: string, values: number[]) => list.push({ id, name, unit, values });
  add('TXx', 'Hottest day', '°C', each(d.tmax, highest));
  add('TNx', 'Warmest night', '°C', each(d.tmin, highest));
  add('TXn', 'Coldest day', '°C', each(d.tmax, lowest));
  add('TNn', 'Coldest night', '°C', each(d.tmin, lowest));
  add('DTR', 'Daily temperature range', '°C', each(d.tmax.map((v, i) => v - d.tmin[i]), (v) => sum(v) / v.length));
  add('SU', 'Summer days (maximum above 25 °C)', 'days', each(d.tmax, count((v) => v > 25)));
  add('TR', 'Tropical nights (minimum above 20 °C)', 'days', each(d.tmin, count((v) => v > 20)));
  add('FD', 'Frost days (minimum below 0 °C)', 'days', each(d.tmin, count((v) => v < 0)));
  add('ID', 'Icing days (maximum below 0 °C)', 'days', each(d.tmax, count((v) => v < 0)));
  add('GSL', 'Growing season length', 'days', years.map((y) => growingSeason(d, y)));
  const shares = [
    ['TX90p', 'Hot days (above the 90th percentile)', d.tmax, 0.9, true],
    ['TN90p', 'Warm nights (above the 90th percentile)', d.tmin, 0.9, true],
    ['TX10p', 'Cool days (below the 10th percentile)', d.tmax, 0.1, false],
    ['TN10p', 'Cold nights (below the 10th percentile)', d.tmin, 0.1, false],
  ] as const;
  for (const [i, [id, name, values, p, above]] of shares.entries()) {
    await progress?.(i, shares.length, `Comparing each day with its own season (${id})`);
    add(id, name, '% of days', percentileExceedance(d.dates, values, years, base, p, above));
  }
  add('WSDI', 'Warm spell days (6 or more hot days in a row)', 'days', spellDays(d.tmax, 0.9, true));
  add('CSDI', 'Cold spell days (6 or more cold nights in a row)', 'days', spellDays(d.tmin, 0.1, false));
  add('PRCPTOT', 'Total rain on wet days', 'mm', each(d.rain, (v) => sum(v.filter((x) => x >= 1))));
  add('SDII', 'Mean rain per wet day', 'mm/day', each(d.rain, (v) => { const w = v.filter((x) => x >= 1); return w.length ? sum(w) / w.length : 0; }));
  add('Rx1day', 'Wettest day', 'mm', each(d.rain, highest));
  add('Rx5day', 'Wettest five days in a row', 'mm', each(d.rain, (v) => highest(v.map((_, i) => (i < 4 ? 0 : v[i] + v[i - 1] + v[i - 2] + v[i - 3] + v[i - 4])))));
  add('R10mm', 'Days with 10 mm or more', 'days', each(d.rain, count((v) => v >= 10)));
  add('R20mm', 'Days with 20 mm or more', 'days', each(d.rain, count((v) => v >= 20)));
  add('R50mm', 'Days with 50 mm or more', 'days', each(d.rain, count((v) => v >= 50)));
  add('CDD', 'Longest dry spell (below 1 mm)', 'days', each(d.rain, longest((v) => v < 1)));
  add('CWD', 'Longest wet spell (1 mm or more)', 'days', each(d.rain, longest((v) => v >= 1)));
  add('R95p', 'Rain from very wet days', 'mm', each(d.rain, (v) => sum(v.filter((x) => x >= 1 && x > r95))));
  add('R99p', 'Rain from extremely wet days', 'mm', each(d.rain, (v) => sum(v.filter((x) => x >= 1 && x > r99))));
  return { years, base, rows: correctTogether(list.map((r) => ({ ...r, trend: yearlyTrend(r.values) }))) };
}

export interface Spell {
  start: string;
  end: string;
  days: number;
  /** Hottest daily maximum, or coldest daily minimum. */
  peak: number;
  /** Mean distance beyond the threshold, °C. */
  excess: number;
}

export interface SpellOptions {
  kind: 'heat' | 'cold';
  base: [number, number];
  percentile: number;
  minDays: number;
  /** Only the five warmest (heat) or coldest (cold) months in a row. */
  seasonOnly: boolean;
}

export interface SpellResult {
  options: SpellOptions;
  /** Months counted, 1-12. */
  months: number[];
  thresholds: number[];
  spells: Spell[];
  years: number[];
  rows: IndexRow[];
}

/** First month of the warmest (or coldest) five months in a row. */
export function extremeSeason(dates: string[], values: number[], kind: 'heat' | 'cold'): number[] {
  const total = new Array(12).fill(0);
  const count = new Array(12).fill(0);
  dates.forEach((d, i) => {
    if (!isFinite(values[i])) return;
    total[Number(d.slice(5, 7)) - 1] += values[i];
    count[Number(d.slice(5, 7)) - 1]++;
  });
  const seasons = Array.from({ length: 12 }, (_, m) => Array.from({ length: 5 }, (_, k) => (m + k) % 12));
  const score = (s: number[]) => s.reduce((sum, m) => sum + total[m] / count[m], 0) * (kind === 'heat' ? 1 : -1);
  return seasons.reduce((a, b) => (score(b) > score(a) ? b : a)).map((m) => m + 1);
}

/** Runs of days beyond the calendar-day percentile (15-day window). A spell counts in the year it starts. */
export function findSpells(d: DailySeries, options: SpellOptions): SpellResult {
  const heat = options.kind === 'heat';
  const values = heat ? d.tmax : d.tmin;
  const thresholds = dailyThresholds(d.dates, values, options.base, heat ? options.percentile / 100 : 1 - options.percentile / 100, 7);
  const months = options.seasonOnly ? extremeSeason(d.dates, values, options.kind) : Array.from({ length: 12 }, (_, i) => i + 1);
  const beyond = values.map((v, i) => (heat ? 1 : -1) * (v - thresholds[calendarDay(d.dates[i])]));
  const flags = beyond.map((v, i) => v > 0 && months.includes(Number(d.dates[i].slice(5, 7))));
  const spells = runs(flags, options.minDays).map(([a, b]): Spell => {
    const v = values.slice(a, b + 1);
    return {
      start: d.dates[a],
      end: d.dates[b],
      days: b - a + 1,
      peak: heat ? Math.max(...v) : Math.min(...v),
      excess: beyond.slice(a, b + 1).reduce((x, y) => x + y, 0) / v.length,
    };
  });
  const years = completeYears(d.dates);
  const inYear = (y: number) => spells.filter((s) => Number(s.start.slice(0, 4)) === y);
  const name = heat ? 'heatwave' : 'cold spell';
  const rows = [
    { id: 'number', name: `Number of ${name}s`, unit: 'per year', values: years.map((y) => inYear(y).length) },
    { id: 'days', name: `Days in a ${name}`, unit: 'days', values: years.map((y) => inYear(y).reduce((n, s) => n + s.days, 0)) },
    { id: 'longest', name: `Longest ${name}`, unit: 'days', values: years.map((y) => Math.max(0, ...inYear(y).map((s) => s.days))) },
    { id: 'load', name: `${heat ? 'Heat' : 'Cold'} load (degrees beyond the threshold, summed over days)`, unit: '°C days', values: years.map((y) => inYear(y).reduce((n, s) => n + s.days * s.excess, 0)) },
  ];
  return { options, months, thresholds, spells, years, rows: correctTogether(rows.map((r) => ({ ...r, trend: yearlyTrend(r.values) }))) };
}
