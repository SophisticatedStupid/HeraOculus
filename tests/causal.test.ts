import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { causalRecord, networkOf } from '../src/components/ClimateLab/CausalPanel';
import { findLinks, normalScores, prepare } from '../src/services/climate/causal';
import { align, fromTable, usableColumns } from '../src/services/climate/causalData';
import { parseTable } from '../src/services/csvTable';
import { readFont } from '../src/services/figures/font';
import { drawFigure, figureCsv } from '../src/services/figures/layout';
import { networkMarks } from '../src/services/figures/network';
import { normals } from './validation/simulate';

const reference = JSON.parse(readFileSync(new URL('./reference/causal.json', import.meta.url), 'utf8'));
const named = (values: number[][]) => values.map((v, i) => ({ name: `S${i}`, values: v }));

/** A driver with memory that reaches A after 1 step and B after 3, and nothing between A and B. */
function sharedDriver(n = 500) {
  const next = normals(11);
  const [d, a, b]: number[][] = [[0], [0], [0]];
  for (let t = 1; t < n; t++) {
    d.push(0.8 * d[t - 1] + next());
    a.push(0.4 * a[t - 1] + 0.7 * d[t - 1] + next());
    b.push(0.4 * b[t - 1] + 0.7 * (d[t - 3] ?? 0) + next());
  }
  return { d, a, b };
}

describe('causal links', () => {
  it('gives the numbers of Tigramite and statsmodels', () => {
    const r = findLinks(named(reference.values), reference.maxLag);
    expect(r.links).toHaveLength(4 * 3 * 3 + 6);
    for (const l of r.links) {
      expect(l.strength).toBeCloseTo(reference.strength[l.from][l.to][l.lag], 8);
      expect(l.p).toBeCloseTo(reference.p[l.from][l.to][l.lag], 8);
    }
    for (const p of r.pairs) expect(p.f).toBeCloseTo(reference.granger[`${p.from}_${p.to}`], 6);
  });

  it('is not misled by a shared driver, where a test of the pair alone is', () => {
    const { d, a, b } = sharedDriver();
    const r = findLinks(named([d, a, b]), 4);
    const clear = r.links.filter((l) => l.pAdjusted < 0.05).map((l) => `${l.from}>${l.to}@${l.lag}`);
    expect(clear).toEqual(['0>1@1', '0>2@3']);
    expect(r.links.find((l) => l.from === 0 && l.to === 1 && l.lag === 1)!.steady).toBe(true);
    expect(r.pairs.find((p) => p.from === 1 && p.to === 2)!.pAdjusted).toBeLessThan(0.001);
  });

  it('never tests whether a place drives a climate cycle', () => {
    const { d, a, b } = sharedDriver();
    const r = findLinks([{ name: 'Rain', values: a }, { name: 'El Niño', values: d, global: true }, { name: 'Heat', values: b }], 3);
    expect(r.links.some((l) => l.to === 1)).toBe(false);
    expect(r.pairs.some((p) => p.to === 1)).toBe(false);
    expect(r.links.filter((l) => l.lag === 0).map((l) => [l.from, l.to])).toEqual([[1, 0], [0, 2], [1, 2]]);
  });

  it('skips steps whose past has gaps, and explains what it cannot use', () => {
    const { d, a, b } = sharedDriver();
    const gap = a.map((v, i) => (i === 100 ? NaN : v));
    expect(findLinks(named([d, gap, b]), 2).n).toBe(500 - 4 - 5);
    expect(() => findLinks(named([d.slice(0, 50), a.slice(0, 50)]), 3)).toThrow(/Only 44 steps/);
    expect(() => findLinks([{ name: 'Snow', values: d.map(() => 0) }, { name: 'A', values: a }], 2)).toThrow(/Snow never changes/);
    expect(findLinks(named([d, d.map((v, i) => v + 0.01 * b[i])]), 2).twins).toHaveLength(1);
  });

  it('removes seasons and trend, and does not blow up rainless months', () => {
    const next = normals(3);
    const v = Array.from({ length: 480 }, (_, i) => (i % 12 === 0 ? 0.001 * Math.abs(next()) : 10 + 5 * Math.sin((i % 12) / 2) + next()) + 0.01 * i * (i % 12 === 0 ? 0 : 1));
    const p = prepare(v, 12);
    expect(Math.abs(p.reduce((a, b) => a + b, 0))).toBeLessThan(1e-6);
    expect(Math.max(...p.filter((_, i) => i % 12 === 0).map(Math.abs))).toBeLessThan(2);
    expect(normalScores([3, NaN, 1, 1, 100]).map((x) => +x.toFixed(2))).toEqual([0.32, NaN, -0.67, -0.67, 1.15]);
  });
});

describe('data, words and figure', () => {
  it('lines up series of different length and starts in January', () => {
    const r = align([{ name: 'A', values: [], dates: new Map([['2000-03', 1], ['2000-05', 3]]) }, { name: 'B', values: [], dates: new Map([['2000-04', 2]]) }]);
    expect(r.labels).toEqual(['2000-01', '2000-02', '2000-03', '2000-04', '2000-05']);
    expect(r.series.map((s) => s.values)).toEqual([[NaN, NaN, 1, NaN, 3], [NaN, NaN, NaN, 2, NaN]]);
  });

  it('reads yearly tables and refuses daily ones', () => {
    const yearly = parseTable('year,rain,yield\n2000,5,1\n2001,6,2\n2003,7,3\n');
    expect(usableColumns(yearly)).toEqual({ names: ['rain', 'yield'], problem: null });
    const input = fromTable(yearly, ['rain', 'yield'], ['nino34'], null, 'x.csv');
    expect(input.step).toBe('year');
    expect(input.series[0].values).toEqual([5, 6, NaN, 7]);
    expect(usableColumns(parseTable('date,rain\n2000-01-01,5\n2000-01-02,6\n2000-01-03,7\n')).problem).toMatch(/daily rows/);
  });

  it('keeps every word of the figure inside a narrow page', () => {
    const measure = (text: string, size: number) => text.length * size * 0.55;
    const marks = networkMarks({ nodes: ['A', 'B', 'C'], links: [], note: 'Number: months until the effect. 0, no arrow: same month, direction unknown.' }, { left: 0, top: 0, width: 252, height: 200 }, 10, measure, { ink: '', quiet: '', paper: '', positive: '', negative: '' });
    for (const m of marks) if (m.kind === 'text' && !m.anchor) expect(m.x + measure(m.text, m.size)).toBeLessThanOrEqual(252);
  });

  it('writes the findings and draws one arrow per pair and direction', () => {
    const { d, a, b } = sharedDriver();
    const series = [{ name: 'El Niño', values: d, global: true }, { name: 'Rain', values: a }, { name: 'Heat', values: b }];
    const result = findLinks(series, 4);
    const record = causalRecord({ input: { series, step: 'month', labels: [], problems: ['Wind: no data'], source: 'x' }, result, settings: { maxLag: 4, shape: 'ranks' } }, 'Here', false);
    expect(record.findings.join(' ')).toContain('El Niño leads Rain by 1 month: more El Niño, more Rain');
    expect(record.findings.join(' ')).toMatch(/pair alone would also have suggested: .*Rain leads Heat/);
    expect(record.warning).toContain('Wind: no data');
    expect(record.table!.rows).toHaveLength(result.links.length);

    const network = networkOf(result, series, 'month');
    expect(network.links.map((l) => [l.label, l.arrow])).toEqual([['1', true], ['3', true]]);
    const both = networkOf({ ...result, links: result.links.map((l) => ({ ...l, pAdjusted: l.from === 0 && l.to === 1 ? 0 : 1 })) }, series, 'month');
    expect(both.links.map((l) => [l.label, Boolean(l.straight)])).toEqual([['0', true], ['1, 2, 3, 4', false]]);
    const load = (name: string) => readFont(new Uint8Array(readFileSync(`public/fonts/arimo-${name}.ttf`)));
    const panel = { title: 'Links', yLabel: '', layers: [], network: { ...network, positive: '#aa0000', negative: '#0000aa' } };
    const scene = drawFigure([panel], 'Links', { regular: load('regular'), bold: load('bold') }, { widthMm: 89, perRow: 1, shape: 0.8, fontSize: 8, titles: true });
    for (const m of scene.marks) {
      if (m.kind !== 'path') continue;
      for (const [x, y] of m.points) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(scene.width); expect(y).toBeLessThanOrEqual(scene.height); }
    }
    expect(figureCsv([panel])).toContain('El Niño -> Rain');
  });
});
