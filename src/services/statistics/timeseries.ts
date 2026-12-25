import { SeasonalMKResult, ChangePointResult, GEVResult } from '../../types/earthScience';
import { normalPValue, tPValue } from './distributions';
import { multipleOLS } from './regression';

// ── Canonical tie handling for Mann-Kendall family statistics ─────────────

/**
 * Relative tolerance for treating two floating-point observations as ties.
 * Two values a and b are ties when |a - b| <= MANN_KENDALL_TIE_TOLERANCE *
 * max(1, |a|, |b|). The max(1, ...) floor keeps an absolute tolerance near
 * zero so very small measurements are not spuriously split, while scaling
 * with magnitude for large measurements. No arbitrary rounding is applied to
 * the measurements; ties are determined solely by this tolerance.
 */
export const MANN_KENDALL_TIE_TOLERANCE = 1e-10;

/**
 * Canonical tie grouping. Values are sorted and single-linkage clustered:
 * consecutive sorted values within the relative tolerance share one tie group.
 * Returns, for each original position, its canonical tie group id plus the
 * size of each group. The group id is the single source of truth used by both
 * the S statistic and the tie-corrected variance, guaranteeing that S and
 * varS agree on exactly which observations are ties.
 */
export function computeTieGroups(
  values: number[],
  tieTolerance: number = MANN_KENDALL_TIE_TOLERANCE
): { groupIds: number[]; groupSizes: number[] } {
  const n = values.length;
  const groupIds = new Array<number>(n);
  const groupSizes: number[] = [];

  const indexed = values.map((v, i) => ({ v, i }));
  indexed.sort((a, b) => a.v - b.v);

  let currentGroup = 0;
  let groupStart = 0;

  for (let i = 0; i < indexed.length; i++) {
    if (i > 0) {
      const prev = indexed[i - 1].v;
      const curr = indexed[i].v;
      const scale = Math.max(1.0, Math.abs(prev), Math.abs(curr));
      if (Math.abs(curr - prev) > tieTolerance * scale) {
        groupSizes.push(i - groupStart);
        currentGroup++;
        groupStart = i;
      }
    }
    groupIds[indexed[i].i] = currentGroup;
  }
  groupSizes.push(indexed.length - groupStart);

  return { groupIds, groupSizes };
}

/**
 * Sign of (a - b) using canonical tie groups.
 * Returns 0 when a and b are in the same tie group, +1 when a > b, -1 when a < b.
 */
export function tieSign(a: number, b: number, groupIdA: number, groupIdB: number): number {
  if (groupIdA === groupIdB) return 0;
  return a > b ? 1 : -1;
}

/** Autocorrelation treatments available for the seasonal Mann-Kendall test. */
export type SeasonalMKMethod = 'standard' | 'hamed_rao' | 'tfpw' | 'hirsch_slack' | 'ar1';

/**
 * Seasonal Mann-Kendall test (Hirsch, Slack & Smith 1982).
 *
 * `method` selects how serial dependence is handled:
 *  - 'standard'     : none. p-values are too small when observations persist.
 *  - 'hirsch_slack' : Hirsch & Slack (1984). Adds the between-season covariance
 *                     of the seasonal S statistics, so month-to-month
 *                     persistence is accounted for. Assumes different years are
 *                     independent; at least 10 years are recommended.
 *  - 'hamed_rao'    : Hamed & Rao (1998) applied within each season. Accounts
 *                     for YEAR-to-year persistence only. With seasonLength = 1
 *                     this is the ordinary Hamed-Rao test.
 *  - 'tfpw'         : Yue et al. (2002) trend-free pre-whitening per season.
 *
 * values[i] must lie on a regular grid (season = i % seasonLength); missing
 * slots must be NaN, never dropped.
 */
export function seasonalMannKendall(
  values: number[],
  seasonLength = 12,
  method: SeasonalMKMethod = 'standard',
  tieTolerance: number = MANN_KENDALL_TIE_TOLERANCE
): SeasonalMKResult {
  const n = values.length;
  // A partial final year still contributes the seasons it contains.
  const nYears = Math.ceil(n / seasonLength);

  if (Math.floor(n / seasonLength) < 3) {
    return {
      s: 0,
      varS: 1,
      z: 0,
      pValue: 1,
      tau: 0,
      method,
      seasonCount: seasonLength,
    };
  }

  // ── Helper: compute mean ─────────────────────────────────────────────
  const meanArr = (arr: number[]): number =>
    arr.reduce((s, v) => s + v, 0) / arr.length;

  // ── Helper: compute lag-1 autocorrelation on consecutive observations only ─────────────
  // Only correlates y[t] and y[t+1] when both exist AND year difference is exactly 1.
  // Returns 0 if fewer than 2 consecutive pairs available.
  const lag1AutocorrelationConsecutive = (values: number[], years: number[]): number => {
    if (values.length < 3) return 0;
    const m = meanArr(values);
    let num = 0;
    let den = 0;
    let consecutivePairs = 0;
    for (let i = 1; i < values.length; i++) {
      const yrDiff = years[i] - years[i - 1];
      if (yrDiff === 1) {
        consecutivePairs++;
        num += (values[i] - m) * (values[i - 1] - m);
        den += (values[i - 1] - m) ** 2;
      }
    }
    if (consecutivePairs < 2 || den === 0) return 0;
    return num / den;
  };

  // ── Helper: check if a seasonal series has regular (no-gap) spacing ─────────────
  const hasRegularSeasonalSpacing = (years: number[]): boolean => {
    if (years.length < 2) return true;
    for (let i = 1; i < years.length; i++) {
      const diff = years[i] - years[i - 1];
      const validDiff = years[i] > years[i - 1] ? (diff === 0 || diff === 1) : false;
      if (!validDiff) return false;
    }
    return true;
  };

  // ── Yue et al. (2002) Trend-Free Pre-Whitening (TFPW) ─────────────────────
  let workingValues = values;
  let tfpwR1Diagnostic: number | undefined; // lag-1 r value, NOT a variance multiplier
  let tfpwHasIrregularSpacing = false;
  let tfpwInsufficientPairs = false;
  const warnings: string[] = [];
  if (method === 'tfpw') {
    const whitened = [...values];
    const r1SeasonEstimates: number[] = [];
    const r1ConsecutivePairsCount: number[] = [];

    for (let m = 0; m < seasonLength; m++) {
      // Collect valid observations with their original year indices
      const seasonObs: { year: number; idx: number; value: number }[] = [];
      for (let y = 0; y < nYears; y++) {
        const idx = y * seasonLength + m;
        if (idx < n && !isNaN(values[idx]) && isFinite(values[idx])) {
          seasonObs.push({ year: y, idx, value: values[idx] });
        }
      }
      if (seasonObs.length < 4) continue;

      const seasonVals = seasonObs.map(o => o.value);
      const seasonYears = seasonObs.map(o => o.year);

      // Check seasonal spacing regularity
      const hasGaps = !hasRegularSeasonalSpacing(seasonYears);
      if (hasGaps) {
        tfpwHasIrregularSpacing = true;
        warnings.push(`TFPW: season ${m + 1} contains missing months and irregular temporal spacing; pre-whitening skipped for this season.`);
      }

      // 1. Estimate season monotonic trend via Sen slope & detrend
      // Use original year indices to preserve temporal spacing in trend estimation
      const beta = senSlopeExact(seasonVals, seasonYears);
      const detrended = seasonVals.map((v, k) => v - beta * seasonYears[k]);

      // 2. Estimate lag-1 autocorrelation respecting temporal spacing
      // ONLY use observations where consecutive years both exist (year diff = 1)
      const r1 = lag1AutocorrelationConsecutive(detrended, seasonYears);
      r1SeasonEstimates.push(r1);

      // Track how many consecutive pairs were found for diagnostics
      let consecutivePairs = 0;
      for (let k = 1; k < seasonObs.length; k++) {
        if (seasonObs[k].year - seasonObs[k - 1].year === 1) consecutivePairs++;
      }
      r1ConsecutivePairsCount.push(consecutivePairs);
      if (consecutivePairs < 2) tfpwInsufficientPairs = true;

      // 3. If lag-1 autocorrelation exceeds white-noise bound, pre-whiten & re-blend trend
      // Only apply if we have sufficient consecutive pairs for a valid r1 estimate
      if (consecutivePairs >= 2 && Math.abs(r1) > 1.96 / Math.sqrt(detrended.length)) {
        // Pre-whiten: y*_t = y_t - r1 * y_{t-1} for consecutive observations
        // First observation (no predecessor): y*_1 = y_1 - trend_at_year_1
        whitened[seasonObs[0].idx] = detrended[0] + beta * seasonObs[0].year;
        for (let k = 1; k < seasonObs.length; k++) {
          // Only pre-whiten if the predecessor exists and is consecutive in time
          if (seasonObs[k].year - seasonObs[k - 1].year === 1) {
            const pwResidual = detrended[k] - r1 * detrended[k - 1];
            whitened[seasonObs[k].idx] = pwResidual + beta * seasonObs[k].year;
          } else {
            // Non-consecutive: keep original value with trend re-blended
            whitened[seasonObs[k].idx] = detrended[k] + beta * seasonObs[k].year;
          }
        }
      } else if (consecutivePairs < 2) {
        // Not enough consecutive pairs for valid lag-1 estimate;
        // skip TFPW pre-whitening for this season, keep original values
        // (workingValues remains unchanged for this season's indices)
      }
    }

    workingValues = whitened;
    // Use only seasons with sufficient consecutive pairs for the diagnostic
    const validR1Estimates = r1SeasonEstimates.filter(
      (_, i) => r1ConsecutivePairsCount[i] >= 2
    );
    if (validR1Estimates.length > 0) {
      tfpwR1Diagnostic =
        validR1Estimates.reduce((s, v) => s + v, 0) / validR1Estimates.length;
    }
  }

  if (method === 'tfpw' && tfpwHasIrregularSpacing) {
    warnings.push(
      'TFPW: irregular seasonal spacing detected. Lag-1 autocorrelation is computed only on consecutive-year observations; missing months are never treated as adjacent.'
    );
  }
  if (method === 'tfpw' && tfpwInsufficientPairs) {
    warnings.push(
      'TFPW: some seasons have fewer than 2 consecutive-year pairs; lag-1 autocorrelation is unreliable for those seasons and pre-whitening is skipped.'
    );
  }
  let totalS = 0;
  let totalVarS = 0;
  let totalPairs = 0;
  const seasonVar = new Array<number>(seasonLength).fill(0);
  const seasonCounts = new Array<number>(seasonLength).fill(0);

  for (let m = 0; m < seasonLength; m++) {
    const seasonValues: number[] = [];
    for (let y = 0; y < nYears; y++) {
      const idx = y * seasonLength + m;
      if (idx < n && !isNaN(workingValues[idx]) && isFinite(workingValues[idx])) {
        seasonValues.push(workingValues[idx]);
      }
    }

    const ns = seasonValues.length;
    if (ns < 2) continue;

    const { groupIds, groupSizes } = computeTieGroups(seasonValues, tieTolerance);

    let s = 0;
    for (let i = 0; i < ns - 1; i++) {
      const gi = groupIds[i];
      for (let j = i + 1; j < ns; j++) {
        s += tieSign(seasonValues[j], seasonValues[i], groupIds[j], gi);
      }
    }
    totalS += s;

    // Tied groups variance calculation (same canonical tie definition as S).
    let tieTerm = 0;
    for (const size of groupSizes) {
      if (size > 1) tieTerm += size * (size - 1) * (2 * size + 5);
    }

    const varS = Math.max(0, (ns * (ns - 1) * (2 * ns + 5) - tieTerm) / 18);
    totalVarS += varS;
    seasonVar[m] = varS;
    seasonCounts[m] = ns;
    totalPairs += (ns * (ns - 1)) / 2;
  }

  const independentVarS = totalVarS;
  let autoCorrection = 1.0;
  let degreesOfFreedom: number | undefined;
  let hamedRaoRhoDiagnostic: number[] = []; // per-lag rho values for diagnostics

  if (method === 'hamed_rao') {
    const hr = seasonalHamedRaoVariance(workingValues, seasonLength, nYears, seasonVar, seasonCounts);
    totalVarS = hr.varS;
    hamedRaoRhoDiagnostic = hr.rho;
    if (hr.varS === independentVarS && Math.max(...seasonCounts) < 6) {
      warnings.push('Hamed-Rao: fewer than 6 valid years per season; no variance correction could be estimated.');
    }
  } else if (method === 'hirsch_slack' && seasonLength > 1) {
    const withCov = independentVarS + hirschSlackCovariance(workingValues, seasonLength, nYears, tieTolerance);
    // The covariance estimate is unbiased, not bounded; a non-positive total is
    // an estimation failure on a short record, not a real variance.
    if (withCov > 0) totalVarS = withCov;
    else warnings.push('Hirsch-Slack: covariance estimate was not usable; variance assumes independent seasons.');
    const yearsWithData = Math.max(...seasonCounts);
    if (yearsWithData < 10) {
      warnings.push(`Hirsch-Slack: only ${yearsWithData} years with data; at least 10 are recommended for a reliable p-value.`);
    }
  } else if (method === 'hirsch_slack') {
    warnings.push('Hirsch-Slack needs more than one season per year; with annual data use the AR(1) method instead.');
  } else if (method === 'ar1' && seasonLength > 1) {
    warnings.push('The AR(1) method is for one value per year; no correction was applied. Use Hirsch-Slack for seasonal data.');
  } else if (method === 'ar1') {
    if (seasonCounts[0] < 8) {
      warnings.push('AR(1): fewer than 8 values, so persistence could not be estimated and no correction was applied.');
    } else {
      const fit = ar1Persistence(workingValues);
      totalVarS *= fit.varianceFactor;
      degreesOfFreedom = fit.degreesOfFreedom;
    }
  }
  if (independentVarS > 0) autoCorrection = totalVarS / independentVarS;

  if (seasonLength > 1 && method !== 'hirsch_slack') {
    const r1 = deseasonalizedLag1(values, seasonLength);
    if (r1.significant) {
      warnings.push(
        `Neighbouring seasons are autocorrelated (lag-1 r = ${r1.r.toFixed(2)}), which this method does not correct; the p-value is too small. Use the Hirsch-Slack method.`
      );
    }
  } else if (seasonLength === 1 && method !== 'ar1') {
    const r1 = deseasonalizedLag1(values, 1);
    if (r1.significant) {
      warnings.push(
        `Values persist from one step to the next (lag-1 r = ${r1.r.toFixed(2)}). On records shorter than about 100 values this method then reports too many trends; the AR(1) method does not.`
      );
    }
  }

  const sqrtVar = Math.sqrt(Math.max(1e-9, totalVarS));
  let z = 0;
  if (totalS > 0) z = (totalS - 1) / sqrtVar;
  else if (totalS < 0) z = (totalS + 1) / sqrtVar;

  const tau = totalPairs > 0 ? totalS / totalPairs : 0;
  const pValue = degreesOfFreedom === undefined ? normalPValue(z) : tPValue(z, degreesOfFreedom);

  // Separate diagnostics from variance correction
  const diagnostics = {
    tfpwR1: method === 'tfpw' && tfpwR1Diagnostic !== undefined
      ? tfpwR1Diagnostic
      : undefined,
    hamedRaoRhoDiagnostic: method === 'hamed_rao' && hamedRaoRhoDiagnostic.length > 0
      ? hamedRaoRhoDiagnostic
      : undefined,
  };

  return {
    s: totalS,
    varS: totalVarS,
    z,
    pValue,
    tau,
    method,
    seasonCount: seasonLength,
    // autocorrelationCorrection is a variance correction factor, not a correlation
    autocorrelationCorrection:
      (method === 'hamed_rao' || method === 'hirsch_slack' || method === 'ar1') && autoCorrection !== 1.0
        ? autoCorrection
        : undefined, // TFPW does not have a variance correction factor; it pre-whitens
    degreesOfFreedom,
    ...diagnostics,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}


/**
 * Persistence correction for a short series with one value per year.
 *
 * Hamed & Rao (1998) estimate the rank autocorrelation at every lag. On short
 * records those estimates are noisy and, after detrending, biased low, so the
 * test finds trends that are not there. Here persistence is modelled as AR(1):
 *  1. lag-1 r of the Sen-detrended values, corrected for the bias caused by
 *     estimating a mean and a trend: (n r + 2) / (n - 4) (Hamed 2009);
 *  2. the Hamed-Rao variance factor for the autocorrelation that AR(1) implies,
 *     with rank correlation (6 / pi) asin(rho^k / 2);
 *  3. a t reference distribution with n (1 - rho) / (1 + rho) - 2 degrees of
 *     freedom, because rho is itself an estimate.
 * This combination is ours; its measured error rates are in
 * docs/validation-frontend.md. Noise with longer memory than AR(1) still gives
 * somewhat too many false alarms.
 */
export function ar1Persistence(values: number[]): { rho: number; varianceFactor: number; degreesOfFreedom: number } {
  const beta = senSlopeExact(values);
  const detrended = values.map((v, i) => v - beta * i);
  const n = values.filter(v => isFinite(v)).length;
  const pairs = values.filter((v, i) => i > 0 && isFinite(v) && isFinite(values[i - 1])).length;
  const r1 = pairs > 1 ? (gapAwareLag1(detrended) * (n - 1)) / pairs : 0;
  const rho = Math.max(0, Math.min(0.95, (n * r1 + 2) / (n - 4)));
  let sum = 0;
  for (let k = 1; k < n - 2; k++) {
    sum += (n - k) * (n - k - 1) * (n - k - 2) * (6 / Math.PI) * Math.asin(rho ** k / 2);
  }
  return {
    rho,
    varianceFactor: 1 + (2 * sum) / (n * (n - 1) * (n - 2)),
    degreesOfFreedom: Math.max(2, effectiveSampleSize(n, rho) - 2),
  };
}

/**
 * Hamed & Rao (1998) variance correction applied season by season.
 *
 * Each season is detrended (Sen slope) and ranked on its own, so the annual
 * cycle can never be mistaken for persistence. The rank autocorrelation at a
 * lag of k YEARS is pooled over seasons for stability. Lags whose |rho| is
 * below the 95% white-noise bound are ignored, as in the original paper.
 * The factor is not allowed below 1: apparent negative autocorrelation in a
 * short detrended record is mostly estimation bias and would shrink p-values.
 */
function seasonalHamedRaoVariance(
  values: number[],
  seasonLength: number,
  nYears: number,
  seasonVar: number[],
  seasonCounts: number[]
): { varS: number; rho: number[] } {
  const centered = new Array<number>(values.length).fill(NaN);
  let denom = 0;
  let total = 0;
  for (let m = 0; m < seasonLength; m++) {
    const idx: number[] = [];
    for (let i = m; i < values.length; i += seasonLength) if (isFinite(values[i])) idx.push(i);
    if (idx.length < 6) continue;
    const years = idx.map(i => Math.floor(i / seasonLength));
    const obs = idx.map(i => values[i]);
    const beta = senSlopeExact(obs, years);
    const ranks = rankArray(obs.map((v, k) => v - beta * years[k]));
    const mean = (idx.length + 1) / 2;
    idx.forEach((i, k) => {
      centered[i] = ranks[k] - mean;
      denom += centered[i] ** 2;
    });
    total += idx.length;
  }
  const independent = seasonVar.reduce((a, b) => a + b, 0);
  if (denom < 1e-12) return { varS: independent, rho: [] };

  const crit = 1.96 / Math.sqrt(total);
  const rho: number[] = [];
  for (let lag = 1; lag < nYears; lag++) {
    let num = 0;
    for (let i = 0; i + lag * seasonLength < values.length; i++) {
      const product = centered[i] * centered[i + lag * seasonLength];
      if (isFinite(product)) num += product;
    }
    rho.push(num / denom);
  }

  let varS = 0;
  for (let m = 0; m < seasonLength; m++) {
    const ns = seasonCounts[m];
    let sum = 0;
    if (ns >= 6) {
      for (let lag = 1; lag < Math.min(ns, nYears); lag++) {
        if (Math.abs(rho[lag - 1]) > crit) {
          sum += (ns - lag) * (ns - lag - 1) * (ns - lag - 2) * rho[lag - 1];
        }
      }
      sum *= 2 / (ns * (ns - 1) * (ns - 2));
    }
    varS += seasonVar[m] * Math.max(1, 1 + sum);
  }
  return { varS, rho };
}

/**
 * Hirsch & Slack (1984) / Dietz & Killeen (1981): total covariance between the
 * seasonal Kendall S statistics, summed over all ordered pairs of seasons.
 * Missing values receive the season's mid-rank, as in the original paper.
 */
function hirschSlackCovariance(
  values: number[],
  seasonLength: number,
  nYears: number,
  tieTolerance: number
): number {
  const at = (y: number, g: number) => values[y * seasonLength + g] ?? NaN;
  // sgn[g][i][j] = sign(x_jg - x_ig), 0 when tied or missing.
  const sgn: number[][][] = [];
  const ranks: number[][] = [];
  const counts: number[] = [];
  for (let g = 0; g < seasonLength; g++) {
    const present: number[] = [];
    for (let y = 0; y < nYears; y++) if (isFinite(at(y, g))) present.push(y);
    const { groupIds } = computeTieGroups(present.map(y => at(y, g)), tieTolerance);
    const matrix = Array.from({ length: nYears }, () => new Array<number>(nYears).fill(0));
    present.forEach((yi, a) =>
      present.forEach((yj, b) => {
        matrix[yi][yj] = Math.sign(groupIds[b] - groupIds[a]);
      })
    );
    sgn.push(matrix);
    counts.push(present.length);
    // R_j = [n_g + 1 + sum_i sgn(x_j - x_i)] / 2
    ranks.push(
      Array.from({ length: nYears }, (_, j) => {
        let sum = 0;
        for (let i = 0; i < nYears; i++) sum += matrix[i][j];
        return (counts[g] + 1 + sum) / 2;
      })
    );
  }

  let covariance = 0;
  for (let g = 0; g < seasonLength; g++) {
    for (let h = g + 1; h < seasonLength; h++) {
      if (counts[g] < 2 || counts[h] < 2) continue;
      let k = 0;
      let r = 0;
      for (let j = 0; j < nYears; j++) {
        r += ranks[g][j] * ranks[h][j];
        for (let i = 0; i < j; i++) k += sgn[g][i][j] * sgn[h][i][j];
      }
      covariance += (2 * (k + 4 * r - nYears * (counts[g] + 1) * (counts[h] + 1))) / 3;
    }
  }
  return covariance;
}

/** Remove each season's mean. NaN slots stay NaN. */
export function deseasonalize(values: number[], seasonLength: number): number[] {
  if (seasonLength <= 1) return [...values];
  const sum = new Array<number>(seasonLength).fill(0);
  const count = new Array<number>(seasonLength).fill(0);
  values.forEach((v, i) => {
    if (isFinite(v)) {
      sum[i % seasonLength] += v;
      count[i % seasonLength]++;
    }
  });
  return values.map((v, i) => v - sum[i % seasonLength] / count[i % seasonLength]);
}

/** Lag-1 autocorrelation over adjacent slots only; pairs across a gap are skipped. */
export function gapAwareLag1(values: number[]): number {
  const valid = values.filter(v => isFinite(v));
  if (valid.length < 3) return 0;
  const mean = valid.reduce((s, v) => s + v, 0) / valid.length;
  const variance = valid.reduce((s, v) => s + (v - mean) ** 2, 0) / valid.length;
  let num = 0;
  let pairs = 0;
  for (let i = 1; i < values.length; i++) {
    if (isFinite(values[i]) && isFinite(values[i - 1])) {
      num += (values[i] - mean) * (values[i - 1] - mean);
      pairs++;
    }
  }
  if (pairs < 2 || variance <= 0) return 0;
  return Math.max(-1, Math.min(1, num / valid.length / variance));
}

/** Lag-1 autocorrelation after removing the seasonal cycle and the linear trend. */
function deseasonalizedLag1(values: number[], seasonLength: number): { r: number; significant: boolean } {
  const anomalies = deseasonalize(values, seasonLength);
  const beta = senSlopeExact(anomalies);
  const r = gapAwareLag1(anomalies.map((v, i) => v - beta * i));
  const n = values.filter(v => isFinite(v)).length;
  return { r, significant: n >= 10 && r > 1.96 / Math.sqrt(n) };
}

/**
 * Hamed & Rao (1998) variance inflation factor n/n* for a single series on a
 * regular grid (NaN = missing). Uses every lag whose rank autocorrelation
 * exceeds the 95% white-noise bound. Never below 1; see seasonalHamedRaoVariance.
 */
export function hamedRaoVarianceFactor(values: number[]): number {
  const n = values.filter(v => isFinite(v)).length;
  if (n < 6) return 1;
  return seasonalHamedRaoVariance(values, 1, values.length, [1], [n]).varS;
}

/** Hamed-Rao modified Mann-Kendall */
export function hamedRaoCorrection(values: number[], seasonLength = 12): SeasonalMKResult {
  return seasonalMannKendall(values, seasonLength, 'hamed_rao');
}

/** Trend-Free Pre-Whitening (TFPW) Mann-Kendall */
export function tfpwMannKendall(values: number[], seasonLength = 12): SeasonalMKResult {
  return seasonalMannKendall(values, seasonLength, 'tfpw');
}

/** Exact Sen's slope without subsampling */
export function senSlopeExact(values: number[], times?: number[]): number {
  const n = values.length;
  if (n < 2) return 0;

  const t = times || Array.from({ length: n }, (_, i) => i);
  const slopes: number[] = [];

  for (let i = 0; i < n; i++) {
    if (isNaN(values[i])) continue;
    for (let j = i + 1; j < n; j++) {
      if (isNaN(values[j])) continue;
      const dt = t[j] - t[i];
      if (dt > 1e-6) {
        slopes.push((values[j] - values[i]) / dt);
      }
    }
  }

  if (slopes.length === 0) return 0;
  slopes.sort((a, b) => a - b);
  const mid = Math.floor(slopes.length / 2);
  return slopes.length % 2 === 0 ? (slopes[mid - 1] + slopes[mid]) / 2 : slopes[mid];
}

/**
 * Trend acceleration and reversal detection.
 *
 * `acceleration` is the difference between the Sen slopes of the two halves.
 * Whether it is distinguishable from noise is decided by `pValue`: the test of
 * the quadratic term in a least-squares fit to the deseasonalized series, with
 * the standard error widened for AR(1) residuals via the effective sample size.
 */
export function trendAcceleration(
  values: number[],
  seasonLength = 1,
  alpha = 0.05
): {
  acceleration: number;
  isAccelerating: boolean;
  pValue: number;
  reversalPoint?: number;
} {
  const n = values.length;
  const series = deseasonalize(values, seasonLength);
  const idx = series.map((_, i) => i).filter(i => isFinite(series[i]));
  if (idx.length < 6) return { acceleration: 0, isAccelerating: false, pValue: 1 };

  const half = Math.floor(n / 2);
  const slope1 = senSlopeExact(series.slice(0, half));
  const slope2 = senSlopeExact(series.slice(half));
  const acceleration = slope2 - slope1;

  const u = (i: number) => (2 * i) / (n - 1) - 1; // centred time in [-1, 1]
  const y = idx.map(i => series[i]);
  const fit = multipleOLS(idx.map(i => [u(i), u(i) ** 2]), y);
  const quadratic = fit.coefficients[1];
  const range = Math.max(...y) - Math.min(...y);
  const rmse = Math.sqrt(fit.residuals.reduce((ss, r) => ss + r * r, 0) / y.length);

  let pValue: number;
  if (rmse <= 1e-9 * range || range === 0) {
    pValue = Math.abs(quadratic) > 1e-9 * range ? 0 : 1; // noise-free input
  } else {
    const residuals = new Array<number>(n).fill(NaN);
    idx.forEach((i, k) => { residuals[i] = fit.residuals[k]; });
    const nEff = effectiveSampleSize(idx.length, gapAwareLag1(residuals));
    const se = fit.standardErrors[2] * Math.sqrt((idx.length - 3) / Math.max(1, nEff - 3));
    pValue = tPValue(quadratic / se, Math.max(1, nEff - 3));
  }
  const isAccelerating = pValue < alpha;

  // A sign change only counts as a reversal when the curvature is itself real.
  const reversalPoint = isAccelerating && slope1 * slope2 < 0 ? half : undefined;
  return { acceleration, isAccelerating, pValue, reversalPoint };
}

/**
 * Effective number of independent observations for an AR(1) series,
 * n (1 - r1) / (1 + r1) (e.g. Santer et al. 2008). Negative r1 is ignored.
 */
export function effectiveSampleSize(n: number, r1: number): number {
  const r = Math.max(0, Math.min(0.99, r1));
  return (n * (1 - r)) / (1 + r);
}

/** Seasonal cycle removed, overall mean kept, so before and after means stay in the data's own units. */
function withoutSeason(values: number[], seasonLength: number): number[] {
  if (seasonLength <= 1) return values;
  const valid = values.filter(v => isFinite(v));
  const mean = valid.reduce((s, v) => s + v, 0) / valid.length;
  return deseasonalize(values, seasonLength).map(v => v + mean);
}

/** Values minus the mean of their side of the step; NaN stays NaN. */
function removeStep(values: number[], firstAfter: number): number[] {
  const mean = (side: number[]) => {
    const valid = side.filter(v => isFinite(v));
    return valid.reduce((s, v) => s + v, 0) / valid.length;
  };
  const before = mean(values.slice(0, firstAfter));
  const after = mean(values.slice(firstAfter));
  return values.map((v, i) => v - (i < firstAfter ? before : after));
}

/**
 * Persistence around a detected step, and how much it widens the null distribution.
 *
 * Both change-point statistics are scaled partial sums. Under AR(1) persistence
 * their null distribution is the same Brownian bridge with a variance larger by
 * (1 + r) / (1 - r). Taking out the best-fitting step first keeps a real shift
 * from being read as persistence, but it biases r low in short records; the
 * correction (n r + 3) / (n - 5) was chosen by simulation (docs/validation-frontend.md).
 */
function stepPersistence(values: number[], firstAfter: number): { rho: number; varianceFactor: number } {
  const n = values.filter(v => isFinite(v)).length;
  if (n < 10) return { rho: 0, varianceFactor: 1 };
  const rho = Math.max(0, Math.min(0.97, (n * gapAwareLag1(removeStep(values, firstAfter)) + 3) / (n - 5)));
  return { rho, varianceFactor: (1 + rho) / (1 - rho) };
}

/** A steady trend also makes both tests significant; say so when a line fits better than a step. */
function changePointWarnings(values: number[], firstAfter: number, pValue: number): string[] | undefined {
  if (pValue >= 0.05) return undefined;
  const index = values.map((_, i) => i).filter(i => isFinite(values[i]));
  const n = index.length;
  const mx = index.reduce((s, i) => s + i, 0) / n;
  const my = index.reduce((s, i) => s + values[i], 0) / n;
  const sxy = index.reduce((s, i) => s + (i - mx) * (values[i] - my), 0);
  const sxx = index.reduce((s, i) => s + (i - mx) ** 2, 0);
  const line = index.reduce((s, i) => s + (values[i] - my - (sxy / sxx) * (i - mx)) ** 2, 0);
  const step = removeStep(values, firstAfter).reduce((s, v) => (isFinite(v) ? s + v * v : s), 0);
  if (line >= step) return undefined;
  return ['A steady trend fits these values better than a sudden shift. This test cannot tell the two apart, so do not report the date as an abrupt change.'];
}

/**
 * Pettitt's non-parametric change-point test, corrected for persistence.
 * `seasonLength` > 1 removes the seasonal cycle first.
 */
export function pettittChangePoint(
  series: number[],
  dates?: string[],
  tieTolerance: number = MANN_KENDALL_TIE_TOLERANCE,
  seasonLength = 1
): ChangePointResult {
  series = withoutSeason(series, seasonLength);
  const position = series.map((_, i) => i).filter(i => isFinite(series[i]));
  const values = position.map(i => series[i]);
  const n = values.length;
  if (n < 4) {
    return {
      method: 'Pettitt',
      changePointIndex: 0,
      changePointDate: dates?.[0] || 'index_0',
      testStatistic: 0,
      pValue: 1,
      significanceLevel: 'Not Significant',
      meanBefore: 0,
      meanAfter: 0,
      shift: 0,
    };
  }

  // Canonical tie grouping: same tie definition as Mann-Kendall S/variance.
  const { groupIds } = computeTieGroups(values, tieTolerance);

  let maxK = 0;
  let cpIndex = 0;
  let runningU = 0;

  // U_t compares every value up to t with every value after it. Moving t by one
  // adds the new value's comparisons with the whole series, both sides.
  for (let t = 1; t < n; t++) {
    let count = 0;
    const gt = groupIds[t - 1];
    for (let j = 0; j < n; j++) {
      count += tieSign(values[j], values[t - 1], groupIds[j], gt);
    }
    runningU += count;
    const absU = Math.abs(runningU);
    if (absU > maxK) {
      maxK = absU;
      cpIndex = t;
    }
  }

  // Pettitt approximate p-value, with the statistic rescaled for persistence in the ranks
  const ranks = new Array<number>(series.length).fill(NaN);
  rankArray(values).forEach((r, i) => { ranks[position[i]] = r; });
  const { rho, varianceFactor } = stepPersistence(ranks, position[cpIndex]);
  const pValue = Math.min(1.0, 2 * Math.exp((-6 * maxK * maxK) / (n * n * n + n * n) / varianceFactor));

  const before = values.slice(0, cpIndex);
  const after = values.slice(cpIndex);
  const meanBefore = before.reduce((s, v) => s + v, 0) / before.length;
  const meanAfter = after.reduce((s, v) => s + v, 0) / after.length;
  const shift = meanAfter - meanBefore;

  let significanceLevel = 'Not Significant';
  if (pValue < 0.001) significanceLevel = 'Extremely Significant';
  else if (pValue < 0.01) significanceLevel = 'Highly Significant';
  else if (pValue < 0.05) significanceLevel = 'Significant';
  else if (pValue < 0.10) significanceLevel = 'Marginally Significant';

  return {
    method: 'Pettitt',
    changePointIndex: position[cpIndex],
    changePointDate: dates?.[position[cpIndex]] || `index_${position[cpIndex]}`,
    testStatistic: maxK,
    pValue,
    significanceLevel,
    meanBefore,
    meanAfter,
    shift,
    persistence: rho,
    warnings: changePointWarnings(series, position[cpIndex], pValue),
  };
}

/**
 * P(sup |Brownian bridge| > x), the Kolmogorov distribution. This is the null
 * distribution of max|CUSUM| / (s sqrt(n)) for independent data.
 */
export function kolmogorovSurvival(x: number): number {
  if (x < 0.2) return 1; // the alternating series is 1 to machine precision here
  let sum = 0;
  for (let k = 1; k <= 100; k++) {
    const term = Math.exp(-2 * k * k * x * x);
    sum += (k % 2 === 1 ? 1 : -1) * term;
    if (term < 1e-16) break;
  }
  return Math.max(0, Math.min(1, 2 * sum));
}

/** CUSUM change-point test, corrected for persistence. `seasonLength` > 1 removes the seasonal cycle first. */
export function cusumChangePoint(series: number[], dates?: string[], seasonLength = 1): ChangePointResult {
  series = withoutSeason(series, seasonLength);
  const position = series.map((_, i) => i).filter(i => isFinite(series[i]));
  const values = position.map(i => series[i]);
  const n = values.length;
  if (n < 4) {
    return {
      method: 'CUSUM',
      changePointIndex: 0,
      changePointDate: dates?.[0] || 'index_0',
      testStatistic: 0,
      pValue: 1,
      significanceLevel: 'Not Significant',
      meanBefore: 0,
      meanAfter: 0,
      shift: 0,
    };
  }

  const mean = values.reduce((s, v) => s + v, 0) / n;
  let maxAbsC = 0;
  let cpIndex = 0;
  let cumsum = 0;

  for (let i = 0; i < n; i++) {
    cumsum += values[i] - mean;
    if (Math.abs(cumsum) > maxAbsC) {
      maxAbsC = Math.abs(cumsum);
      cpIndex = i;
    }
  }

  const s = Math.sqrt(values.reduce((ss, v) => ss + (v - mean) ** 2, 0) / (n - 1));
  const testStat = s > 0 ? maxAbsC / (s * Math.sqrt(n)) : 0;
  const { rho, varianceFactor } = stepPersistence(series, position[cpIndex] + 1);
  const pValue = kolmogorovSurvival(testStat / Math.sqrt(varianceFactor));

  const before = values.slice(0, cpIndex + 1);
  const after = values.slice(cpIndex + 1);
  const meanBefore = before.reduce((ss, v) => ss + v, 0) / (before.length || 1);
  const meanAfter = after.reduce((ss, v) => ss + v, 0) / (after.length || 1);

  return {
    method: 'CUSUM',
    changePointIndex: position[cpIndex],
    changePointDate: dates?.[position[cpIndex]] || `index_${position[cpIndex]}`,
    testStatistic: testStat,
    pValue,
    significanceLevel: pValue < 0.05 ? 'Significant' : 'Not Significant',
    meanBefore,
    meanAfter,
    shift: meanAfter - meanBefore,
    persistence: rho,
    warnings: changePointWarnings(series, position[cpIndex] + 1, pValue),
  };
}

/** Shannon Entropy of numeric series using histogram binning */
export function shannonEntropy(values: number[], bins = 10): number {
  const clean = values.filter(v => !isNaN(v) && isFinite(v));
  if (clean.length === 0) return 0;

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  if (max === min) return 0;

  const counts = new Array(bins).fill(0);
  const binWidth = (max - min) / bins;

  for (const v of clean) {
    const idx = Math.min(bins - 1, Math.floor((v - min) / binWidth));
    counts[idx]++;
  }

  let entropy = 0;
  const total = clean.length;
  for (const c of counts) {
    if (c > 0) {
      const p = c / total;
      entropy -= p * Math.log2(p);
    }
  }

  return entropy;
}

/** Sample Entropy (SampEn) for time-series regularity */
export function sampleEntropy(values: number[], m = 2, r?: number): number {
  const clean = values.filter(v => !isNaN(v) && isFinite(v));
  const n = clean.length;
  if (n < m + 2) return 0;

  const std = Math.sqrt(clean.reduce((s, v, _, arr) => {
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return s + (v - mean) ** 2;
  }, 0) / (n - 1));

  const tolerance = r !== undefined ? r : 0.2 * std;

  const countMatches = (dim: number): number => {
    let matches = 0;
    const total = n - dim;
    for (let i = 0; i < total; i++) {
      for (let j = i + 1; j < total; j++) {
        let maxDiff = 0;
        for (let k = 0; k < dim; k++) {
          const diff = Math.abs(clean[i + k] - clean[j + k]);
          if (diff > maxDiff) maxDiff = diff;
        }
        if (maxDiff <= tolerance) matches++;
      }
    }
    return matches;
  };

  const A = countMatches(m + 1);
  const B = countMatches(m);

  if (B === 0 || A === 0) return 0;
  return -Math.log(A / B);
}

// ── Helpers ──────────────────────────────────────────────────────────

function rankArray(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i }));
  indexed.sort((a, b) => a.v - b.v);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j < indexed.length && indexed[j].v === indexed[i].v) j++;
    const avgRank = (i + j - 1) / 2 + 1;
    for (let k = i; k < j; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j;
  }
  return ranks;
}

/**
 * Hosking (1990) L-Moments Generalized Extreme Value (GEV) Block-Maxima Fit
 * Fits location (mu), scale (sigma), and shape (xi = -kappa) with return levels.
 * Throws when fewer than 5 complete blocks exist: the block length defines what
 * a return period means, so it is never changed behind the caller's back.
 */
export function fitGEV(
  values: number[],
  blockSize = 12,
  returnPeriods: number[] = [2, 5, 10, 20, 50, 100]
): GEVResult {
  const blockMaxima: number[] = [];
  for (let i = 0; i + blockSize <= values.length; i += blockSize) {
    const slice = values.slice(i, i + blockSize).filter(v => !isNaN(v) && isFinite(v));
    if (slice.length >= Math.min(blockSize, Math.max(2, Math.floor(blockSize / 3)))) {
      blockMaxima.push(Math.max(...slice));
    }
  }

  if (blockMaxima.length < 5) {
    throw new Error(
      `Extreme-value analysis needs at least 5 blocks, but block size ${blockSize} gives only ${blockMaxima.length}. Use a longer record or a smaller block size.`
    );
  }
  const warnings: string[] = [];
  if (blockMaxima.length < 20) {
    warnings.push(
      `Only ${blockMaxima.length} blocks: the shape parameter is poorly constrained, and return levels beyond about ${2 * blockMaxima.length} periods are extrapolation.`
    );
  }

  const x = [...blockMaxima].sort((a, b) => a - b);
  const n = x.length;
  if (x[0] === x[n - 1]) throw new Error('All block maxima are identical; a GEV distribution cannot be fitted.');

  // Unbiased Probability Weighted Moments b0, b1, b2 (Hosking & Wallis 1997)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let j = 0; j < n; j++) {
    b0 += x[j];
    b1 += (j / (n - 1)) * x[j];
    b2 += ((j * (j - 1)) / ((n - 1) * (n - 2))) * x[j];
  }
  b0 /= n;
  b1 /= n;
  b2 /= n;

  const l1 = b0;
  const l2 = 2 * b1 - b0;
  const l3 = 6 * b2 - 6 * b1 + b0;
  const t3 = l2 > 1e-12 ? l3 / l2 : 0;

  // Solve t3 = 2(1 - 3^-k)/(1 - 2^-k) - 3 for kappa (xi = -kappa). t3 falls
  // monotonically with kappa, from 1 (kappa -> -1) towards -1.
  const tau3 = (k: number) =>
    Math.abs(k) < 1e-9
      ? (2 * Math.log(3)) / Math.log(2) - 3
      : (2 * (1 - Math.pow(3, -k))) / (1 - Math.pow(2, -k)) - 3;
  let lo = -0.999;
  let hi = 30;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tau3(mid) > t3) lo = mid;
    else hi = mid;
  }
  const kappa = (lo + hi) / 2;
  const xi = -kappa;
  if (xi > 0.5) {
    warnings.push(`Estimated shape xi = ${xi.toFixed(2)} implies infinite variance; return levels are very uncertain.`);
  }

  // Gamma approximation via Lanczos or Euler constant fallback for kappa near 0
  const gammaApprox = (z: number): number => {
    const g = 7;
    const p = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028,
      771.32342877765313, -176.61502916214059, 12.507343278686905,
      -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
    ];
    let zc = z - 1;
    let xSum = p[0];
    for (let i = 1; i < g + 2; i++) xSum += p[i] / (zc + i);
    const t = zc + g + 0.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, zc + 0.5) * Math.exp(-t) * xSum;
  };

  let scaleSigma: number;
  let locationMu: number;
  if (Math.abs(kappa) < 1e-4) {
    scaleSigma = Math.max(1e-6, l2 / Math.log(2));
    locationMu = l1 - 0.5772156649 * scaleSigma;
  } else {
    const g1 = gammaApprox(1 + kappa);
    scaleSigma = Math.max(1e-6, (l2 * kappa) / ((1 - Math.pow(2, -kappa)) * g1));
    locationMu = l1 - (scaleSigma * (1 - g1)) / kappa;
  }

  const returnLevels = returnPeriods.map(T => {
    const p = 1 - 1 / Math.max(1.01, T);
    const yP = -Math.log(p);
    const level =
      Math.abs(xi) < 1e-4
        ? locationMu - scaleSigma * Math.log(yP)
        : locationMu - (scaleSigma / xi) * (1 - Math.pow(yP, -xi));
    return { period: T, level };
  });

  const family: GEVResult['family'] =
    xi > 0.05
      ? 'Frechet (heavy-tailed)'
      : xi < -0.05
        ? 'Weibull (bounded)'
        : 'Gumbel (light-tailed)';

  return {
    shapeXi: xi,
    locationMu,
    scaleSigma,
    family,
    blockMaxima,
    returnLevels,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
