import { mkdirSync, writeFileSync } from 'node:fs';
import { afterEach, afterAll, describe, expect, it } from 'vitest';
import { analyzeTrend, processTimeSeries } from '../../src/services/statistics';
import { shapiroWilkTest } from '../../src/services/statistics/anova';
import { dagostinoTest, detectOutliers } from '../../src/services/statistics/diagnostics';
import { benjaminiHochberg } from '../../src/services/statistics/fdr';
import { bootstrapCI, oneSampleTTest, oneWayAnova, twoSampleTTest } from '../../src/services/statistics/inferential';
import { multipleOLS, robustIRLS } from '../../src/services/statistics/regression';
import {
  cusumChangePoint,
  pettittChangePoint,
  seasonalMannKendall,
  trendAcceleration,
} from '../../src/services/statistics/timeseries';
import { normalPValue } from '../../src/services/statistics/distributions';
import { yearlyTrend } from '../../src/services/climate/trend';
import { persistentCorrelation } from '../../src/services/climate/cycles';
import { findLinks, normalScores, prepare } from '../../src/services/climate/causal';
import { runMultiverse } from '../../src/services/climate/multiverse';
import { attribute } from '../../src/services/climate/attribution';
import { ar1, Check, Kind, measure, normals, toMarkdown, verdictFor } from './simulate';

// The simulations never pause; without this, Vitest's 60 s message timeout fails the run.
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve)));

type Next = () => number;
const checks: Check[] = [];

function check(
  method: string,
  setting: string,
  kind: Kind,
  gate: [number, number],
  runs: number,
  trial: (next: Next) => boolean | number
) {
  it(`${method}: ${kind}, ${setting}`, () => {
    const c = measure(method, setting, kind, gate, runs, trial);
    checks.push(c);
    expect(c.rate).toBeGreaterThanOrEqual(gate[0]);
    expect(c.rate).toBeLessThanOrEqual(gate[1]);
  });
}

const FP: [number, number] = [0.025, 0.075];
const COVER: [number, number] = [0.925, 0.975];
const draw = (next: Next, n: number, mean = 0, sd = 1) => Array.from({ length: n }, () => mean + sd * next());

/** Monthly data with an annual cycle; slope is per year. */
const monthly = (next: Next, years: number, phi: number, slope = 0) =>
  ar1(next, years * 12, phi).map((e, i) => e + 8 * Math.sin((2 * Math.PI * i) / 12) + (slope * i) / 12);

describe('trend tests', () => {
  const hs = (x: number[]) => seasonalMannKendall(x, 12, 'hirsch_slack').pValue < 0.05;
  const HS = 'Seasonal Kendall, Hirsch-Slack (default, monthly)';
  for (const [years, phi, gate] of [
    [10, 0, [0, 0.075]],
    [10, 0.6, [0, 0.09]],
    [30, 0, FP],
    [30, 0.3, FP],
    [30, 0.6, FP],
    [30, 0.8, [0.025, 0.1]],
  ] as [number, number, [number, number]][]) {
    check(HS, `${years} years, no trend, phi ${phi}`, 'false positives', gate, 600, r => hs(monthly(r, years, phi)));
  }
  check(HS, '30 years, trend 0.03 SD/year, phi 0.3', 'power', [0.6, 1], 300, r => hs(monthly(r, 30, 0.3, 0.03)));
  check('Seasonal Kendall, no correction', '30 years, no trend, phi 0.6', 'false positives', [0.2, 0.5], 400, r =>
    seasonalMannKendall(monthly(r, 30, 0.6), 12, 'standard').pValue < 0.05);

  const AR = 'Mann-Kendall, AR(1) persistence (default, annual)';
  const found = (x: number[], method: 'ar1' | 'hamed_rao') => seasonalMannKendall(x, 1, method).pValue < 0.05;
  for (const years of [20, 40]) {
    for (const phi of [0, 0.3, 0.6, 0.8]) {
      check(AR, `${years} years, no trend, phi ${phi}`, 'false positives', [0.005, 0.085], 1500, r =>
        found(ar1(r, years, phi), 'ar1'));
    }
  }
  check(AR, '40 years with 25% missing, no trend, phi 0.6', 'false positives', [0.005, 0.085], 1500, r =>
    found(ar1(r, 40, 0.6).map((v, i) => (i % 4 === 2 ? NaN : v)), 'ar1'));
  check(AR, '40 years, no trend, AR(2) noise (0.3, 0.2)', 'false positives', [0.02, 0.15], 1500, r => {
    const x = [r(), r()];
    for (let i = 2; i < 100; i++) x.push(0.3 * x[i - 1] + 0.2 * x[i - 2] + r());
    return found(x.slice(60), 'ar1');
  });
  check(AR, '40 years, trend 0.05 SD/year, phi 0.3', 'power', [0.45, 1], 600, r =>
    found(ar1(r, 40, 0.3).map((e, i) => e + 0.05 * i), 'ar1'));
  for (const [phi, gate] of [[0.3, [0.05, 0.16]], [0.6, [0.1, 0.3]]] as [number, [number, number]][]) {
    check('Mann-Kendall, Hamed-Rao (optional)', `40 years, no trend, phi ${phi}`, 'false positives', gate, 800, r =>
      found(ar1(r, 40, phi), 'hamed_rao'));
  }

  for (const phi of [0, 0.6]) {
    check('Slope ± 1.96 standard errors (Explorer)', `20 years monthly, trend 0.05/year, phi ${phi}`, 'coverage',
      phi ? [0.85, 0.98] : [0.9, 0.99], 250, r => {
        const points = processTimeSeries(monthly(r, 20, phi, 0.05).map((value, i) => ({
          date: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`,
          value,
        })));
        const a = analyzeTrend(points, 'temp_air', 'T', 'C', 'R', [0, 0]);
        return Math.abs(a.slopePerDecade - 0.5) <= 1.96 * a.slopeStandardErrorPerDecade!;
      });
  }
  check('Trend acceleration flag', '20 years monthly, no curvature, phi 0.3', 'false positives', [0.01, 0.1], 400, r =>
    trendAcceleration(monthly(r, 20, 0.3), 12).isAccelerating);
});

describe('climate lab', () => {
  for (const phi of [0, 0.5]) {
    check('Yearly trend (climate lab)', `45 years, no trend, phi ${phi}`, 'false positives', [0.01, 0.08], 1500, r => yearlyTrend(ar1(r, 45, phi))!.p < 0.05);
    check('Yearly trend 95% range', `45 years, trend 0.03 SD a year, phi ${phi}`, 'coverage', [0.92, 0.99], 1500, r => {
      const t = yearlyTrend(ar1(r, 45, phi).map((e, i) => e + 0.03 * i))!;
      return t.range[0] <= 0.3 && 0.3 <= t.range[1];
    });
    check('Climate cycle correlation', `45 years, no link, phi ${phi}`, 'false positives', FP, 2000, r =>
      persistentCorrelation(ar1(r, 45, phi), ar1(r, 45, phi))!.p < 0.05);
  }
  const years = Array.from({ length: 45 }, (_, i) => 1981 + i);
  const global = { source: '', downloadedAt: '', years: Array.from({ length: 49 }, (_, i) => 1977 + i), values: Array.from({ length: 49 }, (_, i) => 0.02 * i) };
  const gumbel = (r: Next) => -Math.log(-Math.log(Math.min(1 - 1e-12, Math.max(1e-12, 1 - normalPValue(r()) ))));
  check('Event attribution, change in intensity', '45 yearly maxima, true change 1.2 °C per °C', 'coverage', [0.88, 0.99], 200, r => {
    const x = years.map((_, i) => 38 + 1.2 * 0.02 * i + 0.8 * gumbel(r));
    const a = attribute('hot-day', years, x, global, { year: 2025, value: 40.5 }, { compareWith: 0, draws: 120 });
    const truth = 1.2 * a.difference;
    return a.intensity.range[0] <= truth && truth <= a.intensity.range[1];
  });
});

describe('change-points', () => {
  const step = (x: number[], size: number) => x.map((v, i) => v + (i >= x.length / 2 ? size : 0));
  const methods = {
    Pettitt: (x: number[]) => pettittChangePoint(x).pValue < 0.05,
    CUSUM: (x: number[]) => cusumChangePoint(x).pValue < 0.05,
  };
  check('Pettitt', '20 years monthly with a seasonal cycle, no change, phi 0.3', 'false positives', [0.01, 0.09], 400, r =>
    pettittChangePoint(monthly(r, 20, 0.3), undefined, undefined, 12).pValue < 0.05);
  for (const [name, found] of Object.entries(methods)) {
    check(name, '50 independent values, no change', 'false positives', [0.01, 0.075], 1500, r => found(draw(r, 50)));
    check(name, '50 values, 1 SD step', 'power', [0.6, 1], 500, r => found(step(draw(r, 50), 1)));
    check(name, '50 values, no change, phi 0.6', 'false positives', [0.01, 0.09], 1500, r => found(ar1(r, 50, 0.6)));
    check(name, '100 values, no change, phi 0.8', 'false positives', [0.01, 0.09], 1500, r => found(ar1(r, 100, 0.8)));
    check(name, '100 values, 1.5 SD step, phi 0.3', 'power', [0.8, 1], 500, r => found(step(ar1(r, 100, 0.3), 1.5)));
  }
});

describe('group comparisons', () => {
  check('One-sample t-test', 'n = 15', 'false positives', FP, 3000, r => oneSampleTTest(draw(r, 15)).pValue < 0.05);
  check('Welch t-test', 'n = 10 and 30, SD 3 and 1', 'false positives', FP, 3000, r =>
    twoSampleTTest(draw(r, 10, 0, 3), draw(r, 30)).pValue < 0.05);
  check('Welch t-test 95% interval', 'n = 10 and 30, SD 3 and 1', 'coverage', COVER, 3000, r => {
    const t = twoSampleTTest(draw(r, 10, 1, 3), draw(r, 30));
    return t.ciLower <= 1 && 1 <= t.ciUpper;
  });
  check('One-way ANOVA', '3 groups of 12, equal spread', 'false positives', FP, 3000, r =>
    oneWayAnova([draw(r, 12), draw(r, 12), draw(r, 12)]).pValue < 0.05);
  check('Benjamini-Hochberg', '40 tests, 10 real effects; share of discoveries that are false', 'false positives',
    [0.02, 0.05], 2000, r => {
      const hit = benjaminiHochberg(draw(r, 40).map((z, i) => normalPValue(z + (i < 10 ? 3.5 : 0)))).significant;
      const all = hit.filter(Boolean).length;
      return all ? hit.slice(10).filter(Boolean).length / all : 0;
    });
});

describe('assumption checks', () => {
  check('Shapiro-Wilk', 'n = 30, normal data', 'false positives', FP, 3000, r => shapiroWilkTest(draw(r, 30))!.p < 0.05);
  check('Shapiro-Wilk', 'n = 30, exponential data', 'power', [0.9, 1], 500, r =>
    shapiroWilkTest(draw(r, 30).map((z, i, a) => (z * z + a[(i + 1) % 30] ** 2) / 2))!.p < 0.05);
  check("D'Agostino-Pearson", 'n = 50, normal data', 'false positives', FP, 3000, r => dagostinoTest(draw(r, 50)).pValue < 0.05);
  check('Grubbs outlier test', 'n = 50, clean normal data', 'false positives', FP, 3000, r =>
    detectOutliers(draw(r, 50), 'grubbs').length > 0);
});

describe('regression and resampling', () => {
  const line = (r: Next, noise: Next) => {
    const x = draw(r, 40);
    return { X: x.map(v => [v]), y: x.map(v => 2 + 0.5 * v + noise()) };
  };
  const covers = (fit: { coefficients: number[]; standardErrors: number[] }) =>
    Math.abs(fit.coefficients[0] - 0.5) <= 2.024 * fit.standardErrors[fit.standardErrors.length - 1];
  check('OLS slope 95% interval', 'n = 40, normal errors', 'coverage', COVER, 1500, r => {
    const { X, y } = line(r, r);
    return covers(multipleOLS(X, y));
  });
  check('Huber slope 95% interval', 'n = 40, heavy-tailed errors (t, 3 df)', 'coverage', COVER, 1000, r => {
    const { X, y } = line(r, () => r() / Math.sqrt((r() ** 2 + r() ** 2 + r() ** 2) / 3));
    return covers(robustIRLS(X, y));
  });
  check('Bootstrap 95% interval of the mean', 'n = 30, normal data', 'coverage', [0.9, 0.975], 600, r => {
    const b = bootstrapCI(draw(r, 30), undefined, 800);
    return b.ciLower <= 0 && 0 <= b.ciUpper;
  });
});

describe('multiverse analysis', () => {
  // Three datasets share their weather; the third starts in 1998.
  for (const phi of [0, 0.3, 0.6]) {
    const [method, setting] = ['Multiverse, all analyses together', `3 datasets, 27-44 years, no trend, phi = ${phi} from year to year`];
    it(`${method}: ${setting}`, async () => {
      const next = normals(9000 + phi * 10);
      const runs = 400;
      let found = 0;
      for (let k = 0; k < runs; k++) {
        const years = ar1(next, 44, phi);
        const months = years.flatMap((v) => Array.from({ length: 12 }, () => 0.4 * v + 0.8 * next()));
        const series = [1981, 1981, 1998].map((first, d) => ({
          name: `D${d}`, version: '', downloadedAt: '',
          monthly: new Map(months.flatMap((v, i): [string, number][] => (1981 + i / 12 >= first ? [[`${1981 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, v + 0.3 * next()]] : []))),
        }));
        const { joint } = await runMultiverse(series, { season: 'all', leastYears: 25, methods: ['yearly-sen', 'yearly-ols'] }, 99);
        if (joint < 0.05) found++;
        if (k % 20 === 0) await new Promise((resolve) => setTimeout(resolve));
      }
      const rate = found / runs;
      checks.push({ method, setting, kind: 'false positives', runs, rate, gate: [0.02, 0.1], verdict: verdictFor('false positives', rate) });
      expect(rate).toBeGreaterThanOrEqual(0.02);
      expect(rate).toBeLessThanOrEqual(0.1);
    });
  }
});

describe('causal links', () => {
  const season = (v: number[]) => v.map((x, i) => (1 + Math.sin(((i % 12) / 6) * Math.PI)) * 5 + x * (1.2 + Math.cos(((i % 12) / 6) * Math.PI)));
  const links = (series: number[][]) => findLinks(series.map((v, i) => ({ name: `S${i}`, values: normalScores(prepare(season(v), 12)) })), 3).links;
  const share = (list: { p: number }[]) => list.filter((l) => l.p < 0.05).length / list.length;
  check('Causal links (PCMCI), single link', '5 unrelated monthly series, 45 years with seasons, phi 0.3-0.9', 'false positives', [0.03, 0.07], 200, (next) =>
    share(links([0.3, 0.5, 0.7, 0.9, 0.6].map((phi) => ar1(next, 540, phi)))));
  check('Causal links (PCMCI), any link of a network', '5 unrelated monthly series, 45 years with seasons, phi 0.9', 'false positives', [0.01, 0.1], 500, (next) =>
    links([1, 2, 3, 4, 5].map(() => ar1(next, 540, 0.9))).some((l) => l.pAdjusted < 0.05));
  /** A driver reaches A after 1 month and B after 3; A and B do not touch each other. */
  const shared = (next: Next) => {
    const d = ar1(next, 540, 0.8);
    const [a, b] = [[0], [0]];
    for (let t = 1; t < 540; t++) { a.push(0.4 * a[t - 1] + 0.3 * d[t - 1] + next()); b.push(0.4 * b[t - 1] + 0.3 * (d[t - 3] ?? 0) + next()); }
    return links([d, a, b]);
  };
  check('Causal links (PCMCI), shared driver', 'links between two series that only share a driver', 'false positives', [0.02, 0.08], 300, (next) =>
    share(shared(next).filter((l) => l.from + l.to === 3)));
  check('Causal links (PCMCI), true link', 'driver to series, 45 years, strength about 0.3', 'power', [0.9, 1], 300, (next) =>
    shared(next).some((l) => l.from === 0 && l.to === 1 && l.lag === 1 && l.pAdjusted < 0.05));
});

afterAll(() => {
  mkdirSync('docs', { recursive: true });
  writeFileSync('docs/validation-frontend.md', toMarkdown(checks));
});
