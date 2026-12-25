/** Trend of one value per year, with a range and a p-value that allow for persistence. */
import { ar1Persistence, benjaminiHochberg, seasonalMannKendall, tQuantile } from '../statistics';

export interface YearlyTrend {
  /** Theil-Sen slope per decade. */
  perDecade: number;
  /** 95% range of the slope. */
  range: [number, number];
  /** Mann-Kendall p-value corrected for AR(1) persistence. */
  p: number;
  /** p after Benjamini-Hochberg correction over the whole table, once `correctTogether` has run. */
  pAdjusted: number;
  n: number;
}

/**
 * Theil-Sen slope, Mann-Kendall p (AR(1) corrected) and the Sen (1968) rank
 * interval widened by the same variance factor. Null with fewer than ten years.
 */
export function yearlyTrend(values: number[]): YearlyTrend | null {
  const index = values.flatMap((v, i) => (isFinite(v) ? [i] : []));
  const n = index.length;
  if (n < 10) return null;
  const slopes: number[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) slopes.push((values[index[j]] - values[index[i]]) / (index[j] - index[i]));
  slopes.sort((a, b) => a - b);
  const m = slopes.length;
  const at = (rank: number) => {
    const r = Math.max(0, Math.min(m - 1, rank));
    const low = Math.floor(r);
    return slopes[low] + (r - low) * ((slopes[low + 1] ?? slopes[low]) - slopes[low]);
  };
  const median = at((m - 1) / 2);
  if (slopes[0] === slopes[m - 1]) return { perDecade: median * 10, range: [median * 10, median * 10], p: median === 0 ? 1 : 0, pAdjusted: median === 0 ? 1 : 0, n };
  const test = seasonalMannKendall(values, 1, 'ar1');
  const { varianceFactor, degreesOfFreedom } = ar1Persistence(values);
  const c = tQuantile(0.975, degreesOfFreedom) * Math.sqrt(((n * (n - 1) * (2 * n + 5)) / 18) * varianceFactor);
  return {
    perDecade: median * 10,
    range: [at((m - c) / 2 - 1) * 10, at((m + c) / 2) * 10],
    p: test.pValue,
    pAdjusted: test.pValue,
    n,
  };
}

/** Benjamini-Hochberg over every trend of one table: testing many things at once finds some by luck. */
export function correctTogether<T extends { trend: YearlyTrend | null }>(rows: T[]): T[] {
  const tested = rows.filter((r) => r.trend);
  if (tested.length === 0) return rows;
  const { adjusted: corrected } = benjaminiHochberg(tested.map((r) => r.trend!.p));
  const adjusted = new Map(tested.map((r, i) => [r, corrected[i]]));
  return rows.map((r) => (r.trend ? { ...r, trend: { ...r.trend, pAdjusted: adjusted.get(r)! } } : r));
}

export const formatP = (p: number) => (p < 0.001 ? '< 0.001' : p.toFixed(3));
