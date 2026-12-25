import { describe, expect, it } from 'vitest';
import { compareWithGrid, distanceKm, parseStationCsv } from '../src/services/climate/stations';
import { compareDatasets, type DatasetSeries } from '../src/services/climate/datasets';
import { normals } from './validation/simulate';

const DAYS: string[] = [];
for (let t = Date.UTC(1985, 0, 1); t < Date.UTC(2025, 0, 1); t += 86_400_000) DAYS.push(new Date(t).toISOString().slice(0, 10));

describe('stations', () => {
  it('reads GHCN-Daily, leaving out values that failed quality control and early years', () => {
    const d = parseStationCsv('ID,DATE,ELEMENT,DATA_VALUE,M_FLAG,Q_FLAG,S_FLAG,OBS_TIME\nX,19800101,TMAX,300,,,S,\nX,19900101,TMAX,305,,,S,\nX,19900102,TMAX,999,,X,S,\nX,19900101,PRCP,12,,,S,\nX,19900103,TMIN,-9999,,,S,\nX,19900103,SNOW,5,,,S,');
    expect(d.tmax).toEqual({ '1990-01-01': 30.5 });
    expect(d.rain['1990-01-01']).toBeCloseTo(1.2);
    expect(d.tmin).toEqual({});
  });
  it('measures distance', () => expect(distanceKm(23.8, 90.4, 22.57, 88.36)).toBeCloseTo(249, -1)); // Dhaka to Kolkata

  const make = (seed: number, change: (i: number) => number) => {
    const next = normals(seed);
    const weather = DAYS.map((_, i) => 25 + 6 * Math.sin(i / 58.1) + 2 * next());
    const station = Object.fromEntries(DAYS.flatMap((d, i) => (i % 3 === 0 && i % 2 === 0 ? [] : [[d, weather[i] + 0.5 * next()]])));
    return compareWithGrid(station, DAYS, weather.map((v, i) => v - 1.5 + change(i)), 'tmax');
  };
  it('accepts a steady offset and finds a jump of one dataset', () => {
    const fine = make(1, () => 0);
    expect(fine.bias.value).toBeCloseTo(-1.5, 1);
    expect(fine.bias.range[0]).toBeLessThan(-1.5 + 0.05);
    expect(fine.differenceJump).toBeNull();
    expect(fine.verdict).toBe('agree');
    expect(fine.correlation).toBeGreaterThan(0.9);
    const broken = make(2, (i) => (DAYS[i] >= '2000-01-01' ? -1 : 0));
    expect(Math.abs(broken.differenceJump!.year - 2000)).toBeLessThanOrEqual(1);
    expect(broken.verdict).toBe('disagree');
    expect(broken.differenceJump!.size).toBeCloseTo(-1, 1);
  });
  it('does not call a noisy record agreement', () => {
    const next = normals(4);
    let slow = 0;
    const noise = DAYS.map(() => (slow = 0.999 * slow + 0.06 * next()));
    const station = Object.fromEntries(DAYS.map((d, i) => [d, 20 + noise[i]]));
    expect(compareWithGrid(station, DAYS, DAYS.map(() => 20 + 0.1 * next()), 'tmax').verdict).not.toBe('agree');
  });
  it('refuses a comparison with too few shared months', () => {
    expect(() => compareWithGrid({ '1990-01-01': 3 }, DAYS, DAYS.map(() => 1), 'tmax')).toThrow('At least 60');
  });
});

describe('agreement between datasets', () => {
  const series = (name: string, seed: number, slope: number, from = 1985): DatasetSeries => {
    const next = normals(seed);
    const monthly = new Map<string, number>();
    for (let y = from; y < 2025; y++) for (let m = 1; m <= 12; m++) monthly.set(`${y}-${String(m).padStart(2, '0')}`, 20 + m + slope * (y - from) + 0.5 * next());
    return { name, version: '', downloadedAt: '', monthly };
  };
  it('gives a verdict from the trends and their ranges', () => {
    expect(compareDatasets([series('a', 1, 0.05), series('b', 2, 0.05)]).verdict).toBe('agree');
    expect(compareDatasets([series('a', 1, 0.05), series('b', 2, -0.05)]).verdict).toBe('disagree');
    expect(compareDatasets([series('a', 1, 0.05), series('b', 2, 0.15)]).verdict).toBe('disagree');
    expect(['unclear', 'direction']).toContain(compareDatasets([series('a', 5, 0), series('b', 6, 0)]).verdict);
  });
  it('uses only the shared years, and names datasets that are too short', () => {
    const r = compareDatasets([series('a', 1, 0), series('b', 2, 0, 1998), series('short', 3, 0, 2018)]);
    expect(r.years[0]).toBe(1998);
    expect(r.excluded[0]).toContain('short');
  });
});
