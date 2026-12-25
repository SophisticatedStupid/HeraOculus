import { describe, expect, it } from 'vitest';
import type { CountryCells } from '../src/services/connectors/powerCountry';
import { rankAreas, trendMap, yearFrames, yearlyMeans } from '../src/services/climate/maps';
import { csvCell, recordCsv } from '../src/services/results';
import { normals } from './validation/simulate';

const dates = Array.from({ length: 35 * 12 + 5 }, (_, i) => `${1991 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
function grid(slope: (cell: number) => number, seed: number, count = 40): CountryCells {
  const next = normals(seed);
  return {
    parameter: 'T2M', dates, totalWeight: count, gridLabel: 'test', latStep: 0.5, lonStep: 0.625, dataVersion: '', downloadedAt: '',
    cells: Array.from({ length: count }, (_, c) => ({ lat: c / 2, lon: 0, weight: 1, values: dates.map((_d, i) => 20 + (slope(c) * i) / 120 + next()) })),
  };
}

describe('trend maps', () => {
  it('averages complete years only', () => {
    const y = yearlyMeans(dates, dates.map((_, i) => (i === 14 ? null : 5)));
    expect(y.years).toHaveLength(35); // the unfinished last year is dropped
    expect(y.values[1]).toBeNaN();
    expect(y.values[0]).toBe(5);
  });
  it('marks the cells that change and, over many cells, almost none that do not', async () => {
    const m = await trendMap(grid((c) => (c < 20 ? 1 : 0), 3));
    expect(m.rising).toBeGreaterThan(0.45);
    expect(m.rising).toBeLessThan(0.6);
    expect(m.rising + m.falling + m.unclear).toBeCloseTo(1);
    const none = await trendMap(grid(() => 0, 4, 100));
    expect(none.rising + none.falling).toBeLessThan(0.05);
  });
  it('reports a jump, but not a steady trend, as a jump', async () => {
    const steady = await trendMap(grid(() => 1, 5));
    expect(steady.jumping).toBeLessThan(0.15);
    const g = grid(() => 0, 6);
    g.cells.forEach((c) => { c.values = c.values.map((v, i) => v + (i >= 15 * 12 ? 2 : 0)); });
    const jump = await trendMap(g);
    expect(jump.jumping).toBeGreaterThan(0.8);
  });
  it('gives anomalies that average zero over the base years', () => {
    const f = yearFrames(grid(() => 0.5, 7, 5));
    const base = f.years.flatMap((y, t) => (y >= 1991 && y <= 2020 ? [f.frames[t][2]] : []));
    expect(base.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 8);
    expect(f.limit).toBeGreaterThan(0);
  });
});

describe('ranking', () => {
  it('is certain where trends differ and uncertain where they do not', () => {
    const next = normals(9);
    const years = Array.from({ length: 35 }, (_, i) => 1991 + i);
    const make = (name: string, slope: number) => ({ name, years, values: years.map((_, i) => slope * i + 0.3 * next()) });
    const rows = rankAreas([make('flat a', 0), make('fast', 0.2), make('flat b', 0.001)]);
    expect(rows[0].name).toBe('fast');
    expect(rows[0].rankRange).toEqual([1, 1]);
    expect(rows[1].rankRange).toEqual([2, 3]);
  });
});

describe('CSV of a result', () => {
  it('quotes text and defuses formulas, but leaves negative numbers alone', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('-0.5')).toBe('-0.5');
    expect(csvCell(-0.5)).toBe('-0.5');
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    const csv = recordCsv({ kind: 'x', title: '', place: 'Dhaka, BD', findings: [], method: '', limits: [], references: [], table: { columns: ['a'], rows: [[1]] }, source: 's', dataVersion: 'v', downloadedAt: '2026-01-02T00:00:00Z' });
    expect(csv).toBe('a,Place,Data_Source,Data_Version,Downloaded_On\n1,"Dhaka, BD",s,v,2026-01-02\n');
  });
});
