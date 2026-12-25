/**
 * Checks the statistics engine against independent libraries (SciPy,
 * statsmodels, pymannkendall, lmoments3). Expected values live in
 * tests/reference/statistics.json; generate_reference.py says how they are made.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ptukey, qtukey, runOneWayAnova, shapiroWilkTest } from '../src/services/statistics/anova';
import { computeCorrelation, crossCorrelationFunction } from '../src/services/statistics/descriptive';
import { detectOutliers, runDiagnostics } from '../src/services/statistics/diagnostics';
import { twoSampleTTest } from '../src/services/statistics/inferential';
import { multipleOLS, robustIRLS } from '../src/services/statistics/regression';
import {
  ar1Persistence,
  cusumChangePoint,
  fitGEV,
  kolmogorovSurvival,
  pettittChangePoint,
  seasonalMannKendall,
  trendAcceleration,
} from '../src/services/statistics/timeseries';

const ref = JSON.parse(readFileSync(new URL('./reference/statistics.json', import.meta.url), 'utf8'));
const series = (a: (number | null)[]) => a.map(v => v ?? NaN);
const relative = (actual: number, expected: number) => Math.abs(actual / expected - 1);

/** Seeded generator, so the simulations below are deterministic. */
function normals(seed: number): () => number {
  let state = seed;
  const uniform = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

function monthlyAr1(next: () => number, years: number, phi: number): number[] {
  let e = next() / Math.sqrt(1 - phi * phi);
  return Array.from({ length: years * 12 }, (_, i) => {
    e = phi * e + next();
    return 8 * Math.sin((2 * Math.PI * i) / 12) + e;
  });
}

describe('trend tests', () => {
  it('Hamed-Rao matches pymannkendall, except that the variance never shrinks', () => {
    for (const c of ref.hamed_rao) {
      const r = seasonalMannKendall(c.x, 1, 'hamed_rao');
      expect(r.s).toBe(c.s);
      expect(r.autocorrelationCorrection ?? 1).toBeCloseTo(Math.max(1, c.factor), 9);
      if (c.factor > 1) expect(r.pValue).toBeCloseTo(c.p, 5);
    }
    expect(ref.hamed_rao.some((c: { factor: number }) => c.factor > 1)).toBe(true);
  });

  it('AR(1) persistence correction matches an independent transcription and the exact variance', () => {
    for (const c of ref.ar1_trend) {
      const x = series(c.x);
      const fit = ar1Persistence(x);
      expect(fit.rho).toBeCloseTo(c.rho, 9);
      expect(relative(fit.varianceFactor, c.factor)).toBeLessThan(1e-9);
      expect(relative(fit.varianceFactor, c.exact_factor)).toBeLessThan(0.05);
      const r = seasonalMannKendall(x, 1, 'ar1');
      expect(r.s).toBe(c.s);
      expect(r.degreesOfFreedom).toBeCloseTo(c.df, 9);
      expect(relative(r.pValue, c.p)).toBeLessThan(1e-6);
    }
    expect(ref.ar1_trend.some((c: { rho: number }) => c.rho > 0.4)).toBe(true);
  });

  it('AR(1) correction says when it cannot be applied', () => {
    expect(seasonalMannKendall([1, 2, 3, 4, 5, 6], 1, 'ar1').warnings?.join()).toMatch(/fewer than 8/);
    expect(seasonalMannKendall(Array.from({ length: 60 }, (_, i) => i % 12), 12, 'ar1').warnings?.join()).toMatch(/Hirsch-Slack/);
    const persistent = ref.hamed_rao[1].x;
    expect(seasonalMannKendall(persistent, 1, 'hamed_rao').warnings?.join()).toMatch(/too many trends/);
    expect(seasonalMannKendall(persistent, 1, 'ar1').warnings).toBeUndefined();
  });

  it('Hirsch-Slack matches the reference, with and without gaps', () => {
    for (const c of ref.hirsch_slack) {
      const r = seasonalMannKendall(series(c.x), 12, 'hirsch_slack');
      expect(r.s).toBe(c.s);
      expect(relative(r.varS, c.var_s)).toBeLessThan(1e-9);
    }
  });

  it('Hirsch-Slack keeps the false-positive rate near 5% under monthly persistence', () => {
    const next = normals(1);
    let standard = 0;
    let corrected = 0;
    const runs = 400;
    for (let k = 0; k < runs; k++) {
      const x = monthlyAr1(next, 15, 0.6);
      if (seasonalMannKendall(x, 12, 'standard').pValue < 0.05) standard++;
      if (seasonalMannKendall(x, 12, 'hirsch_slack').pValue < 0.05) corrected++;
    }
    expect(standard / runs).toBeGreaterThan(0.2); // why the correction is needed
    expect(corrected / runs).toBeLessThan(0.09);
  });

  it('does not call pure noise accelerating, but finds real curvature', () => {
    const next = normals(2);
    let flagged = 0;
    for (let k = 0; k < 300; k++) if (trendAcceleration(monthlyAr1(next, 15, 0.3), 12).isAccelerating) flagged++;
    expect(flagged / 300).toBeLessThan(0.1);
    const curved = monthlyAr1(next, 15, 0.3).map((v, i) => v + 3e-4 * i * i);
    expect(trendAcceleration(curved, 12).isAccelerating).toBe(true);
    expect(trendAcceleration(Array.from({ length: 40 }, (_, i) => 3 + 0.7 * i)).isAccelerating).toBe(false);
  });
});

describe('group comparisons', () => {
  it('studentized range matches SciPy', () => {
    for (const c of ref.tukey) expect(Math.abs(ptukey(c.q, c.k, c.df) - c.sf)).toBeLessThan(2e-5);
    expect(qtukey(0.05, 3, 20)).toBeCloseTo(3.5779, 3);
  });

  it('Games-Howell matches SciPy', () => {
    const { groups, pairs } = ref.games_howell;
    const r = runOneWayAnova({
      response: groups.flat(),
      group: groups.flatMap((g: number[], i: number) => g.map(() => `g${i}`)),
    });
    for (const p of pairs) {
      const ours = r.posthoc.find(q => q.pair[0] === `g${p.i}` && q.pair[1] === `g${p.j}`)!;
      expect(ours.method).toBe('games-howell');
      expect(ours.p).toBeCloseTo(p.p, 4);
      expect(ours.ciLow).toBeCloseTo(p.low, 3);
      expect(ours.ciHigh).toBeCloseTo(p.high, 3);
    }
  });

  it('Shapiro-Wilk matches SciPy from n = 3 to n = 1000', () => {
    for (const c of ref.shapiro) {
      const r = shapiroWilkTest(c.x)!;
      expect(r.W).toBeCloseTo(c.W, 5);
      expect(Math.abs(r.p - c.p)).toBeLessThan(2e-4);
    }
  });

  it('paired t-test means use complete pairs only', () => {
    const r = twoSampleTTest([1, 2, NaN, 4, 6], [2, NaN, 9, 5, 8], true);
    expect(r.meanA).toBeCloseTo(11 / 3, 12);
    expect(r.meanB).toBeCloseTo(5, 12);
  });
});

describe('outliers', () => {
  it("Grubbs' test uses the exact critical value", () => {
    for (const { n, critical } of ref.grubbs) {
      // One point at height h over an alternating +-1 background: G rises with h.
      const flagged = (h: number) => {
        const x = Array.from({ length: n }, (_, i) => (i === 0 ? h : i % 2 ? 1 : -1));
        const mean = x.reduce((s, v) => s + v, 0) / n;
        const sd = Math.sqrt(x.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
        return { g: (h - mean) / sd, hit: detectOutliers(x, 'grubbs').length === 1 };
      };
      for (let h = 1.5; h < 12; h += 0.05) {
        const { g, hit } = flagged(h);
        if (Math.abs(g - critical) > 1e-6) expect(hit).toBe(g > critical);
      }
    }
  });
});

describe('regression and correlation', () => {
  it('Huber regression matches statsmodels RLM', () => {
    for (const c of ref.huber) {
      const r = robustIRLS(c.X, c.y);
      [r.intercept, ...r.coefficients].forEach((b, j) => expect(relative(b, c.params[j])).toBeLessThan(1e-5));
      r.standardErrors.forEach((se, j) => expect(relative(se, c.bse[j])).toBeLessThan(1e-5));
      expect(r.rSquared).toBeLessThanOrEqual(multipleOLS(c.X, c.y).rSquared);
    }
  });

  it('correlations drop incomplete pairs and match SciPy', () => {
    const c = ref.correlation;
    const r = computeCorrelation(series(c.x), series(c.y));
    expect(r.n).toBe(c.n);
    expect(r.pearsonR).toBeCloseTo(c.pearson[0], 10);
    expect(r.pearsonP).toBeCloseTo(c.pearson[1], 7);
    expect(r.spearmanRho).toBeCloseTo(c.spearman[0], 10);
    expect(r.spearmanP).toBeCloseTo(c.spearman[1], 7);
  });

  it('a perfect correlation has p = 0, not 1', () => {
    const x = [1, 2, 3, 4, 5, 6, 7];
    for (const y of [x.map(v => 2 * v + 1), x.map(v => -v)]) {
      const r = computeCorrelation(x, y);
      expect(r.pearsonP).toBeLessThan(1e-10);
      expect(r.spearmanP).toBeLessThan(1e-10);
    }
  });

  it('cross-correlation at lag 0 equals Pearson r when values are missing', () => {
    const x = [1, 2, NaN, 4, 7, 6];
    const y = [2, 1, 5, 4, NaN, 7];
    expect(crossCorrelationFunction(x, y, 1)[1]).toBeCloseTo(computeCorrelation(x, y).pearsonR, 12);
  });
});

describe('change-points', () => {
  it('CUSUM uses the Kolmogorov distribution', () => {
    for (const c of ref.kolmogorov) expect(kolmogorovSurvival(c.x)).toBeCloseTo(c.sf, 10);
  });

  it('gaps do not move the reported position, and persistence raises the p-value', () => {
    const x = Array.from({ length: 40 }, (_, i) => (i < 25 ? 0 : 10) + (i % 2));
    x[3] = NaN;
    x[10] = NaN;
    expect(pettittChangePoint(x).changePointIndex).toBe(25);
    expect(cusumChangePoint(x).changePointIndex).toBe(24);
    expect(pettittChangePoint(x).warnings).toBeUndefined();
    const persistent = pettittChangePoint(monthlyAr1(normals(3), 10, 0.6));
    expect(persistent.persistence).toBeGreaterThan(0.3);
  });

  it('a steady trend is not presented as a sudden shift', () => {
    const next = normals(5);
    const trend = Array.from({ length: 60 }, (_, i) => 0.1 * i + 0.5 * next());
    const shift = Array.from({ length: 60 }, (_, i) => (i < 30 ? 0 : 4) + 0.5 * next());
    for (const test of [pettittChangePoint, cusumChangePoint]) {
      const r = test(trend);
      expect(r.pValue >= 0.05 || r.warnings?.[0].includes('steady trend')).toBe(true);
      expect(test(shift).pValue).toBeLessThan(0.001);
      expect(test(shift).warnings).toBeUndefined();
    }
  });

  it('a seasonal cycle does not hide or fake a shift', () => {
    const next = normals(8);
    const x = Array.from({ length: 240 }, (_, i) => 20 + 10 * Math.sin((2 * Math.PI * i) / 12) + (i < 120 ? 0 : 1.5) + next());
    const r = pettittChangePoint(x, undefined, undefined, 12);
    expect(Math.abs(r.changePointIndex - 120)).toBeLessThanOrEqual(6);
    expect(r.pValue).toBeLessThan(0.01);
    expect(r.shift).toBeCloseTo(1.5, 0);
    expect(r.meanBefore).toBeGreaterThan(15); // still in the data's own units
  });

  it('diagnostics stay finite when values are missing', () => {
    const d = runDiagnostics([1, 3, NaN, 2, 5, 4, 6, 8, NaN, 7, 9, 12]);
    expect(d.missingnessProfile.missing).toBe(2);
    expect(Number.isFinite(d.autocorrelation.durbinWatson)).toBe(true);
    expect(Number.isFinite(d.autocorrelation.ljungBoxP)).toBe(true);
  });
});

describe('extreme values', () => {
  it('L-moment GEV matches lmoments3, heavy tails included', () => {
    for (const c of ref.gev_lmoments) {
      const r = fitGEV(c.x, 1, [100]);
      expect(r.shapeXi).toBeCloseTo(c.xi, 3);
      expect(relative(r.locationMu, c.mu)).toBeLessThan(1e-3);
      expect(relative(r.scaleSigma, c.sigma)).toBeLessThan(3e-3);
      expect(relative(r.returnLevels[0].level, c.rl100)).toBeLessThan(3e-3);
    }
  });

  it('refuses to change the block size when there are too few blocks', () => {
    expect(() => fitGEV(Array.from({ length: 36 }, (_, i) => (i * 7) % 11), 12)).toThrow(/at least 5 blocks/);
  });
});
