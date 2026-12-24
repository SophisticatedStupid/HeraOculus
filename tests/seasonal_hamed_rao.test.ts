/**
 * Regression tests for the seasonal Mann-Kendall / Hamed-Rao implementation.
 *
 * These tests target the temporal-indexing defect in the Hamed-Rao
 * autocorrelation calculation: observations must be keyed by their original
 * array index (year + season), NOT by year alone, and the autocorrelation may
 * only pair observations of the SAME season separated by the correct temporal
 * lag (e.g. January with January one year later).  January must never be
 * correlated with February merely because they fall in adjacent years.
 *
 * Vitest runs these under Node; no live network is required.
 */
import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  hamedRaoCorrection,
  seasonalMannKendall,
} from '../src/services/statistics/timeseries';

const SEASON_LENGTH = 12;

/** Deterministic LCG in [-0.5, 0.5). */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

/** Build a complete monthly series (values[i]: year=floor(i/12), season=i%12). */
function buildMonthly(
  nYears: number,
  value: (year: number, month: number) => number
): number[] {
  const vals: number[] = [];
  for (let y = 0; y < nYears; y++) {
    for (let m = 0; m < SEASON_LENGTH; m++) {
      vals.push(value(y, m));
    }
  }
  return vals;
}

describe('seasonal Mann-Kendall / Hamed-Rao temporal indexing', () => {
  it('independent seasonal observations are not flagged as a trend', () => {
    const rand = lcg(7); // one generator: calling lcg(7)() per value gives a constant series
    const vals = buildMonthly(20, rand);
    expect(new Set(vals).size).toBeGreaterThan(200);
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(hr.pValue).toBeGreaterThan(0.05);
    // Independent data => no autocorrelation correction applied.
    expect(hr.autocorrelationCorrection).toBeUndefined();
  });

  it('complete monthly series with a monotonic trend is significant', () => {
    const vals = buildMonthly(20, (y) => y + 0.05 * y);
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(Math.abs(hr.z)).toBeGreaterThan(2);
    expect(hr.pValue).toBeLessThan(0.05);
    expect(hr.s).not.toBe(0);
  });

  it('strong seasonal structure without a trend is not significant', () => {
    const rand = lcg(11);
    const vals = buildMonthly(20, (y, m) =>
      10 + 5 * Math.sin((2 * Math.PI * m) / SEASON_LENGTH) + 0.5 * rand()
    );
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(hr.pValue).toBeGreaterThan(0.05);
  });

  it('autocorrelated seasonal observations inflate the variance', () => {
    const vals: number[] = [];
    let state = 0;
    const rand = lcg(12345);
    for (let i = 0; i < 180; i++) {
      state = 0.85 * state + rand() * 2.0;
      vals.push(4 * Math.cos((2 * Math.PI * (i % 12)) / 12) + state);
    }
    const std = seasonalMannKendall(vals, SEASON_LENGTH, 'standard');
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(hr.varS).toBeGreaterThanOrEqual(std.varS);
  });

  it('missing months are skipped without creating spurious pairs', () => {
    const vals = buildMonthly(20, (y, m) => y + 0.1 * m + lcg(5)());
    for (let y = 0; y < 20; y++) {
      vals[y * 12 + 0] = NaN; // January of every year
      if (y % 2 === 0) vals[y * 12 + 6] = NaN; // July of even years
    }
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(Number.isFinite(hr.varS)).toBe(true);
    expect(Number.isFinite(hr.z)).toBe(true);
    expect(hr.pValue).toBeGreaterThanOrEqual(0);
    expect(hr.pValue).toBeLessThanOrEqual(1);
    expect(hr.s).toBeDefined();
  });

  it('missing entire years are handled without crashing', () => {
    const vals = buildMonthly(20, (y, m) => y + 0.1 * m + lcg(3)());
    // Blank out years 5 and 12 entirely.
    for (const y of [5, 12]) {
      for (let m = 0; m < SEASON_LENGTH; m++) vals[y * 12 + m] = NaN;
    }
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(Number.isFinite(hr.varS)).toBe(true);
    expect(Number.isFinite(hr.z)).toBe(true);
    expect(hr.pValue).toBeGreaterThanOrEqual(0);
    expect(hr.pValue).toBeLessThanOrEqual(1);
  });

  /** 40 years in which January carries over to the next January, and so on. */
  function yearToYearPersistence(): number[] {
    const rand = lcg(999);
    const state = new Array<number>(SEASON_LENGTH).fill(0);
    return buildMonthly(40, (_, m) => (state[m] = 0.8 * state[m] + rand()));
  }

  it('year-to-year persistence within a season inflates the variance', () => {
    const vals = yearToYearPersistence();
    const std = seasonalMannKendall(vals, SEASON_LENGTH, 'standard');
    const hr = hamedRaoCorrection(vals, SEASON_LENGTH);
    expect(hr.varS).toBeGreaterThan(1.5 * std.varS);
    expect(hr.hamedRaoRhoDiagnostic?.[0]).toBeGreaterThan(0.4);
  });

  it('observations of different seasons are never paired', () => {
    // Permuting the years of each month independently destroys same-month
    // persistence but keeps every value in its own calendar month.
    const vals = yearToYearPersistence();
    const rand = lcg(5);
    const shuffled = [...vals];
    for (let m = 0; m < SEASON_LENGTH; m++) {
      for (let y = 39; y > 0; y--) {
        const k = Math.floor((rand() + 0.5) * (y + 1));
        const [a, b] = [y * SEASON_LENGTH + m, k * SEASON_LENGTH + m];
        [shuffled[a], shuffled[b]] = [shuffled[b], shuffled[a]];
      }
    }
    expect(Math.abs(hamedRaoCorrection(shuffled, SEASON_LENGTH).hamedRaoRhoDiagnostic![0])).toBeLessThan(0.15);
  });

  it('the seasonal cycle itself does not change the result', () => {
    // The earlier implementation ranked all months together, mistook the annual
    // cycle for persistence and lost almost all power to detect a trend.
    const rand = lcg(2024);
    const noise = buildMonthly(20, (y) => 0.03 * y + rand());
    const withCycle = noise.map((v, i) => v + 50 * Math.sin((2 * Math.PI * i) / 12));
    const a = hamedRaoCorrection(noise, SEASON_LENGTH);
    const b = hamedRaoCorrection(withCycle, SEASON_LENGTH);
    expect(b.s).toBe(a.s);
    expect(b.varS).toBeCloseTo(a.varS, 6);
    expect(b.pValue).toBeLessThan(0.001);
  });
});
