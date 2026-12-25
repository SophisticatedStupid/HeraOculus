/**
 * How the odds of an extreme have moved with global warming.
 *
 * Yearly extremes follow a generalized extreme value (GEV) distribution whose
 * location shifts (temperature) or whose location and scale grow together
 * (rain) with the 4-year running mean of global temperature, as in the World
 * Weather Attribution protocol (Philip et al. 2020). This is the observational
 * half of that protocol. Without climate models it shows a link to global
 * warming, and does not by itself prove that people caused it.
 */
import { range, seeded } from './drought';

export type ExtremeKind = 'hot-day' | 'cold-night' | 'wet-day' | 'wet-5-days';

export const EXTREMES: Record<ExtremeKind, { name: string; unit: string; model: 'shift' | 'scale' }> = {
  'hot-day': { name: 'Hottest day of the year', unit: '°C', model: 'shift' },
  'cold-night': { name: 'Coldest night of the year', unit: '°C', model: 'shift' },
  'wet-day': { name: 'Wettest day of the year', unit: 'mm', model: 'scale' },
  'wet-5-days': { name: 'Wettest five days of the year', unit: 'mm', model: 'scale' },
};

/** [mu0, alpha, log(sigma0), xi]; xi > 0 is a heavy upper tail. */
type Parameters = [number, number, number, number];

function locationScale([mu0, alpha, logSigma]: Parameters, warming: number, model: 'shift' | 'scale') {
  if (model === 'shift') return { mu: mu0 + alpha * warming, sigma: Math.exp(logSigma) };
  const factor = Math.exp((alpha * warming) / mu0);
  return { mu: mu0 * factor, sigma: Math.exp(logSigma) * factor };
}

/** Probability that a year exceeds x. */
export function exceedance(p: Parameters, x: number, warming: number, model: 'shift' | 'scale'): number {
  const { mu, sigma } = locationScale(p, warming, model);
  const xi = p[3];
  const s = (x - mu) / sigma;
  if (Math.abs(xi) < 1e-6) return -Math.expm1(-Math.exp(-s));
  const t = 1 + xi * s;
  if (t <= 0) return xi > 0 ? 1 : 0;
  return -Math.expm1(-Math.pow(t, -1 / xi));
}

/** Value exceeded with probability q in a year. */
export function returnLevel(p: Parameters, q: number, warming: number, model: 'shift' | 'scale'): number {
  const { mu, sigma } = locationScale(p, warming, model);
  const y = -Math.log1p(-q);
  return Math.abs(p[3]) < 1e-6 ? mu - sigma * Math.log(y) : mu + (sigma / p[3]) * (Math.pow(y, -p[3]) - 1);
}

function negativeLogLikelihood(p: Parameters, x: number[], warming: number[], model: 'shift' | 'scale'): number {
  const xi = p[3];
  // Weak normal prior on the shape (SD 0.2, as World Weather Attribution uses); 45 years alone barely constrain it.
  let total = (xi * xi) / (2 * 0.04);
  for (let i = 0; i < x.length; i++) {
    const { mu, sigma } = locationScale(p, warming[i], model);
    const s = (x[i] - mu) / sigma;
    if (Math.abs(xi) < 1e-6) total += Math.log(sigma) + s + Math.exp(-s);
    else {
      const t = 1 + xi * s;
      if (t <= 0) return Infinity;
      total += Math.log(sigma) + (1 + 1 / xi) * Math.log(t) + Math.pow(t, -1 / xi);
    }
  }
  return total;
}

/** Nelder-Mead downhill simplex. */
export function minimize(f: (p: number[]) => number, start: number[], step: number[], iterations = 600): number[] {
  const n = start.length;
  let simplex = [start, ...start.map((_, i) => start.map((v, j) => (i === j ? v + step[j] : v)))].map((p) => ({ p, v: f(p) }));
  for (let k = 0; k < iterations; k++) {
    simplex.sort((a, b) => a.v - b.v);
    const [best, worst] = [simplex[0], simplex[n]];
    if (isFinite(worst.v) && Math.abs(worst.v - best.v) < 1e-9 * (1 + Math.abs(best.v))) break;
    const centre = start.map((_, j) => simplex.slice(0, n).reduce((s, x) => s + x.p[j], 0) / n);
    const move = (t: number) => {
      const p = centre.map((c, j) => c + t * (worst.p[j] - c));
      return { p, v: f(p) };
    };
    const reflected = move(-1);
    if (reflected.v < best.v) {
      const further = move(-2);
      simplex[n] = further.v < reflected.v ? further : reflected;
    } else if (reflected.v < simplex[n - 1].v) simplex[n] = reflected;
    else {
      const closer = move(reflected.v < worst.v ? -0.5 : 0.5);
      if (closer.v < Math.min(worst.v, reflected.v)) simplex[n] = closer;
      else simplex = simplex.map((x, i) => (i === 0 ? x : ((p) => ({ p, v: f(p) }))(x.p.map((v, j) => best.p[j] + 0.5 * (v - best.p[j])))));
    }
  }
  return simplex.sort((a, b) => a.v - b.v)[0].p;
}

export function fitGevWithWarming(x: number[], warming: number[], model: 'shift' | 'scale', start?: Parameters): Parameters {
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const sd = Math.sqrt(x.reduce((s, v) => s + (v - mean) ** 2, 0) / (x.length - 1));
  if (!(sd > 0)) throw new Error('All yearly extremes are equal, so nothing can be fitted.');
  const sigma = sd * 0.78;
  const first = start ?? [mean - 0.577 * sigma, 0, Math.log(sigma), -0.05];
  const f = (p: number[]) => (model === 'scale' && p[0] <= 0 ? Infinity : negativeLogLikelihood(p as Parameters, x, warming, model));
  const fitted = minimize(f, first, [sigma / 2, sigma / 2, 0.2, 0.1]);
  // A second start from the first answer escapes a simplex that collapsed early.
  return minimize(f, fitted, [sigma / 4, sigma / 4, 0.1, 0.05]) as Parameters;
}

export interface Estimate {
  value: number;
  range: [number, number];
}

export interface AttributionResult {
  kind: ExtremeKind;
  years: number[];
  extremes: number[];
  warming: number[];
  event: { year: number; value: number };
  warmingNow: number;
  /** °C of global warming between the two climates compared. */
  difference: number;
  returnPeriodNow: Estimate;
  returnPeriodThen: Estimate;
  /** How many times as likely the event is now. */
  ratio: Estimate;
  /** Change in how extreme an equally rare event is: °C, or percent for rain. */
  intensity: Estimate;
  curves: { probability: number; now: number; nowRange: [number, number]; then: number }[];
}

export interface Global {
  source: string;
  downloadedAt: string;
  years: number[];
  /** °C relative to 1850-1900 or the base the source uses; only differences matter. */
  values: number[];
}

/** 4-year mean ending in each year, which damps El Niño years. */
export function smoothedWarming(global: Global, year: number): number {
  const v = [0, 1, 2, 3].map((k) => global.values[global.years.indexOf(year - k)] ?? NaN).filter(isFinite);
  return v.length >= 3 ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

const clampedInverse = (p: number) => (p > 0 ? 1 / p : Infinity);

export function attribute(
  kind: ExtremeKind,
  years: number[],
  extremes: number[],
  global: Global,
  event: { year: number; value: number },
  options: { compareWith: number; draws?: number }
): AttributionResult {
  const { model } = EXTREMES[kind];
  // Coldest nights are minima: the largest of the negated values.
  const sign = kind === 'cold-night' ? -1 : 1;
  const lastKnown = global.years[global.years.length - 1];
  const known = years.map((y) => smoothedWarming(global, Math.min(y, lastKnown)));
  const keep = years.flatMap((_, i) => (isFinite(extremes[i]) && isFinite(known[i]) ? [i] : []));
  if (keep.length < 30) throw new Error('At least 30 years of data are needed for this analysis.');
  const warmingNow = smoothedWarming(global, Math.min(event.year, lastKnown));
  const g = keep.map((i) => known[i] - warmingNow); // zero in the climate of the event
  const x = keep.map((i) => sign * extremes[i]);
  const then = options.compareWith - warmingNow;

  const summarize = (p: Parameters) => {
    const value = sign * event.value;
    const pNow = exceedance(p, value, 0, model);
    const pThen = exceedance(p, value, then, model);
    const q = Math.max(1e-6, Math.min(0.999, pNow));
    const a = returnLevel(p, q, 0, model);
    const b = returnLevel(p, q, then, model);
    return {
      pNow, pThen,
      ratio: pThen > 0 ? pNow / pThen : pNow > 0 ? Infinity : NaN,
      intensity: model === 'shift' ? sign * (a - b) : (100 * (a - b)) / b,
      level: (probability: number) => sign * returnLevel(p, probability, 0, model),
    };
  };
  const fit = fitGevWithWarming(x, g, model);
  const best = summarize(fit);
  const random = seeded(17);
  const draws = Array.from({ length: options.draws ?? 400 }, () => {
    const pick = x.map(() => Math.floor(random() * x.length));
    try {
      return summarize(fitGevWithWarming(pick.map((i) => x[i]), pick.map((i) => g[i]), model, fit));
    } catch {
      return null;
    }
  }).filter((d) => d !== null);
  // Infinite ratios are kept, at the top of the ordering, and reported as "no upper limit".
  const quantiles = (v: number[]): [number, number] => {
    const s = v.filter((a) => !isNaN(a)).sort((a, b) => a - b);
    return [s[Math.floor(0.025 * (s.length - 1))], s[Math.ceil(0.975 * (s.length - 1))]];
  };
  const probabilities = [0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005];
  return {
    kind,
    years: keep.map((i) => years[i]),
    extremes: keep.map((i) => extremes[i]),
    warming: keep.map((i) => known[i]),
    event,
    warmingNow,
    difference: warmingNow - options.compareWith,
    returnPeriodNow: { value: clampedInverse(best.pNow), range: quantiles(draws.map((d) => clampedInverse(d.pNow))) },
    returnPeriodThen: { value: clampedInverse(best.pThen), range: quantiles(draws.map((d) => clampedInverse(d.pThen))) },
    ratio: { value: best.ratio, range: quantiles(draws.map((d) => d.ratio)) },
    intensity: { value: best.intensity, range: range(draws.map((d) => d.intensity), 0.025, 0.975) },
    curves: probabilities.map((q) => ({
      probability: q,
      now: best.level(q),
      nowRange: range(draws.map((d) => d.level(q)), 0.025, 0.975),
      then: sign * returnLevel(fit, q, then, model),
    })),
  };
}
