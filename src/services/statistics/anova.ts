// src/services/statistics/anova.ts
// One-way ANOVA engine (UI-free). Pure TypeScript, no new dependencies.

import { 
  normalCdf, 
  tPValue,
  incompleteBeta 
} from './distributions';

export interface AnovaGroup {
  label: string;
  values: number[];
}

export interface AnovaInput {
  response: number[];
  group: string[];
  /**
   * Optional array preserving the original observation order (e.g. temporal index).
   * Required for Durbin-Watson and lag-1 autocorrelation to be valid. If omitted,
   * residuals are computed group-by-group in arbitrary order, making temporal
   * autocorrelation diagnostics meaningless; they are reported as null.
   */
  observationOrder?: number[];
}

export interface OneWayAnovaResult {
  k: number;
  N: number;
  nDropped: number[];
  groupSizes: number[];
  table: {
    source: string;
    ss: number;
    df: number;
    ms: number;
    F: number | null;
    p: number | null;
  }[];
  effectSizes: { eta2: number; omega2: number; omega2Headline: number; cohensF: number };
  assumptions: {
    brownForsythe: { F: number; p: number; df1: number; df2: number } | null;
    bartlett: { T: number; p: number } | null;
    shapiroWilk: { W: number; p: number; n: number; verdict: 'no_evidence_against' | 'evidence_against' } | null;
    durbinWatson: number | null;
    lag1Autocorr: number | null;
    warning: string | null;
    equalVariancesAssumed: boolean;
  };
  welch: { F: number; df1: number; df2: number; p: number } | null;
  kruskal: { H: number; df: number; p: number; epsilon2: number } | null;
  posthoc: {
    pair: [string, string];
    meanDiff: number;
    ciLow: number;
    ciHigh: number;
    p: number;
    method: 'tukey' | 'games-howell';
    df: number;
    se: number;
    criticalValue: number;
  }[];
  error: string | null;
}

// ---- Special functions ----

function logGamma(x: number): number {
  // Lanczos approximation
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 1; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function fSurvival(x: number, d1: number, d2: number): number {
  // P(F >= x) = I_{d2/(d2+d1*x)}(d2/2, d1/2)
  if (x <= 0) return 1;
  const z = d2 / (d2 + d1 * x);
  return incompleteBeta(d2 / 2, d1 / 2, z);
}

export function chiSquareSurvival(x: number, df: number): number {
  // regularized upper incomplete gamma
  if (x <= 0) return 1;
  // use series/CF via incomplete gamma
  const a = df / 2;
  const xh = x / 2;
  // lower incomplete gamma P(a, xh) via series
  let sum = 1 / a;
  let term = 1 / a;
  for (let i = 1; i < 200; i++) {
    term *= xh / (a + i);
    sum += term;
    if (Math.abs(term) < 1e-15 * Math.abs(sum)) break;
  }
  const lower = Math.exp(-xh + a * Math.log(xh) - logGamma(a)) * sum;
  return 1 - lower;
}

/** Gauss-Legendre nodes and weights on [-1, 1]. */
function gaussLegendre(n: number): { x: number[]; w: number[] } {
  const x: number[] = [];
  const w: number[] = [];
  for (let i = 1; i <= n; i++) {
    let z = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let dp = 1;
    for (let iter = 0; iter < 100; iter++) {
      let p0 = 1;
      let p1 = z;
      for (let j = 2; j <= n; j++) [p0, p1] = [p1, ((2 * j - 1) * z * p1 - (j - 1) * p0) / j];
      dp = (n * (z * p1 - p0)) / (z * z - 1);
      const step = p1 / dp;
      z -= step;
      if (Math.abs(step) < 1e-15) break;
    }
    x.push(z);
    w.push(2 / ((1 - z * z) * dp * dp));
  }
  return { x, w };
}
const GL = gaussLegendre(64);
const NORMAL_PDF_SCALE = 1 / Math.sqrt(2 * Math.PI);

/** P(range of k independent standard normals <= w). */
function normalRangeCdf(w: number, k: number): number {
  if (w <= 0) return 0;
  // k * integral of phi(z) [Phi(z) - Phi(z - w)]^(k-1) dz
  const lo = -8;
  const hi = 8;
  let sum = 0;
  for (let i = 0; i < GL.x.length; i++) {
    const z = 0.5 * (hi - lo) * GL.x[i] + 0.5 * (hi + lo);
    sum += GL.w[i] * Math.exp(-0.5 * z * z) * Math.pow(Math.max(0, normalCdf(z) - normalCdf(z - w)), k - 1);
  }
  return Math.min(1, 0.5 * (hi - lo) * k * NORMAL_PDF_SCALE * sum);
}

/**
 * Studentized range survival function P(Q > q) for k groups and df degrees of
 * freedom. k = 2 is exact through Student's t. Otherwise the definition is
 * integrated numerically: Q = R / S, where R is the range of k standard normals
 * and S = sqrt(chi2_df / df) is independent of R.
 */
export function ptukey(q: number, k: number, df: number): number {
  if (q <= 0) return 1;
  if (!Number.isFinite(q) || Number.isNaN(df) || k < 2) return 1;
  const dfe = Math.max(df, 1);
  if (k === 2 && Number.isFinite(dfe)) return Math.max(0, Math.min(1, tPValue(q / Math.SQRT2, dfe)));
  if (dfe > 25000) return Math.max(0, 1 - normalRangeCdf(q, k));

  // Density of S on the log scale, integrated where it is not negligible.
  const logNorm = (dfe / 2) * Math.log(dfe / 2) - logGamma(dfe / 2) + Math.LN2;
  const sd = 1 / Math.sqrt(2 * dfe);
  const lo = Math.max(0, 1 - 9 * sd);
  const hi = 1 + 9 * sd;
  let survival = 0;
  for (let i = 0; i < GL.x.length; i++) {
    const s = 0.5 * (hi - lo) * GL.x[i] + 0.5 * (hi + lo);
    const density = Math.exp(logNorm + (dfe - 1) * Math.log(s) - (dfe * s * s) / 2);
    survival += GL.w[i] * density * (1 - normalRangeCdf(q * s, k));
  }
  return Math.max(0, Math.min(1, 0.5 * (hi - lo) * survival));
}

/**
 * Quantile function (inverse survival function) for studentized range.
 * Returns q such that P(Q > q) = p, i.e., the critical value for a test
 * with significance level p. Uses bisection on the validated ptukey() survival.
 */
export function qtukey(p: number, k: number, df: number): number {
  if (!Number.isFinite(p) || p <= 0) return Infinity;
  if (p >= 1) return 0;
  if (k < 2 || !Number.isFinite(df)) return 0;
  
  const dfe = Math.max(df, 1);
  const ke = k;
  
  // ptukey is decreasing in q (survival function).
  // Find hi such that ptukey(hi) < p.
  let lo = 0;
  let hi = 2;
  while (ptukey(hi, ke, dfe) > p && hi < 200) {
    hi *= 2;
  }
  
  // Bisection: find q where ptukey(q) = p (decreasing function)
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (ptukey(mid, ke, dfe) > p) {
      lo = mid; // survival too high -> q too small -> move lo up
    } else {
      hi = mid; // survival too low -> q too large -> move hi down
    }
    if (hi - lo < 1e-8) break;
  }
  
  return (lo + hi) / 2;
}

/**
 * Games-Howell post-hoc test for unequal variances and/or unequal sample sizes.
 * 
 * This is the recommended procedure when Brown-Forsythe or Bartlett
 * tests reject equal variances, or when sample sizes are unequal.
 * 
 * Test statistic: t = (mean_i - mean_j) / sqrt(s_i^2/n_i + s_j^2/n_j)
 * Degrees of freedom: Welch-Satterthwaite approximation
 * df = (s_i^2/n_i + s_j^2/n_j)^2 / ( (s_i^2/n_i)^2/(n_i-1) + (s_j^2/n_j)^2/(n_j-1) )
 * 
 * p-value: studentized range with q = sqrt(2) * |t|, k groups and Welch df, which
 *          is what controls the family-wise error rate over all pairs
 * CI: meanDiff ± (q_crit / sqrt(2)) * se
 */
interface GamesHowellPair {
  pair: [string, string];
  meanDiff: number;
  ciLow: number;
  ciHigh: number;
  p: number;
  method: 'games-howell';
  df: number;
  se: number;
  criticalValue: number;
}

function runGamesHowell(
  groupLabels: string[],
  groupValues: number[][],
  groupMeans: number[],
  alpha: number
): GamesHowellPair[] {
  const results: GamesHowellPair[] = [];
  const k = groupLabels.length;
  
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const n1 = groupValues[i].length;
      const n2 = groupValues[j].length;
      
      // Sample variances
      let s1sq = 0, s2sq = 0;
      const m1 = groupMeans[i];
      const m2 = groupMeans[j];
      
      for (const v of groupValues[i]) s1sq += (v - m1) ** 2;
      for (const v of groupValues[j]) s2sq += (v - m2) ** 2;
      
      s1sq = n1 > 1 ? s1sq / (n1 - 1) : 0;
      s2sq = n2 > 1 ? s2sq / (n2 - 1) : 0;
      
      // Standard error
      const se = Math.sqrt(s1sq / n1 + s2sq / n2);
      
      if (se === 0) {
        // No variance in either group
        results.push({
          pair: [groupLabels[i], groupLabels[j]],
          meanDiff: m1 - m2,
          ciLow: 0,
          ciHigh: 0,
          p: 1,
          method: 'games-howell',
          df: Infinity,
          se: 0,
          criticalValue: 0,
        });
        continue;
      }
      
      // Welch-Satterthwaite degrees of freedom
      const v1 = s1sq / n1;
      const v2 = s2sq / n2;
      const df = (v1 + v2) ** 2 / (
        (n1 > 1 ? v1 ** 2 / (n1 - 1) : 0) + (n2 > 1 ? v2 ** 2 / (n2 - 1) : 0)
      );
      
      // t-statistic
      const tstat = Math.abs(m1 - m2) / se;
      
      const p = ptukey(tstat * Math.SQRT2, k, df);
      
      // Critical value for confidence interval
      const tcrit = qtukey(alpha, k, df) / Math.SQRT2;
      
      results.push({
        pair: [groupLabels[i], groupLabels[j]],
        meanDiff: m1 - m2,
        ciLow: (m1 - m2) - tcrit * se,
        ciHigh: (m1 - m2) + tcrit * se,
        p,
        method: 'games-howell',
        df,
        se,
        criticalValue: tcrit,
      });
    }
  }
  
  return results;
}

// ---- Helpers ----
function mean(arr: number[]): number {
  let s = 0, n = 0;
  for (const v of arr) { s += v; n++; }
  return s / n;
}
function median(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length;
  if (m === 0) return 0;
  if (m % 2 === 1) return s[(m - 1) / 2];
  return (s[m / 2 - 1] + s[m / 2]) / 2;
}

// ---- Main ANOVA ----
export function runOneWayAnova(data: AnovaInput, options?: { alpha?: number; preserveObservationOrder?: boolean }): OneWayAnovaResult {
  const alpha = options?.alpha ?? 0.05;
  const preserveOrder = options?.preserveObservationOrder === true && data.observationOrder && data.observationOrder.length === data.response.length;
  const groups = new Map<string, number[]>();
  const nDropped: number[] = [];
  // collect
  const labels = [...new Set(data.group)];
  for (const l of labels) groups.set(l, []);
  for (let i = 0; i < data.response.length; i++) {
    const v = data.response[i];
    const g = data.group[i];
    if (!groups.has(g)) groups.set(g, []);
    if (!isFinite(v)) {
      // drop
      continue;
    }
    groups.get(g)!.push(v);
  }
  // nDropped per group: original counts
  const originalCounts = new Map<string, number>();
  for (const g of data.group) originalCounts.set(g, (originalCounts.get(g) ?? 0) + 1);
  for (const [g, arr] of groups) {
    const orig = originalCounts.get(g) ?? arr.length;
    nDropped.push(orig - arr.length);
  }

  const groupLabels = [...groups.keys()];
  const k = groupLabels.length;
  const groupValues = groupLabels.map((g) => groups.get(g)!);
  const N = groupValues.reduce((s, a) => s + a.length, 0);

  if (k < 2) {
    return errorResult(k, N, nDropped, 'Need at least 2 groups.');
  }
  if (N <= k) {
    return errorResult(k, N, nDropped, 'Need N > k.');
  }
  for (const g of groupValues) {
    if (g.length === 0) return errorResult(k, N, nDropped, 'Empty group.');
  }

  // means
  const groupMeans = groupValues.map(mean);
  const grandMean = mean(groupValues.flat());

  // SSB, SSW using two-pass
  let SSB = 0;
  let SSW = 0;
  for (let i = 0; i < k; i++) {
    const g = groupValues[i];
    const gm = groupMeans[i];
    SSB += g.length * (gm - grandMean) ** 2;
    for (const v of g) SSW += (v - gm) ** 2;
  }
  const SST = SSB + SSW;
  const df1 = k - 1;
  const df2 = N - k;
  const MSB = SSB / df1;
  const MSW = SSW / df2;

  // degenerate: zero within-group variance in all groups
  if (SSW === 0) {
    return errorResult(k, N, nDropped, 'Zero within-group variance in all groups; F undefined.');
  }

  const F = MSB / MSW;
  const p = fSurvival(F, df1, df2);

  const eta2 = SSB / SST;
  const omega2 = (SSB - df1 * MSW) / (SST + MSW);
  const cohensF = Math.sqrt(eta2 / (1 - eta2));

  // Welch
  let welch: OneWayAnovaResult['welch'] = null;
  const allN1 = groupValues.some((g) => g.length < 2);
  if (!allN1) {
    const variances = groupValues.map((g) => {
      const m = mean(g);
      let s = 0;
      for (const v of g) s += (v - m) ** 2;
      return s / (g.length - 1);
    });
    const w = groupValues.map((g, i) => g.length / variances[i]);
    const W = w.reduce((a, b) => a + b, 0);
    const ybarW = w.reduce((s, wi, i) => s + wi * groupMeans[i], 0) / W;
    const num = w.reduce((s, wi, i) => s + wi * (groupMeans[i] - ybarW) ** 2, 0) / (k - 1);
    const sumTerm = w.reduce((s, wi, i) => s + (1 - wi / W) ** 2 / (groupValues[i].length - 1), 0);
    const denom = 1 + (2 * (k - 2) / (k * k - 1)) * sumTerm;
    const Fw = num / denom;
    const df2w = (k * k - 1) / (3 * sumTerm);
    welch = { F: Fw, df1: k - 1, df2: df2w, p: fSurvival(Fw, k - 1, df2w) };
  }

  // Kruskal-Wallis
  const allVals = groupValues.flat();
  const sortedAll = [...allVals].sort((a, b) => a - b);
  const ranks = allVals.map((v) => {
    // average rank
    let lo = 0, hi = sortedAll.length;
    // find positions
    let left = 0, right = 0;
    for (let i = 0; i < sortedAll.length; i++) {
      if (sortedAll[i] < v) left++;
      if (sortedAll[i] <= v) right++;
    }
    return (left + 1 + right) / 2;
  });
  let idx = 0;
  const groupRanks = groupValues.map((g) => {
    const r = ranks.slice(idx, idx + g.length);
    idx += g.length;
    return r;
  });
  const groupRankSums = groupRanks.map((r) => r.reduce((a, b) => a + b, 0));
  // tie correction
  const tieCounts = new Map<number, number>();
  for (const v of sortedAll) tieCounts.set(v, (tieCounts.get(v) ?? 0) + 1);
  let tieSum = 0;
  for (const [, c] of tieCounts) tieSum += c * c * c - c;
  const tieCorr = 1 - tieSum / (N * N * N - N);
  const H = (12 / (N * (N + 1))) * groupRankSums.reduce((s, R, i) => s + R * R / groupValues[i].length, 0) - 3 * (N + 1);
  const Hp = tieCorr > 0 ? H / tieCorr : H;
  const kruskal = { H: Hp, df: k - 1, p: chiSquareSurvival(Hp, k - 1), epsilon2: Hp / ((N * N - 1) / (N + 1)) };

  // Brown-Forsythe (Levene median)
  let bf: OneWayAnovaResult['assumptions']['brownForsythe'] = null;
  if (!allN1) {
    const zGroups = groupValues.map((g) => {
      const m = median(g);
      return g.map((v) => Math.abs(v - m));
    });
    // run ANOVA on z
    const zMeans = zGroups.map(mean);
    const zGrand = mean(zGroups.flat());
    let zSSB = 0, zSSW = 0;
    for (let i = 0; i < k; i++) {
      zSSB += zGroups[i].length * (zMeans[i] - zGrand) ** 2;
      for (const v of zGroups[i]) zSSW += (v - zMeans[i]) ** 2;
    }
    const zF = (zSSB / (k - 1)) / (zSSW / (N - k));
    bf = { F: zF, p: fSurvival(zF, k - 1, N - k), df1: k - 1, df2: N - k };
  }

  // Bartlett (secondary)
  let bartlett: OneWayAnovaResult['assumptions']['bartlett'] = null;
  if (!allN1) {
    const variances = groupValues.map((g) => {
      const m = mean(g);
      let s = 0;
      for (const v of g) s += (v - m) ** 2;
      return s / (g.length - 1);
    });
    const sp2 = groupValues.reduce((s, g, i) => s + (g.length - 1) * variances[i], 0) / (N - k);
    const num = (N - k) * Math.log(sp2) - groupValues.reduce((s, g, i) => s + (g.length - 1) * Math.log(variances[i]), 0);
    const denom = 1 + (1 / (3 * (k - 1))) * (groupValues.reduce((s, g) => s + 1 / (g.length - 1), 0) - 1 / (N - k));
    const T = num / denom;
    bartlett = { T, p: chiSquareSurvival(T, k - 1) };
  }

  // Shapiro-Wilk on residuals (Royston 1982 / 1995 approximation).
  // Returns null when the test cannot be computed so callers never receive a
  // fabricated W statistic or p-value.
  const residuals = groupValues.flatMap((g, i) => g.map((v) => v - groupMeans[i]));
  let shapiro: OneWayAnovaResult['assumptions']['shapiroWilk'] = null;
  if (residuals.length >= 3) {
    shapiro = shapiroWilkTest(residuals);
  }

  // Durbin-Watson on residuals (requires preserved observation ordering)
  let dw: number | null = null;
  let r1: number | null = null;
  let warning: string | null = null;
  if (preserveOrder) {
    if (residuals.length > 2) {
      let num = 0, den = 0;
      for (let i = 1; i < residuals.length; i++) num += (residuals[i] - residuals[i - 1]) ** 2;
      for (const r of residuals) den += r * r;
      dw = den > 0 ? num / den : 2.0;
      // lag-1 autocorrelation
      const m = mean(residuals);
      let c0 = 0, c1 = 0;
      for (let i = 0; i < residuals.length; i++) c0 += (residuals[i] - m) ** 2;
      for (let i = 1; i < residuals.length; i++) c1 += (residuals[i] - m) * (residuals[i - 1] - m);
      r1 = c0 > 0 ? c1 / c0 : 0;
    }
  }
  if (!preserveOrder) {
    warning = 'Observation ordering not available; Durbin-Watson and lag-1 autocorrelation are not valid temporal diagnostics.';
  } else if (r1 !== null && Math.abs(r1) > 0.3) {
    warning = 'Residuals show substantial lag-1 autocorrelation (r1=' + r1.toFixed(3) + '); ANOVA p-values may be too small for autocorrelated earth-science series.';
  } else if (preserveOrder && r1 === null) {
    warning = 'Lag-1 autocorrelation could not be computed (insufficient data after ordering constraints).';
  }

  // Decide post-hoc procedure: Tukey HSD if equal variances assumed,
  // Games-Howell if variances are unequal (per Brown-Forsythe / Bartlett).
  const useGamesHowell = bf !== null && bf.p < alpha;

  // Post-hoc Tukey (all pairs) - classical studentized range
  const posthoc: OneWayAnovaResult['posthoc'] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const d = groupMeans[i] - groupMeans[j];
      const se = Math.sqrt((MSW / 2) * (1 / groupValues[i].length + 1 / groupValues[j].length));
      const qstat = Math.abs(d) / se;
      const p = ptukey(qstat, k, df2);
      const qcrit = qtukey(alpha, k, df2);
      posthoc.push({
        pair: [groupLabels[i], groupLabels[j]],
        meanDiff: d,
        ciLow: d - qcrit * se,
        ciHigh: d + qcrit * se,
        p,
        method: 'tukey',
        df: df2,
        se,
        criticalValue: qcrit,
      });
    }
  }

  // If equal variances rejected, recompute with Games-Howell
  let finalPosthoc = posthoc;
  if (useGamesHowell) {
    finalPosthoc = runGamesHowell(groupLabels, groupValues, groupMeans, alpha);
  }

  return {
    k,
    N,
    nDropped,
    groupSizes: groupValues.map((g) => g.length),
    table: [
      { source: 'Between groups', ss: SSB, df: df1, ms: MSB, F, p },
      { source: 'Within groups', ss: SSW, df: df2, ms: MSW, F: null, p: null },
      { source: 'Total', ss: SST, df: N - 1, ms: SST / (N - 1), F: null, p: null },
    ],
    effectSizes: { eta2, omega2, omega2Headline: Math.max(0, omega2), cohensF },
    assumptions: {
      brownForsythe: bf,
      bartlett,
      shapiroWilk: shapiro,
      durbinWatson: dw,
      lag1Autocorr: r1,
      warning,
      equalVariancesAssumed: !useGamesHowell,
    },
    welch,
    kruskal,
    posthoc: finalPosthoc,
    error: null,
  };
}

function errorResult(k: number, N: number, nDropped: number[], msg: string): OneWayAnovaResult {
  return {
    k, N, nDropped,
    groupSizes: [],
    table: [],
    effectSizes: { eta2: NaN, omega2: NaN, omega2Headline: 0, cohensF: NaN },
    assumptions: { brownForsythe: null, bartlett: null, shapiroWilk: null, durbinWatson: null, lag1Autocorr: null, warning: null, equalVariancesAssumed: false },
    welch: null,
    kruskal: null,
    posthoc: [],
    error: msg,
  };
}

// ── Shapiro–Wilk normality test (Royston 1982 / 1995) ──────────────────
//
// W statistic:
//   W = [ sum_{i=1}^{floor(n/2)} a_{n-i+1} * (x_{(n-i+1)} - x_{(i)}) ]^2
//       / sum_{j=1}^{n} (x_j - xbar)^2
//
// Weights and p-value follow Royston (1995), algorithm AS R94, the algorithm
// used by R's shapiro.test and scipy.stats.shapiro. The weights start from
// Blom scores m_i = Phi^{-1}((i - 3/8) / (n + 1/4)); the one (n <= 5) or two
// (n > 5) most extreme are replaced by Royston's polynomial corrections.
// AS R94 is validated for 3 <= n <= 5000.
//
// Returns null when the test cannot be computed (fewer than 3 finite
// observations, or a constant / zero-variance sample), so callers never
// receive a fabricated W statistic or p-value.

/** Inverse standard normal CDF: Acklam's approximation (relative error < 1.2e-9). */
function normalQuantile(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p > 0.5) return -normalQuantile(1 - p);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1, 1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416, 1];
  const poly = (k: number[], t: number) => k.reduce((acc, v) => acc * t + v, 0);
  if (p < 0.02425) {
    const r = Math.sqrt(-2 * Math.log(p));
    return poly(c, r) / poly(d, r);
  }
  const r = p - 0.5;
  return (r * poly(a, r * r)) / poly(b, r * r);
}

/** AS R94 weights a_1..a_n: antisymmetric, unit norm, ascending. */
function shapiroWeights(n: number): number[] {
  if (n === 3) return [-Math.SQRT1_2, 0, Math.SQRT1_2];
  const m = Array.from({ length: n }, (_, i) => normalQuantile((i + 1 - 0.375) / (n + 0.25)));
  const ssm = m.reduce((s, v) => s + v * v, 0);
  const u = 1 / Math.sqrt(n);
  const poly = (k: number[]) => k.reduce((acc, v) => acc * u + v, 0);
  const a = new Array<number>(n).fill(0);
  const last = poly([-2.706056, 4.434685, -2.07119, -0.147981, 0.221157, 0]) + m[n - 1] / Math.sqrt(ssm);
  const fixed = n > 5 ? 2 : 1;
  let phi = (ssm - 2 * m[n - 1] ** 2) / (1 - 2 * last ** 2);
  a[n - 1] = last;
  if (fixed === 2) {
    const second = poly([-3.582633, 5.682633, -1.752461, -0.293762, 0.042981, 0]) + m[n - 2] / Math.sqrt(ssm);
    phi = (ssm - 2 * m[n - 1] ** 2 - 2 * m[n - 2] ** 2) / (1 - 2 * last ** 2 - 2 * second ** 2);
    a[n - 2] = second;
  }
  for (let i = fixed; i < n - fixed; i++) a[i] = m[i] / Math.sqrt(phi);
  for (let i = 0; i < fixed; i++) a[i] = -a[n - 1 - i];
  return a;
}

/** AS R94 upper-tail p-value for W. */
function shapiroPValue(W: number, n: number): number {
  if (W >= 1) return 1;
  if (n === 3) {
    const p = (6 / Math.PI) * (Math.asin(Math.sqrt(W)) - Math.asin(Math.sqrt(0.75)));
    return Math.max(0, Math.min(1, p));
  }
  let y = Math.log(1 - W);
  let mu: number;
  let sigma: number;
  if (n <= 11) {
    const gamma = 0.459 * n - 2.273;
    if (y >= gamma) return 0;
    y = -Math.log(gamma - y);
    mu = 0.544 - 0.39978 * n + 0.025054 * n ** 2 - 0.0006714 * n ** 3;
    sigma = Math.exp(1.3822 - 0.77857 * n + 0.062767 * n ** 2 - 0.0020322 * n ** 3);
  } else {
    const u = Math.log(n);
    mu = -1.5861 - 0.31082 * u - 0.083751 * u ** 2 + 0.0038915 * u ** 3;
    sigma = Math.exp(-0.4803 - 0.082676 * u + 0.0030302 * u ** 2);
  }
  return Math.max(0, Math.min(1, 1 - normalCdf((y - mu) / sigma)));
}

export interface ShapiroWilkResult {
  W: number;
  p: number;
  n: number;
  /**
   * Statistical interpretation of the test outcome.
   * - 'no_evidence_against': p > alpha. We failed to reject the null hypothesis
   *   of normality. This is NOT evidence that the data are normal; it only means
   *   the test lacked power to detect a departure.
   * - 'evidence_against': p <= alpha. Reject the null hypothesis; evidence
   *   against normality.
   */
  verdict: 'no_evidence_against' | 'evidence_against';
}

/**
 * Classify a hypothesis-test outcome for assumption diagnostics.
 *
 * Never equates p > alpha with "assumption is true" (failure to reject is not
 * proof). Returns:
 *  - 'no_evidence_against'  : p > alpha, fail to reject the null hypothesis
 *  - 'evidence_against'     : p <= alpha, reject the null hypothesis
 *  - 'insufficient_data'    : test statistic unavailable (null/undefined)
 */
export function classifyAssumptionTest(p: number | null | undefined, alpha = 0.05): 'no_evidence_against' | 'evidence_against' | 'insufficient_data' {
  if (p === null || p === undefined || !Number.isFinite(p)) return 'insufficient_data';
  return p > alpha ? 'no_evidence_against' : 'evidence_against';
}

/**
 * Shapiro-Wilk test for normality.
 * Returns null if the test cannot be computed (n < 3 finite values, or
 * zero-variance / constant sample).
 */
export function shapiroWilkTest(values: number[]): ShapiroWilkResult | null {
  // Drop non-finite observations.
  const clean = values.filter((v) => Number.isFinite(v));
  const n = clean.length;
  if (n < 3) return null;

  // Constant / zero-variance sample: W is 0/0 (undefined), so report unavailable.
  let min = Infinity;
  let max = -Infinity;
  for (const v of clean) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === max) return null;

  // Ordered sample.
  const x = [...clean].sort((a, b) => a - b);

  // Denominator: corrected sum of squares.
  const mean = clean.reduce((s, v) => s + v, 0) / n;
  let denom = 0;
  for (const v of clean) {
    const d = v - mean;
    denom += d * d;
  }
  if (!Number.isFinite(denom) || denom <= 0) return null;

  const weights = shapiroWeights(n);
  const b = weights.reduce((sum, a, i) => sum + a * x[i], 0);
  const Wclamped = Math.max(0, Math.min(1, (b * b) / denom));
  const p = shapiroPValue(Wclamped, n);

  const verdict = p > 0.05 ? 'no_evidence_against' : 'evidence_against';

  return { W: Wclamped, p, n, verdict };
}

function isFinite(v: number): boolean {
  return Number.isFinite(v);
}
