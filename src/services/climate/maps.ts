/** Trends of every grid cell of an area, comparison of areas, and yearly maps. */
import { benjaminiHochberg, normalQuantile, pettittChangePoint } from '../statistics';
import type { CountryCells } from '../connectors/powerCountry';
import { correctTogether, YearlyTrend, yearlyTrend } from './trend';
import { seeded } from './drought';

/** Mean of the twelve months of each year; NaN when a month is missing. */
export function yearlyMeans(dates: string[], values: (number | null)[]): { years: number[]; values: number[] } {
  const byYear = new Map<number, number[]>();
  dates.forEach((d, i) => {
    const y = Number(d.slice(0, 4));
    const v = values[i];
    if (!byYear.has(y)) byYear.set(y, []);
    if (v !== null && isFinite(v)) byYear.get(y)!.push(v);
  });
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const means = years.map((y) => {
    const v = byYear.get(y)!;
    return v.length === 12 ? v.reduce((a, b) => a + b, 0) / 12 : NaN;
  });
  // The running year is never complete.
  while (years.length && !isFinite(means[means.length - 1])) {
    years.pop();
    means.pop();
  }
  // Nor is the first one when a satellite started in spring.
  while (years.length && !isFinite(means[0])) {
    years.shift();
    means.shift();
  }
  return { years, values: means };
}

export interface TrendCell {
  lat: number;
  lon: number;
  weight: number;
  trend: YearlyTrend | null;
  /** Year of a sudden jump that a steady trend does not explain. */
  jump: number | null;
}

export interface TrendMap {
  years: [number, number];
  cells: TrendCell[];
  /** Shares of the area. */
  rising: number;
  falling: number;
  unclear: number;
  jumping: number;
}

export async function trendMap(grid: CountryCells, onProgress?: (done: number, total: number) => Promise<void>): Promise<TrendMap> {
  const rows: (TrendCell & { p: number; warned: boolean; year: number })[] = [];
  let years: number[] = [];
  for (const [i, cell] of grid.cells.entries()) {
    const yearly = yearlyMeans(grid.dates, cell.values);
    if (yearly.years.length > years.length) years = yearly.years;
    const known = yearly.values.flatMap((v, k) => (isFinite(v) ? [k] : []));
    const isWhole = known.length >= 20 && yearly.values.length - known.length <= 2;
    const step = isWhole ? pettittChangePoint(known.map((k) => yearly.values[k]), known.map((k) => String(yearly.years[k]))) : null;
    rows.push({
      lat: cell.lat, lon: cell.lon, weight: cell.weight, trend: yearlyTrend(yearly.values), jump: null,
      p: step?.pValue ?? 1, warned: Boolean(step?.warnings?.length), year: Number(step?.changePointDate),
    });
    if (i % 25 === 0) await onProgress?.(i, grid.cells.length);
  }
  const jumps = rows.length ? benjaminiHochberg(rows.map((r) => r.p)).adjusted : [];
  const cells = correctTogether(rows).map(({ p: _p, warned, year, ...cell }, i) => ({ ...cell, jump: jumps[i] < 0.05 && !warned ? year : null }));
  const tested = cells.filter((c) => c.trend);
  if (tested.length === 0) throw new Error('No grid cell here has ten complete years of data.');
  const total = tested.reduce((s, c) => s + c.weight, 0);
  const share = (f: (c: TrendCell) => boolean) => tested.filter(f).reduce((s, c) => s + c.weight, 0) / total;
  const clear = (c: TrendCell) => c.trend!.pAdjusted < 0.05;
  return {
    years: [years[0], years[years.length - 1]],
    cells,
    rising: share((c) => clear(c) && c.trend!.perDecade > 0),
    falling: share((c) => clear(c) && c.trend!.perDecade < 0),
    unclear: share((c) => !clear(c)),
    jumping: share((c) => c.jump !== null),
  };
}

function jumpYear(years: number[], values: number[]): number | null {
  if (values.length < 20 || !values.every(isFinite)) return null;
  const r = pettittChangePoint(values, years.map(String));
  return r.pValue < 0.05 && !r.warnings?.length ? Number(r.changePointDate) : null;
}

export interface RankedArea {
  name: string;
  years: number[];
  values: number[];
  mean: number;
  trend: YearlyTrend | null;
  /** Year of a sudden jump that a steady trend does not explain. */
  jump: number | null;
  /** 1 is the fastest rise; range that holds 95% of the simulated ranks. */
  rank: number;
  rankRange: [number, number];
}

/**
 * Orders areas by trend. The rank range draws every trend from a normal
 * distribution as wide as its own 95% range, which treats areas as independent.
 */
export function rankAreas(areas: { name: string; years: number[]; values: number[] }[]): RankedArea[] {
  const rows = correctTogether(areas.map((a) => ({ ...a, trend: yearlyTrend(a.values) })));
  const known = rows.flatMap((r, i) => (r.trend ? [i] : []));
  const next = seeded(5);
  const ranks = new Map<number, number[]>(known.map((i) => [i, []]));
  for (let draw = 0; draw < 2000; draw++) {
    const drawn = known.map((i) => {
      const { perDecade, range } = rows[i].trend!;
      const u = Math.min(1 - 1e-9, Math.max(1e-9, next()));
      return [i, perDecade + ((range[1] - range[0]) / 3.92) * normalQuantile(u)] as const;
    });
    drawn.sort((a, b) => b[1] - a[1]).forEach(([i], position) => ranks.get(i)!.push(position + 1));
  }
  const order = [...known].sort((a, b) => rows[b].trend!.perDecade - rows[a].trend!.perDecade);
  return rows
    .map((r, i): RankedArea => {
      const simulated = ranks.get(i)?.sort((a, b) => a - b);
      const valid = r.values.filter(isFinite);
      return {
        ...r,
        jump: jumpYear(r.years, r.values),
        mean: valid.reduce((a, b) => a + b, 0) / valid.length,
        rank: simulated ? order.indexOf(i) + 1 : areas.length,
        rankRange: simulated ? [simulated[50], simulated[1949]] : [1, areas.length],
      };
    })
    .sort((a, b) => a.rank - b.rank);
}

export interface YearFrames {
  years: number[];
  base: [number, number];
  /** Difference from the mean of the base years, [year][cell]. */
  frames: number[][];
  /** Colour scale reaches this value both ways. */
  limit: number;
}

export function yearFrames(grid: CountryCells): YearFrames {
  const perCell = grid.cells.map((c) => yearlyMeans(grid.dates, c.values));
  const longest = perCell.reduce((a, b) => (b.years.length > a.years.length ? b : a)).years;
  const inBase = (y: number) => y >= 1991 && y <= 2020;
  const usual = longest.filter(inBase).length >= 20 ? longest.filter(inBase) : longest;
  const frames = longest.map(() => new Array<number>(grid.cells.length).fill(NaN));
  perCell.forEach(({ years, values }, c) => {
    const reference = usual.map((y) => values[years.indexOf(y)]).filter((v) => isFinite(v));
    if (reference.length < 0.8 * usual.length) return;
    const mean = reference.reduce((a, b) => a + b, 0) / reference.length;
    longest.forEach((y, t) => {
      const v = values[years.indexOf(y)];
      if (isFinite(v)) frames[t][c] = v - mean;
    });
  });
  const sizes = frames.flat().filter(isFinite).map(Math.abs).sort((a, b) => a - b);
  if (sizes.length === 0) throw new Error('No grid cell here has complete years of data.');
  return { years: longest, base: [usual[0], usual[usual.length - 1]], frames, limit: sizes[Math.floor(0.98 * (sizes.length - 1))] || 1 };
}
