import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { choicesOf, specificationPanels } from '../src/components/Evidence/SpecificationChart';
import { multiverseRecord } from '../src/components/Evidence/MultiversePanel';
import type { DatasetSeries } from '../src/services/climate/datasets';
import { estimate, influenceOf, medianOf, MethodId, METHODS, runMultiverse, Specification, toGrid, weightedQuantile } from '../src/services/climate/multiverse';
import { readFont } from '../src/services/figures/font';
import { drawFigure, figureCsv } from '../src/services/figures/layout';
import { paletteFor } from '../src/services/figures/palette';
import { answer } from '../src/services/questions';
import { normals } from './validation/simulate';

const ALL = Object.keys(METHODS) as MethodId[];
const make = (name: string, value: (year: number, month: number) => number, first = 1981, last = 2024): DatasetSeries => ({
  name, version: 'v1', downloadedAt: '2026-12-25T00:00:00Z',
  monthly: new Map(Array.from({ length: (last - first + 1) * 12 }, (_, i) => {
    const [y, m] = [first + Math.floor(i / 12), (i % 12) + 1];
    return [`${y}-${String(m).padStart(2, '0')}`, value(y, m)] as [string, number];
  })),
});
/** Datasets that share their weather, with a trend per decade. */
function world(seed: number, trends: number[], firsts = trends.map(() => 1981)) {
  const next = normals(seed);
  const weather = Array.from({ length: 44 }, () => 0.3 * next());
  return trends.map((t, k) => make(`Data ${k + 1}`, (y, m) => 20 + 8 * Math.sin((m * Math.PI) / 6) + weather[y - 1981] + (t * (y + (m - 0.5) / 12 - 2002)) / 10 + 0.3 * next(), firsts[k]));
}
const options = { season: 'all' as const, leastYears: 20, methods: ALL };

describe('estimates', () => {
  it('give the exact rate of a straight line with every method', () => {
    const grid = toGrid(make('line', (y, m) => m * 3 + (y - 1981) * 0.05), 'all')!;
    for (const method of ALL) {
      const e = estimate(grid.anomalies, method, 12)!;
      // Steps at new year give monthly least squares a slightly smaller slope.
      expect(e.perDecade, method).toBeCloseTo(0.5, 2);
      expect(e.p, method).toBeLessThan(0.001);
    }
  });
  it('count December to the next winter and leave out other months', () => {
    const grid = toGrid(make('winter', (y, m) => (m === 12 ? y + 1 : [1, 2].includes(m) ? y : 1e6)), 'DJF')!;
    // Winter 1981 lacks its December but still has two of three months.
    expect(grid.firstYear).toBe(1981);
    expect(grid.firstYear + grid.years - 1).toBe(2024);
    expect(estimate(grid.anomalies, 'yearly-sen', 3)!.perDecade).toBeCloseTo(10, 6);
    expect(estimate(grid.anomalies, 'monthly-kendall', 3)!.perDecade).toBeCloseTo(10, 0);
  });
  it('find medians and weighted quantiles', () => {
    const next = normals(3);
    for (const n of [1, 2, 7, 100, 101]) {
      const v = Array.from({ length: n }, () => Math.round(next() * 5));
      const sorted = [...v].sort((a, b) => a - b);
      expect(medianOf(Float64Array.from(v))).toBe((sorted[Math.floor((n - 1) / 2)] + sorted[Math.ceil((n - 1) / 2)]) / 2);
    }
    expect(weightedQuantile([3, 1, 2, 4], [1, 1, 1, 1], 0.5)).toBe(2.5);
    expect(weightedQuantile([1, 2, 3], [0.8, 0.1, 0.1], 0.5)).toBe(1);
  });
});

describe('multiverse', () => {
  it('calls a strong shared trend robust, and gives each dataset the same weight', async () => {
    const m = await runMultiverse(world(1, [0.6, 0.6, 0.6], [1981, 1981, 1998]), options, 199);
    expect(m.verdict).toBe('robust');
    expect(m.median).toBeGreaterThan(0.5);
    expect(m.median).toBeLessThan(0.7);
    expect(m.joint).toBeLessThan(0.02);
    expect(m.specs.map((s) => s.perDecade)).toEqual(m.specs.map((s) => s.perDecade).sort((a, b) => a - b));
    for (const name of ['Data 1', 'Data 3']) expect(m.specs.filter((s) => s.dataset === name).reduce((a, s) => a + s.weight, 0)).toBeCloseTo(1 / 3, 9);
    expect(m.specs.every((s) => s.to - s.from + 1 >= 20)).toBe(true);
    expect(m.specs.filter((s) => s.dataset === 'Data 3').every((s) => s.from >= 1998)).toBe(true);
    expect(m.influence.reduce((a, x) => a + x.share, 0) + m.interplay).toBeCloseTo(1, 6);
    expect(await runMultiverse(world(1, [0.6, 0.6, 0.6], [1981, 1981, 1998]), options, 199)).toEqual(m);
  });
  it('finds nothing convincing without a trend', async () => {
    const m = await runMultiverse(world(5, [0, 0]), options, 199);
    expect(m.verdict).toBe('none');
    expect(m.joint).toBeGreaterThan(0.05);
  });
  it('names the dataset when the datasets contradict each other', async () => {
    const m = await runMultiverse(world(2, [0.6, -0.2]), { ...options, methods: ['yearly-sen', 'yearly-ols'] }, 199);
    expect(['depends', 'none']).toContain(m.verdict);
    expect(m.influence[0].factor).toBe('dataset');
    expect(m.influence[0].share).toBeGreaterThan(0.8);
  });
  it('leaves out records that are too short or ended long ago, and says so', async () => {
    const [a] = world(4, [0.3]);
    const m = await runMultiverse([a, make('Short', (y) => y, 2015), make('Closed', (y) => y, 1981, 2010)], { ...options, methods: ['yearly-sen'] }, 19);
    expect(m.excluded).toEqual(['Short (only 10 usable years)', 'Closed (ends in 2010)']);
    expect(new Set(m.specs.map((s) => s.dataset))).toEqual(new Set(['Data 1']));
    await expect(runMultiverse([make('Short', (y) => y, 2015)], options)).rejects.toThrow('No dataset has 20 usable years');
  });
  it('splits the influence exactly for choices that add up', () => {
    const specs = ['A', 'B'].flatMap((dataset, i) => [2000, 2003].map((from, k): Specification => ({ dataset, from, to: 2024, method: 'yearly-sen', perDecade: 3 * i + k, low: 0, high: 0, p: 1, weight: 0.25 })));
    const { influence, interplay } = influenceOf(specs);
    expect(influence.map((x) => x.factor)).toEqual(['dataset', 'from']);
    expect(influence[0].share).toBeCloseTo(0.9, 9);
    expect(influence[1].share).toBeCloseTo(0.1, 9);
    expect(interplay).toBeCloseTo(0, 9);
  });
});

it('makes a record and a figure from the same numbers', async () => {
  const m = await runMultiverse(world(1, [0.6, 0.6]), { ...options, methods: ['yearly-sen', 'monthly-ols'] }, 99);
  const record = multiverseRecord(m, 'tmean', { name: 'Dhaka' }, [], [{ name: 'Data 1', version: 'v1', downloadedAt: '2026-12-25', caution: 'Caution: a jump.' }]);
  expect(record.table.rows).toHaveLength(m.specs.length);
  expect(record.warning).toBe('Data 1: Caution: a jump.');
  expect(record.findings[0]).toContain('rise holds');
  expect(record.bangla![0]).toContain('মজবুত');
  expect(record.table.rows[0]).toHaveLength(record.table.columns.length);

  const groups = choicesOf(m.specs);
  // Every analysis has exactly one mark in each group.
  for (const g of groups) m.specs.forEach((_, i) => expect(g.filter((c) => c.on[i])).toHaveLength(1));
  const load = (name: string) => readFont(new Uint8Array(readFileSync(`public/fonts/arimo-${name}.ttf`)));
  const panels = specificationPanels(m, 'All', 'Change', paletteFor('warm', false));
  const scene = drawFigure(panels, 'x', { regular: load('regular'), bold: load('bold') }, { widthMm: 89, perRow: 1, shape: 0.6, fontSize: 8, titles: true });
  const text = scene.marks.flatMap((k) => (k.kind === 'text' ? [k] : []));
  for (const c of groups.flat()) expect(text.map((t) => t.text)).toContain(c.name);
  for (const k of scene.marks) for (const [x, y] of k.kind === 'path' ? k.points : [[k.x, k.y]]) {
    expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(scene.width);
    expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(scene.height);
  }
  expect(figureCsv(panels).split('\n').filter((l) => l.includes('choice: Yearly, Theil-Sen')).length).toBe(m.specs.filter((s) => s.method === 'yearly-sen').length);
});

it('answers a question about robustness with this analysis', () => {
  expect(answer('Is the warming trend robust?', []).topic?.kind).toBe('multiverse');
});
