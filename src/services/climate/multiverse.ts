/**
 * Multiverse analysis of a trend: the same question answered with every reasonable combination of
 * dataset, first year, last year and method (Steegen et al. 2016; Simonsohn et al. 2020).
 *
 * Every dataset has the same total weight, so a long record with more periods cannot outvote the others.
 */
import { ar1Persistence, effectiveSampleSize, gapAwareLag1, seasonalMannKendall, tCDF, tQuantile } from '../statistics';
import { DAILY_FIRST_YEAR } from './daily';
import type { DatasetSeries } from './datasets';
import { seeded } from './drought';
import { yearlyTrend } from './trend';

export type MethodId = 'yearly-sen' | 'yearly-ols' | 'monthly-ols' | 'monthly-kendall';
export const METHODS: Record<MethodId, { name: string; about: string }> = {
  'yearly-sen': { name: 'Yearly, Theil-Sen', about: 'Theil-Sen slope of yearly means, Mann-Kendall test with AR(1) persistence' },
  'yearly-ols': { name: 'Yearly, least squares', about: 'least-squares slope of yearly means, range widened for AR(1) persistence' },
  'monthly-ols': { name: 'Monthly, least squares', about: 'least-squares slope of monthly anomalies, range widened for AR(1) persistence (Santer et al. 2008)' },
  'monthly-kendall': { name: 'Monthly, seasonal Kendall', about: 'seasonal Kendall slope and Hirsch-Slack test' },
};
export type SeasonId = 'all' | 'MAM' | 'JJA' | 'SON' | 'DJF';
export const SEASONS: Record<SeasonId, { name: string; months: number[] }> = {
  all: { name: 'whole year', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  MAM: { name: 'March to May', months: [3, 4, 5] },
  JJA: { name: 'June to August', months: [6, 7, 8] },
  SON: { name: 'September to November', months: [9, 10, 11] },
  DJF: { name: 'December to February', months: [12, 1, 2] },
};

/** Month by month without gaps; a missing or unwanted month is NaN. Slot 0 is the first month of `firstYear`. */
export interface Grid { name: string; firstYear: number; years: number; anomalies: number[] }

export interface Estimate { perDecade: number; low: number; high: number; p: number }
export interface Specification extends Estimate {
  dataset: string;
  from: number;
  to: number;
  method: MethodId;
  /** Share of all analyses that this one stands for. */
  weight: number;
}
export type Factor = 'dataset' | 'from' | 'to' | 'method';
export const FACTORS: Record<Factor, string> = { dataset: 'Dataset', from: 'First year', to: 'Last year', method: 'Method' };

export interface MultiverseOptions { season: SeasonId; leastYears: number; methods: MethodId[] }
export interface LevelSummary { factor: Factor; level: string; count: number; median: number; rising: number; falling: number }
export type MultiverseVerdict = 'robust' | 'mostly' | 'depends' | 'none';
export interface Multiverse {
  /** From the lowest estimate to the highest. */
  specs: Specification[];
  median: number;
  /** The middle 95% of the estimates. */
  spread: [number, number];
  positive: number;
  rising: number;
  falling: number;
  levels: LevelSummary[];
  /** Share of the differences between the estimates that comes from each choice; the rest is their interplay. */
  influence: { factor: Factor; share: number }[];
  interplay: number;
  /** Probability of a median this far from zero if no dataset had a trend. */
  joint: number;
  draws: number;
  verdict: MultiverseVerdict;
  excluded: string[];
  options: MultiverseOptions;
}

const STEP = 3;
const RECENT = 5;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Anomalies from the mean of each calendar month, since 1981, when the gridded data begin. December counts to the winter of the next year. */
export function toGrid(series: DatasetSeries, season: SeasonId): Grid | null {
  const wanted = SEASONS[season].months;
  const slots = [...series.monthly].flatMap(([month, value]) => {
    const [y, m] = month.split('-').map(Number);
    return y >= DAILY_FIRST_YEAR && wanted.includes(m) && Number.isFinite(value) ? [{ y: season === 'DJF' && m === 12 ? y + 1 : y, m, value }] : [];
  });
  if (slots.length === 0) return null;
  const firstYear = Math.min(...slots.map((s) => s.y));
  const years = Math.max(...slots.map((s) => s.y)) - firstYear + 1;
  // Within a winter the order is December, January, February.
  const place = (m: number) => (season === 'DJF' ? m % 12 : m - 1);
  const raw = new Array<number>(years * 12).fill(NaN);
  for (const s of slots) raw[(s.y - firstYear) * 12 + place(s.m)] = s.value;
  const normal = Array.from({ length: 12 }, (_, m) => {
    const v = raw.filter((x, i) => i % 12 === m && Number.isFinite(x));
    return v.length ? mean(v) : NaN;
  });
  const grid = { name: series.name, firstYear, years, anomalies: raw.map((v, i) => v - normal[i % 12]) };
  // Years at either end that are not complete enough would only shift the periods.
  const full = yearlyMeans(grid.anomalies, wanted.length).map(Number.isFinite);
  const [start, end] = [full.indexOf(true), full.lastIndexOf(true)];
  if (start < 0) return null;
  return { ...grid, firstYear: firstYear + start, years: end - start + 1, anomalies: grid.anomalies.slice(start * 12, (end + 1) * 12) };
}

export function yearlyMeans(anomalies: number[], monthsWanted: number): number[] {
  const least = Math.ceil((monthsWanted * 2) / 3);
  return Array.from({ length: anomalies.length / 12 }, (_, y) => {
    let [sum, n] = [0, 0];
    for (let i = y * 12; i < y * 12 + 12; i++) if (Number.isFinite(anomalies[i])) { sum += anomalies[i]; n++; }
    return n >= least ? sum / n : NaN;
  });
}

function leastSquares(values: number[]): { slope: number; at: (i: number) => number; n: number; squares: number } {
  let [n, st, sy] = [0, 0, 0];
  values.forEach((v, i) => { if (Number.isFinite(v)) { n++; st += i; sy += v; } });
  const [mt, my] = [st / n, sy / n];
  let [xx, xy] = [0, 0];
  values.forEach((v, i) => { if (Number.isFinite(v)) { xx += (i - mt) ** 2; xy += (i - mt) * (v - my); } });
  const slope = xy / xx;
  return { slope, at: (i) => my + slope * (i - mt), n, squares: xx };
}

function olsTrend(values: number[], perYear: number): Estimate {
  const fit = leastSquares(values);
  const rest = values.map((v, i) => v - fit.at(i));
  const error = Math.sqrt(rest.reduce((a, r) => a + (Number.isFinite(r) ? r * r : 0), 0) / (fit.n - 2));
  // A short yearly record hides its persistence; ar1Persistence corrects for that.
  const lag1 = perYear === 1 ? ar1Persistence(values).rho : gapAwareLag1(rest);
  const free = Math.max(1, effectiveSampleSize(fit.n, lag1) - 2);
  const se = (error / Math.sqrt(fit.squares)) * Math.sqrt((fit.n - 2) / free);
  const scale = 10 * perYear;
  const reach = tQuantile(0.975, free) * se * scale;
  const p = se > 0 ? 2 * (1 - tCDF(Math.abs(fit.slope / se), free)) : fit.slope === 0 ? 1 : 0;
  return { perDecade: fit.slope * scale, low: fit.slope * scale - reach, high: fit.slope * scale + reach, p };
}

/** Slopes between all years of the same calendar month. */
function seasonalSlopes(values: number[]): Float64Array {
  const years = values.length / 12;
  const out = new Float64Array((12 * years * (years - 1)) / 2);
  let n = 0;
  for (let m = 0; m < 12; m++) {
    for (let a = m; a < values.length; a += 12) {
      if (!Number.isFinite(values[a])) continue;
      for (let b = a + 12; b < values.length; b += 12) if (Number.isFinite(values[b])) out[n++] = ((values[b] - values[a]) * 12) / (b - a);
    }
  }
  return out.subarray(0, n);
}

const rankValue = (sorted: Float64Array, rank: number) => {
  const r = Math.max(0, Math.min(sorted.length - 1, rank));
  const low = Math.floor(r);
  return sorted[low] + (r - low) * ((sorted[low + 1] ?? sorted[low]) - sorted[low]);
};

/** Median without sorting everything (Hoare's selection). Reorders the values. */
export function medianOf(v: Float64Array): number {
  const k = v.length >> 1;
  let [low, high] = [0, v.length - 1];
  while (low < high) {
    const pivot = v[(low + high) >> 1];
    let [i, j] = [low, high];
    while (i <= j) {
      while (v[i] < pivot) i++;
      while (v[j] > pivot) j--;
      if (i <= j) { const t = v[i]; v[i++] = v[j]; v[j--] = t; }
    }
    if (k <= j) high = j;
    else if (k >= i) low = i;
    else break;
  }
  if (v.length % 2) return v[k];
  let below = -Infinity;
  for (let i = 0; i < k; i++) if (v[i] > below) below = v[i];
  return (below + v[k]) / 2;
}

function seasonalKendall(values: number[]): Estimate {
  // Months outside the season have no values and are taken out, so that every remaining month counts.
  const used = Array.from({ length: 12 }, (_, m) => m).filter((m) => values.some((v, i) => i % 12 === m && Number.isFinite(v)));
  const test = seasonalMannKendall(values.filter((_, i) => used.includes(i % 12)), used.length, 'hirsch_slack');
  const slopes = seasonalSlopes(values).sort();
  const c = 1.96 * Math.sqrt(test.varS);
  const at = (rank: number) => rankValue(slopes, rank) * 10;
  return { perDecade: at((slopes.length - 1) / 2), low: at((slopes.length - c) / 2 - 1), high: at((slopes.length + c) / 2), p: test.pValue };
}

export function estimate(anomalies: number[], method: MethodId, monthsWanted: number): Estimate | null {
  if (method === 'monthly-ols') return olsTrend(anomalies, 12);
  if (method === 'monthly-kendall') return seasonalKendall(anomalies);
  const yearly = yearlyMeans(anomalies, monthsWanted);
  if (yearly.filter(Number.isFinite).length < 10) return null;
  if (method === 'yearly-ols') return olsTrend(yearly, 1);
  const t = yearlyTrend(yearly);
  return t && { perDecade: t.perDecade, low: t.range[0], high: t.range[1], p: t.p };
}

/** Only the slope, for the thousands of repeats of the joint test. */
function slopeOnly(anomalies: number[], yearly: number[], method: MethodId): number {
  if (method === 'monthly-ols') return leastSquares(anomalies).slope * 120;
  if (method === 'yearly-ols') return leastSquares(yearly).slope * 10;
  if (method === 'monthly-kendall') {
    return medianOf(seasonalSlopes(anomalies)) * 10;
  }
  const s = new Float64Array((yearly.length * (yearly.length - 1)) / 2);
  let n = 0;
  for (let a = 0; a < yearly.length; a++) for (let b = a + 1; b < yearly.length; b++) if (Number.isFinite(yearly[a]) && Number.isFinite(yearly[b])) s[n++] = (yearly[b] - yearly[a]) / (b - a);
  return medianOf(s.subarray(0, n)) * 10;
}

/** Value below which the given share of the weight lies. */
export function weightedQuantile(values: number[], weights: number[], q: number): number {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const total = weights.reduce((a, b) => a + b, 0);
  let sum = 0;
  for (let k = 0; k < order.length; k++) {
    sum += weights[order[k]] / total;
    if (Math.abs(sum - q) < 1e-9 && k + 1 < order.length) return (values[order[k]] + values[order[k + 1]]) / 2;
    if (sum > q) return values[order[k]];
  }
  return values[order[order.length - 1]];
}

/** First and last years, three and two years apart, that leave at least `least` years. */
export function periodsFor(grids: Grid[], least: number): { from: number; to: number }[] {
  const first = Math.min(...grids.map((g) => g.firstYear));
  const last = Math.min(...grids.map((g) => g.firstYear + g.years - 1));
  const out: { from: number; to: number }[] = [];
  for (let from = first; from + least - 1 <= last; from += STEP) for (const to of [last, last - 2, last - 4]) if (to - from + 1 >= least) out.push({ from, to });
  return out;
}

/** Weighted share of the variance explained by an additive model of the given choices. */
function explained(specs: Specification[], factors: Factor[]): number {
  const centre = specs.reduce((a, s) => a + s.weight * s.perDecade, 0) / specs.reduce((a, s) => a + s.weight, 0);
  const effects = factors.map(() => new Map<string | number, number>());
  const fitted = (s: Specification) => factors.reduce((a, f, k) => a + (effects[k].get(s[f]) ?? 0), centre);
  // Weighted least squares by backfitting: each choice in turn takes the mean of what the others leave.
  for (let round = 0; round < 200; round++) {
    let moved = 0;
    factors.forEach((f, k) => {
      const sums = new Map<string | number, [number, number]>();
      for (const s of specs) {
        const [a, w] = sums.get(s[f]) ?? [0, 0];
        sums.set(s[f], [a + s.weight * (s.perDecade - fitted(s)), w + s.weight]);
      }
      for (const [level, [a, w]] of sums) {
        effects[k].set(level, (effects[k].get(level) ?? 0) + a / w);
        moved = Math.max(moved, Math.abs(a / w));
      }
    });
    if (moved < 1e-9 * (1 + Math.abs(centre))) break;
  }
  const total = specs.reduce((a, s) => a + s.weight * (s.perDecade - centre) ** 2, 0);
  return total > 0 ? 1 - specs.reduce((a, s) => a + s.weight * (s.perDecade - fitted(s)) ** 2, 0) / total : 0;
}

/** Shapley shares: the mean gain of adding a choice to the model, over all orders of adding them. */
export function influenceOf(specs: Specification[]): { influence: { factor: Factor; share: number }[]; interplay: number } {
  const factors = (Object.keys(FACTORS) as Factor[]).filter((f) => new Set(specs.map((s) => s[f])).size > 1);
  const fit = Array.from({ length: 1 << factors.length }, (_, set) => (set === 0 ? 0 : explained(specs, factors.filter((_, k) => set & (1 << k)))));
  const factorial = (n: number): number => (n < 2 ? 1 : n * factorial(n - 1));
  const influence = factors.map((factor, k) => {
    let share = 0;
    for (let set = 0; set < fit.length; set++) {
      if (set & (1 << k)) continue;
      const size = set.toString(2).replaceAll('0', '').length;
      share += ((factorial(size) * factorial(factors.length - size - 1)) / factorial(factors.length)) * (fit[set | (1 << k)] - fit[set]);
    }
    return { factor, share: Math.max(0, share) };
  });
  return { influence: influence.sort((a, b) => b.share - a.share), interplay: Math.max(0, 1 - fit[fit.length - 1]) };
}

/**
 * Records without a trend that keep the persistence of each dataset and the likeness between datasets.
 *
 * The yearly residuals of a dataset follow an AR(1) process with its bias-corrected persistence. Its yearly
 * steps, and the months around each yearly mean, are drawn from the same random year in every dataset (a
 * residual bootstrap). The size of the steps varies from world to world as much as it is uncertain.
 */
export function nullWorlds(grids: Grid[], monthsWanted: number, random: () => number): () => number[][] {
  const first = Math.min(...grids.map((g) => g.firstYear));
  const span = Math.max(...grids.map((g) => g.firstYear + g.years)) - first;
  const parts = grids.map((g) => {
    const yearly = yearlyMeans(g.anomalies, monthsWanted);
    const fit = leastSquares(yearly);
    const { rho, degreesOfFreedom } = ar1Persistence(yearly);
    const rest = yearly.map((v, i) => v - fit.at(i));
    const steps = rest.map((r, i) => (i > 0 ? r - rho * rest[i - 1] : NaN));
    const known = steps.filter(Number.isFinite);
    // A line and the persistence were estimated from the same values, which makes the steps too small.
    const spread = Math.sqrt(known.reduce((a, s) => a + s * s, 0) / Math.max(1, known.length - 2));
    const within = g.anomalies.map((v, i) => v - yearly[Math.floor(i / 12)]);
    return { rho, free: degreesOfFreedom, steps, spread, within, anomalies: g.anomalies, offset: g.firstYear - first };
  });
  const shared = Array.from({ length: span }, (_, y) => y).filter((y) => parts.every((p) => Number.isFinite(p.steps[y - p.offset])));
  // Steps of the shared years, centred and with the spread of the whole record.
  const pools = parts.map((p) => {
    const v = shared.map((y) => p.steps[y - p.offset]);
    const m = mean(v);
    const sd = Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
    return v.map((x) => (sd > 0 ? ((x - m) / sd) * p.spread : 0));
  });
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return () => {
    const start = normal();
    const size = normal();
    const picks = Array.from({ length: span }, () => Math.floor(random() * shared.length));
    // Too few shared years to know how alike the datasets are: treat them as fully alike, the careful choice.
    const alike = shared.length < 10 ? picks.map(normal) : null;
    return parts.map((p, k) => {
      // Chi-squared by Wilson and Hilferty (1931).
      const chi = Math.max(0.05, (1 - 2 / (9 * p.free) + size * Math.sqrt(2 / (9 * p.free))) ** 3);
      const scale = 1 / Math.sqrt(chi);
      let level = (start * p.spread) / Math.sqrt(1 - p.rho ** 2);
      return p.steps.flatMap((_, y) => {
        const pick = picks[p.offset + y];
        level = p.rho * level + (alike ? alike[p.offset + y] * p.spread : pools[k][pick]);
        const from = alike ? y : shared[pick] - p.offset;
        return Array.from({ length: 12 }, (_, m) => {
          if (!Number.isFinite(p.anomalies[y * 12 + m])) return NaN;
          const w = p.within[from * 12 + m];
          return scale * (level + (Number.isFinite(w) ? w : 0));
        });
      });
    });
  };
}

export async function runMultiverse(
  all: DatasetSeries[],
  options: MultiverseOptions,
  draws = 499,
  progress: (done: number, total: number, message: string) => Promise<void> = async () => undefined,
): Promise<Multiverse> {
  const monthsWanted = SEASONS[options.season].months.length;
  const { leastYears, methods } = options;
  if (methods.length === 0) throw new Error('Choose at least one method.');
  const made = all.map((s) => ({ name: s.name, grid: toGrid(s, options.season) }));
  const newest = Math.max(...made.flatMap(({ grid }) => (grid ? [grid.firstYear + grid.years - 1] : [])));
  const excluded: string[] = [];
  const long = made.flatMap(({ name, grid }) => {
    if (!grid) { excluded.push(`${name} (no usable years)`); return []; }
    const last = grid.firstYear + grid.years - 1;
    const complete = yearlyMeans(grid.anomalies, monthsWanted).filter(Number.isFinite).length;
    if (last < newest - RECENT) { excluded.push(`${name} (ends in ${last})`); return []; }
    if (complete < leastYears) { excluded.push(`${name} (only ${complete} usable years)`); return []; }
    return [grid];
  });
  if (long.length === 0) throw new Error(`No dataset has ${leastYears} usable years here. ${excluded.join('; ')}.`);

  type Plan = { grid: number; from: number; to: number; method: MethodId };
  const plans: Plan[] = [];
  const found: Specification[] = [];
  const periods = periodsFor(long, leastYears);
  for (const [k, g] of long.entries()) {
    await progress(k, long.length, `Analysing ${g.name}...`);
    for (const { from, to } of periods) {
      if (from < g.firstYear || to > g.firstYear + g.years - 1) continue;
      const part = g.anomalies.slice((from - g.firstYear) * 12, (to - g.firstYear + 1) * 12);
      // At least 80% of the years, or the period is not what it says.
      if (yearlyMeans(part, monthsWanted).filter(Number.isFinite).length < 0.8 * (to - from + 1)) continue;
      for (const method of methods) {
        const e = estimate(part, method, monthsWanted);
        if (!e || !Number.isFinite(e.perDecade)) continue;
        plans.push({ grid: k, from, to, method });
        found.push({ ...e, dataset: g.name, from, to, method, weight: 1 });
      }
    }
  }
  for (const g of long) if (!found.some((s) => s.dataset === g.name)) excluded.push(`${g.name} (too many missing years in every period)`);
  if (found.length === 0) throw new Error('No period is long enough. Choose a shorter minimum length.');
  const names = [...new Set(found.map((s) => s.dataset))];
  for (const s of found) s.weight = 1 / names.length / found.filter((o) => o.dataset === s.dataset).length;

  const weights = found.map((s) => s.weight);
  const estimates = found.map((s) => s.perDecade);
  const median = weightedQuantile(estimates, weights, 0.5);
  const next = nullWorlds(long, monthsWanted, seeded(20260101));
  let beyond = 0;
  for (let i = 0; i < draws; i++) {
    if (i % 10 === 0) await progress(i, draws, 'Testing all analyses together...');
    const worlds = next();
    const yearly = worlds.map((w) => yearlyMeans(w, monthsWanted));
    const slopes = plans.map(({ grid, from, to, method }) => {
      const [a, b] = [from - long[grid].firstYear, to - long[grid].firstYear + 1];
      return slopeOnly(method.startsWith('monthly') ? worlds[grid].slice(a * 12, b * 12) : [], yearly[grid].slice(a, b), method);
    });
    if (Math.abs(weightedQuantile(slopes, weights, 0.5)) >= Math.abs(median)) beyond++;
  }
  const joint = (beyond + 1) / (draws + 1);

  const share = (specs: Specification[], test: (s: Specification) => boolean) =>
    specs.reduce((a, s) => a + (test(s) ? s.weight : 0), 0) / specs.reduce((a, s) => a + s.weight, 0);
  const rises = (s: Specification) => s.p < 0.05 && s.perDecade > 0;
  const falls = (s: Specification) => s.p < 0.05 && s.perDecade < 0;
  const levels = (Object.keys(FACTORS) as Factor[]).flatMap((factor) =>
    [...new Set(found.map((s) => s[factor]))].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : 0)).map((level): LevelSummary => {
      const part = found.filter((s) => s[factor] === level);
      return {
        factor, level: factor === 'method' ? METHODS[level as MethodId].name : String(level), count: part.length,
        median: weightedQuantile(part.map((s) => s.perDecade), part.map((s) => s.weight), 0.5), rising: share(part, rises), falling: share(part, falls),
      };
    }));
  const positive = share(found, (s) => s.perDecade > 0);
  const [rising, falling] = [share(found, rises), share(found, falls)];
  const [same, clear, against] = median > 0 ? [positive, rising, falling] : [1 - positive, falling, rising];
  const verdict: MultiverseVerdict =
    joint >= 0.05 ? 'none' : same >= 0.95 && clear >= 0.8 ? 'robust' : same >= 0.9 && against === 0 ? 'mostly' : 'depends';
  return {
    specs: found.sort((a, b) => a.perDecade - b.perDecade),
    median, spread: [weightedQuantile(estimates, weights, 0.025), weightedQuantile(estimates, weights, 0.975)],
    positive, rising, falling, levels, ...influenceOf(found), joint, draws, verdict, excluded, options,
  };
}
