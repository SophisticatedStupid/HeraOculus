/**
 * Second half of the reference checks (see statistics.reference.test.ts):
 * methods offered in the Stats Lab, plus the trend test on real observations.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runOneWayAnova } from '../src/services/statistics/anova';
import { computeDescriptiveStats } from '../src/services/statistics/descriptive';
import {
  breuschPaganTest,
  computeVIF,
  dagostinoTest,
  durbinWatsonTest,
  ljungBoxTest,
} from '../src/services/statistics/diagnostics';
import { chiSquaredCDF, fCDF, tCDF } from '../src/services/statistics/distributions';
import { benjaminiHochberg, bonferroniCorrection, holmCorrection } from '../src/services/statistics/fdr';
import { calculateSeasonalTrendTest, calculateTheilSenSlope, processTimeSeries } from '../src/services/statistics';
import { oneSampleTTest, oneWayAnova, twoSampleTTest, twoWayAnova } from '../src/services/statistics/inferential';
import { multipleOLS, nonlinearRegression, pcaAnalysis } from '../src/services/statistics/regression';
import { pettittChangePoint } from '../src/services/statistics/timeseries';

const ref = JSON.parse(readFileSync(new URL('./reference/statistics.json', import.meta.url), 'utf8'));

/** Relative agreement, falling back to absolute near zero. */
function close(actual: number | null | undefined, expected: number, tol = 1e-6) {
  expect(Math.abs((actual ?? NaN) - expected) / Math.max(Math.abs(expected), 1e-3)).toBeLessThan(tol);
}
const closeAll = (a: number[], b: number[], tol?: number) => {
  expect(a).toHaveLength(b.length);
  a.forEach((v, i) => close(v, b[i], tol));
};

describe('distributions', () => {
  it('t, F and chi-squared match SciPy', () => {
    for (const [t, df, p] of ref.distributions.t) close(tCDF(t, df), p);
    for (const [f, a, b, p] of ref.distributions.f) close(fCDF(f, a, b), p);
    for (const [x, df, p] of ref.distributions.chi2) close(chiSquaredCDF(x, df), p);
  });
});

describe('group tests match SciPy', () => {
  const [a, b, c] = ref.tests.groups;

  it('one-sample, Welch and paired t-tests', () => {
    const one = oneSampleTTest(a, 9);
    closeAll([one.t, one.pValue, one.df], ref.tests.one_sample);
    closeAll([one.ciLower, one.ciUpper], ref.tests.one_sample_ci);
    const welch = twoSampleTTest(a, b, false);
    closeAll([Math.abs(welch.t), welch.pValue, welch.df], [Math.abs(ref.tests.welch[0]), ...ref.tests.welch.slice(1)]);
    const paired = twoSampleTTest(a, b.slice(0, a.length), true);
    closeAll([Math.abs(paired.t), paired.pValue, paired.df], [Math.abs(ref.tests.paired[0]), ...ref.tests.paired.slice(1)]);
  });

  it('one-way ANOVA, both implementations', () => {
    const r = oneWayAnova([a, b, c]);
    closeAll([r.f, r.pValue], ref.tests.anova);
    const group = [a, b, c].flatMap((g, i) => g.map(() => `g${i}`));
    const full = runOneWayAnova({ response: [...a, ...b, ...c], group });
    closeAll([full.table[0].F!, full.table[0].p!], ref.tests.anova);
  });

  it('unbalanced two-way ANOVA with interaction, types II and III', () => {
    const rows = ref.two_way.rows.map(([levelA, levelB, value]: [string, string, number]) => ({ levelA, levelB, value }));
    for (const type of ['II', 'III'] as const) {
      const r = twoWayAnova(rows, 'A', 'B', { type });
      [r.factorA, r.factorB, r.interaction].forEach((e, i) => {
        close(e.f, ref.two_way.types[type][i][0]);
        close(e.pValue, ref.two_way.types[type][i][1]);
      });
    }
  });

  it('multiple-testing adjustments match statsmodels', () => {
    const m = ref.multiple_testing;
    closeAll(benjaminiHochberg(m.p).adjusted, m.fdr_bh);
    closeAll(holmCorrection(m.p).adjusted, m.holm);
    closeAll(bonferroniCorrection(m.p).adjusted, m.bonferroni);
  });
});

describe('description and diagnostics', () => {
  it('descriptive statistics match NumPy and SciPy', () => {
    const d = ref.descriptive;
    const r = computeDescriptiveStats(d.x);
    closeAll([r.mean, r.median, r.stdDev, r.q1, r.q3], [d.mean, d.median, d.std, d.q1, d.q3]);
    closeAll([r.skewness, r.kurtosis], [d.skew[1], d.kurtosis[1]]);
  });

  it("D'Agostino-Pearson matches SciPy", () => {
    const r = dagostinoTest(ref.dagostino.x);
    closeAll([r.statistic, r.pValue], [ref.dagostino.k2, ref.dagostino.p], 1e-5);
  });

  it('OLS and its diagnostics match statsmodels', () => {
    const e = ref.regression;
    const r = multipleOLS(e.X, e.y);
    closeAll([r.intercept, ...r.coefficients], e.params);
    closeAll(r.standardErrors, e.bse);
    closeAll(r.tPValues, e.p, 1e-5);
    closeAll([r.rSquared, r.adjustedRSquared, r.fStatistic, r.fPValue], [e.r2, e.adj_r2, ...e.f], 1e-5);
    close(durbinWatsonTest(r.residuals), e.dw);
    computeVIF(e.X).forEach((v, i) => expect(v.vif).toBeCloseTo(e.vif[i], 2)); // reported to 2 decimals
    const bp = breuschPaganTest(r.residuals, e.X);
    closeAll([bp.statistic, bp.pValue], e.breusch_pagan, 1e-5);
    const lb = ljungBoxTest(e.ljung_box.x, 10);
    closeAll([lb.q, lb.pValue], [e.ljung_box.q, e.ljung_box.p]);
  });

  it('PCA eigenvalues are those of the correlation matrix', () => {
    closeAll(pcaAnalysis(ref.regression.X).eigenvalues, ref.regression.corr_eigenvalues);
  });
});

describe('nonlinear regression reaches the least-squares optimum', () => {
  for (const c of ref.nonlinear) {
    it(c.model, () => {
      const r = nonlinearRegression(c.x, c.y, c.model);
      const sse = r.residuals.reduce((s, v) => s + v * v, 0);
      expect(sse / c.sse).toBeGreaterThan(1 - 1e-6);
      expect(sse / c.sse).toBeLessThan(1.001);
      if (c.model === 'quadratic' || c.model === 'logarithmic') closeAll(r.params, c.params, 1e-4);
    });
  }

  it('exponential fits a curve that levels off from below', () => {
    const x = Array.from({ length: 20 }, (_, i) => i / 2);
    const r = nonlinearRegression(x, x.map(v => 10 - 8 * Math.exp(-0.4 * v)), 'exponential');
    expect(r.rmse).toBeLessThan(1e-3);
  });
});

describe('change-point', () => {
  it('Pettitt matches a direct evaluation, ties included', () => {
    const r = pettittChangePoint(ref.pettitt.x);
    expect(r.testStatistic).toBe(ref.pettitt.k);
    expect(r.changePointIndex).toBe(ref.pettitt.index);
    // The reference p-value assumes independence; the reported one widens the null by (1 + r) / (1 - r).
    const factor = (1 + r.persistence!) / (1 - r.persistence!);
    close(r.pValue, Math.min(1, 2 * (ref.pettitt.p / 2) ** (1 / factor)));
  });
});

describe('real observations: Mauna Loa CO2, 1959-2001', () => {
  const m = ref.mauna_loa;
  const points = processTimeSeries(
    m.x.map((value: number | null, i: number) => ({
      date: `${m.first_year + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`,
      value,
    }))
  );

  it('seasonal trend test matches the reference with the real gaps in place', () => {
    const r = calculateSeasonalTrendTest(points);
    expect(m.missing).toBeGreaterThan(0);
    expect(r.s).toBe(m.s);
    close(r.varS, m.var_s, 1e-9);
    expect(r.pValue).toBeLessThan(1e-6);
  });

  it('slope agrees with the seasonal Sen slope', () => {
    // Different estimators (anomalies vs within-month pairs), so 1%, not 1e-6.
    close(calculateTheilSenSlope(points), m.seasonal_sen_per_year, 0.01);
  });
});
