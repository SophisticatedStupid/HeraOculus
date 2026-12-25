/**
 * Directed links with time lags between several series: PCMCI with partial correlation
 * (Runge et al. 2019, Sci. Adv. 5, eaau4996), next to the classic Granger test of each pair alone.
 *
 * 1. PC1: for every series, drop past values of any series that explain nothing beyond stronger ones.
 * 2. MCI: test every link given the remaining past of both ends, so that memory and shared drivers do not count.
 *
 * All tests read one covariance matrix of the lagged series, which gives the same numbers as least squares.
 */
import { benjaminiHochberg, fCDF, normalQuantile, tPValue } from '../statistics';

export interface CausalSeries {
  name: string;
  /** One slot per step on a regular grid; missing values are NaN. */
  values: number[];
  /** Large-scale drivers, such as El Niño, which one place cannot cause. */
  global?: boolean;
}
export interface CausalLink {
  from: number;
  to: number;
  /** Steps by which the cause comes first. 0 means the same step: the data cannot tell the direction. */
  lag: number;
  /** Partial correlation of the link, given the past of both ends. */
  strength: number;
  range: [number, number];
  p: number;
  /** After Benjamini-Hochberg correction over all links between different series. */
  pAdjusted: number;
  /** Strength in the first and the second half of the record. */
  halves: [number, number];
  /** The same direction and p < 0.05 in both halves alone. */
  steady: boolean;
}
export interface PairTest { from: number; to: number; f: number; p: number; pAdjusted: number }
export interface CausalResult {
  names: string[];
  maxLag: number;
  /** Steps that could be used: they have every series and its past. */
  n: number;
  links: CausalLink[];
  /** Memory: partial correlation of each series with its own previous step. */
  memory: number[];
  pairs: PairTest[];
  /** Pairs of series that are nearly the same quantity. */
  twins: [number, number, number][];
}

const PC_ALPHA = 0.2;
const LEAST_STEPS = 60;

/** Normal scores of the ranks, so that a few extreme months do not decide the result. */
export function normalScores(values: number[]): number[] {
  const order = values.flatMap((v, i) => (Number.isFinite(v) ? [i] : [])).sort((a, b) => values[a] - values[b]);
  const out = values.map(() => NaN);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const score = normalQuantile(((i + j) / 2 + 0.5) / order.length);
    for (; i <= j; i++) out[order[i]] = score;
  }
  return out;
}

/** Removes the mean and the size of the swings of each calendar step, then the straight-line trend. */
export function prepare(values: number[], period: number): number[] {
  const all = values.filter(Number.isFinite);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const spread = (v: number[], m: number) => Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1));
  let out = values;
  if (period > 1) {
    const slots = Array.from({ length: period }, (_, s) => {
      const v = values.filter((x, i) => i % period === s && Number.isFinite(x));
      const m = v.length ? mean(v) : NaN;
      return { m, sd: v.length > 2 ? spread(v, m) : NaN };
    });
    const typical = mean(slots.map((s) => s.sd).filter(Number.isFinite));
    // Months that hardly vary, such as a rainless winter, are not blown up.
    out = values.map((v, i) => { const { m, sd } = slots[i % period]; return (v - m) / Math.max(Number.isFinite(sd) ? sd : typical, typical * 0.2); });
  }
  const at = out.flatMap((v, i) => (Number.isFinite(v) ? [i] : []));
  if (all.length < 3) return out;
  const [mt, my] = [mean(at), mean(at.map((i) => out[i]))];
  const slope = at.reduce((a, i) => a + (i - mt) * (out[i] - my), 0) / at.reduce((a, i) => a + (i - mt) ** 2, 0);
  return out.map((v, i) => v - my - slope * (i - mt));
}

/** Covariances of every series at lags 0 to 2 * maxLag over the given steps. */
class Lagged {
  readonly cov: Float64Array;
  readonly size: number;
  constructor(readonly series: number[][], readonly lags: number, readonly steps: number[]) {
    this.size = series.length * (lags + 1);
    this.cov = new Float64Array(this.size * this.size);
    const columns = Array.from({ length: this.size }, (_, c) => {
      const v = series[Math.floor(c / (lags + 1))];
      const x = Float64Array.from(steps, (t) => v[t - (c % (lags + 1))]);
      const m = x.reduce((a, b) => a + b, 0) / x.length;
      const sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0));
      return x.map((y) => (sd > 0 ? (y - m) / sd : 0));
    });
    for (let a = 0; a < this.size; a++) for (let b = a; b < this.size; b++) {
      let sum = 0;
      for (let k = 0; k < steps.length; k++) sum += columns[a][k] * columns[b][k];
      this.cov[a * this.size + b] = this.cov[b * this.size + a] = sum;
    }
  }
  at = (series: number, lag: number) => series * (this.lags + 1) + lag;
  /** Covariances of `targets` after regression on `given`; null when `given` contains copies. */
  residual(targets: number[], given: number[]): number[][] | null {
    const { cov, size } = this;
    const k = given.length;
    const L = Array.from({ length: k }, () => new Float64Array(k));
    for (let i = 0; i < k; i++) for (let j = 0; j <= i; j++) {
      let sum = cov[given[i] * size + given[j]];
      for (let m = 0; m < j; m++) sum -= L[i][m] * L[j][m];
      if (i === j) { if (sum < 1e-9) return null; L[i][i] = Math.sqrt(sum); } else L[i][j] = sum / L[j][j];
    }
    const half = targets.map((t) => {
      const z = new Float64Array(k);
      for (let i = 0; i < k; i++) {
        let sum = cov[given[i] * size + t];
        for (let m = 0; m < i; m++) sum -= L[i][m] * z[m];
        z[i] = sum / L[i][i];
      }
      return z;
    });
    return targets.map((a, i) => targets.map((b, j) => cov[a * size + b] - half[i].reduce((s, v, m) => s + v * half[j][m], 0)));
  }
  partial(x: number, y: number, given: number[]): { r: number; p: number; free: number } {
    const free = this.steps.length - given.length - 2;
    const s = this.residual([x, y], given);
    if (!s || free < 1 || s[0][0] < 1e-9 || s[1][1] < 1e-9) return { r: 0, p: 1, free };
    const r = Math.max(-1, Math.min(1, s[0][1] / Math.sqrt(s[0][0] * s[1][1])));
    return { r, p: Math.abs(r) >= 1 ? 0 : tPValue(r * Math.sqrt(free / (1 - r * r)), free), free };
  }
}

type Parent = { from: number; lag: number };

/** PC1 of Runge et al. (2019): candidates in order of strength, each tested given the strongest others. */
function parentsOf(data: Lagged, to: number, sources: number[], maxLag: number): Parent[] {
  let kept = sources.flatMap((from) => Array.from({ length: maxLag }, (_, k) => ({ from, lag: k + 1, weakest: Infinity })));
  for (let size = 0; kept.length - 1 >= size; size++) {
    const passed = kept.filter((c) => {
      const given = kept.filter((o) => o !== c).slice(0, size).map((o) => data.at(o.from, o.lag));
      const { r, p } = data.partial(data.at(c.from, c.lag), data.at(to, 0), given);
      c.weakest = Math.min(c.weakest, Math.abs(r));
      return p <= PC_ALPHA;
    });
    kept = passed.sort((a, b) => b.weakest - a.weakest);
  }
  return kept.map(({ from, lag }) => ({ from, lag }));
}

function usableSteps(series: number[][], back: number): number[] {
  const whole = series[0].map((_, t) => series.every((v) => Number.isFinite(v[t])));
  const steps: number[] = [];
  let run = 0;
  whole.forEach((ok, t) => { run = ok ? run + 1 : 0; if (run > back) steps.push(t); });
  return steps;
}

/** Links between prepared series (see `prepare`). */
export function findLinks(input: CausalSeries[], maxLag: number): CausalResult {
  const names = input.map((s) => s.name);
  const series = input.map((s) => s.values);
  const flat = input.filter((s) => { const v = s.values.filter(Number.isFinite); return v.length === 0 || v.every((x) => Math.abs(x - v[0]) < 1e-12); });
  if (flat.length) throw new Error(`${flat.map((s) => s.name).join(', ')} never changes here, so it can have no links. Take it out.`);
  if (input.length < 2) throw new Error('Choose at least two series.');
  const steps = usableSteps(series, 2 * maxLag);
  if (steps.length < LEAST_STEPS) throw new Error(`Only ${steps.length} steps have every series and its past; at least ${LEAST_STEPS} are needed. Take out the series with the shortest record, or choose fewer lags.`);
  const data = new Lagged(series, 2 * maxLag, steps);
  const middle = Math.floor(steps.length / 2);
  const parts = [steps.slice(0, middle), steps.slice(middle)].map((s) => new Lagged(series, 2 * maxLag, s));
  // One place cannot drive El Niño, so such links are not even tested.
  const possible = (from: number, to: number) => !(input[to].global && !input[from].global);
  const every = names.map((_, i) => i);
  const parents = every.map((to) => parentsOf(data, to, every.filter((from) => possible(from, to)), maxLag));

  const test = (from: number, to: number, lag: number) => {
    const given = new Set([
      ...parents[to].filter((p) => !(p.from === from && p.lag === lag)).map((p) => data.at(p.from, p.lag)),
      ...parents[from].map((p) => data.at(p.from, p.lag + lag)),
    ]);
    const [x, y] = [data.at(from, lag), data.at(to, 0)];
    given.delete(x);
    return { all: data.partial(x, y, [...given]), parts: parts.map((d) => d.partial(x, y, [...given])) };
  };
  const links: CausalLink[] = [];
  for (const to of every) for (const from of every) {
    if (from === to || !possible(from, to)) continue;
    // Within one step a pair is tested once, and a large-scale driver is written first.
    for (let lag = possible(to, from) && from > to ? 1 : 0; lag <= maxLag; lag++) {
      const { all, parts: [a, b] } = test(from, to, lag);
      const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, all.r)));
      const half = normalQuantile(0.975) / Math.sqrt(Math.max(1, all.free - 1));
      links.push({
        from, to, lag, strength: all.r, range: [Math.tanh(z - half), Math.tanh(z + half)], p: all.p, pAdjusted: all.p,
        halves: [a.r, b.r], steady: a.p < 0.05 && b.p < 0.05 && Math.sign(a.r) === Math.sign(b.r),
      });
    }
  }
  const { adjusted } = benjaminiHochberg(links.map((l) => l.p));
  links.forEach((l, i) => { l.pAdjusted = adjusted[i]; });

  const pairs: PairTest[] = [];
  for (const to of every) for (const from of every) {
    if (from === to || !possible(from, to)) continue;
    const own = Array.from({ length: maxLag }, (_, k) => data.at(to, k + 1));
    const both = [...own, ...Array.from({ length: maxLag }, (_, k) => data.at(from, k + 1))];
    const [small, large] = [data.residual([data.at(to, 0)], own), data.residual([data.at(to, 0)], both)];
    const free = steps.length - both.length - 1;
    const f = small && large ? Math.max(0, ((small[0][0] - large[0][0]) / maxLag) / (large[0][0] / free)) : 0;
    const p = 1 - fCDF(f, maxLag, free);
    pairs.push({ from, to, f, p, pAdjusted: p });
  }
  benjaminiHochberg(pairs.map((x) => x.p)).adjusted.forEach((p, i) => { pairs[i].pAdjusted = p; });

  const twins = every.flatMap((a) => every.slice(a + 1).flatMap((b): [number, number, number][] => {
    const r = data.cov[data.at(a, 0) * data.size + data.at(b, 0)];
    return Math.abs(r) > 0.95 ? [[a, b, r]] : [];
  }));
  return { names, maxLag, n: steps.length, links, memory: every.map((i) => test(i, i, 1).all.r), pairs, twins };
}
