import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { readFont, textWidth } from '../src/services/figures/font';
import { drawFigure, figureCsv, tickText, ticksFor } from '../src/services/figures/layout';
import { autocorrelation, boxOf, captionFor, chartsFor } from '../src/services/figures/charts';
import { paletteFor } from '../src/services/figures/palette';
import { toPdf, toSvg, withResolution } from '../src/services/figures/scene';
import { panelOf } from '../src/components/Figures/FigureDialog';
import { DIVERGING, NEUTRAL } from '../src/theme/chart';
import { analyzeTrendSafe, processTimeSeries } from '../src/services/statistics';
import { EARTH_VARIABLES } from '../src/services/nasaData';
import type { HotspotRegion } from '../src/types/earthScience';

const load = (name: string) => readFont(new Uint8Array(readFileSync(`public/fonts/arimo-${name}.ttf`)));
const fonts = { regular: load('regular'), bold: load('bold') };
const options = { widthMm: 183, perRow: 2, shape: 0.6, fontSize: 8, titles: true };

// 30 years of 20 + season + 0.5 per decade + small persistent noise; every July warms twice as fast.
let e = 0;
const raw = Array.from({ length: 360 }, (_, i) => {
  const m = i % 12;
  e = 0.6 * e + 0.2 * Math.sin(i * 12.9898 + 4) * Math.cos(i * 78.233);
  return { date: `${1995 + Math.floor(i / 12)}-${String(m + 1).padStart(2, '0')}`, value: i === 100 ? null : 20 + 8 * Math.sin((m / 12) * 2 * Math.PI) + (i / 120) * (m === 6 ? 1 : 0.5) + e };
});
const variable = EARTH_VARIABLES.find((v) => v.id === 'temp_air')!;
const region = { id: 'x', name: 'Dhaka & "Delta"', coordinates: [23.7, 90.4] } as HotspotRegion;
const points = processTimeSeries(raw);
const stats = analyzeTrendSafe(points, 'temp_air', variable.name, variable.unit, region.name, [23.7, 90.4]).result!;
const data = { region, variable, points, stats: { ...stats, provenanceSource: 'NASA POWER', dataVersion: 'v2', downloadedAt: '2026-12-25T00:00:00Z' } };
const charts = chartsFor(data);
const palette = paletteFor('warm', false);

it('reads the widths of Helvetica from the font', () => {
  // Published Helvetica widths: A 667, i 222, 0 556.
  expect(textWidth(fonts.regular, 'A', 1000)).toBeCloseTo(667, 0);
  expect(textWidth(fonts.regular, 'i', 1000)).toBeCloseTo(222, 0);
  expect(textWidth(fonts.regular, '000', 1000)).toBeCloseTo(3 * 556, -1);
  for (const c of '°²³₂−±–≥µ') expect(fonts.regular.glyph(c), c).toBeGreaterThan(0);
});

it('chooses round ticks inside the range', () => {
  expect(ticksFor(-0.93, 1.04, 5)).toEqual([-0.5, 0, 0.5, 1]);
  expect(tickText([-0.5, 0, 0.5])).toEqual(['−0.5', '0.0', '0.5']);
  expect(tickText(ticksFor(1995, 2025, 4))).toEqual(['2000', '2010', '2020']);
  expect(ticksFor(0.198, 0.2, 4).length).toBeGreaterThan(1);
});

it('offers every kind of chart and draws inside the page', () => {
  expect(charts.map((c) => c.id)).toEqual(['series', 'yearly', 'anomalies', 'cycle', 'months', 'boxes', 'decades', 'histogram', 'heatmap', 'stripes', 'acf']);
  for (const widthMm of [89, 183]) for (const grey of [false, true]) for (const c of charts) {
    const scene = drawFigure([c.build(paletteFor('wet', grey))], c.name, fonts, { ...options, widthMm, perRow: 1 });
    for (const m of scene.marks) {
      const at: [number, number][] = m.kind === 'path' ? m.points : [[m.x, m.y]];
      for (const [x, y] of at) {
        expect(x >= -0.5 && x <= scene.width + 0.5 && y >= -0.5 && y <= scene.height + 0.5, `${c.id} ${JSON.stringify(m).slice(0, 200)}`).toBe(true);
      }
      if (m.kind === 'text' && !m.upwards) {
        const w = textWidth(m.bold ? fonts.bold : fonts.regular, m.text, m.size);
        const left = m.x - (m.anchor === 'middle' ? w / 2 : m.anchor === 'end' ? w : 0);
        expect(left >= -0.5 && left + w <= scene.width + 0.5, `${c.id}: ${m.text}`).toBe(true);
      }
    }
  }
});

it('shows the trend that the app reports', () => {
  const panel = charts.find((c) => c.id === 'series')!.build(palette);
  expect(panel.note).toContain(`+${stats.slopePerDecade.toFixed(2)} °C per decade`);
  const line = panel.layers.find((l) => l.label === 'Trend')!;
  if (line.kind !== 'line') throw new Error();
  expect((line.y[359]! - line.y[0]!) / (line.x[359] - line.x[0]) * 10).toBeCloseTo(stats.slopePerDecade, 3);
  const months = charts.find((c) => c.id === 'months')!.build(palette).layers.find((l) => l.kind === 'points')!;
  if (months.kind !== 'points') throw new Error();
  expect(months.y[6]!).toBeGreaterThan(months.y[2]! + 0.3);
});

it('keeps a missing month out of the line and in the caption', () => {
  const caption = captionFor(charts.slice(0, 2), data);
  expect(caption).toContain('(a) Monthly');
  expect(caption).toContain('1 of 360 months have no value');
  expect(caption).toContain('NASA POWER; v2; downloaded 2026-12-25');
  expect(caption).toContain('23.70°N, 90.40°E');
});

it('calculates boxes and autocorrelation', () => {
  expect(boxOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100])).toMatchObject({ median: 6, low: 1, high: 10, outliers: [100] });
  expect(boxOf([1, 2])).toBeNull();
  const wave = processTimeSeries(Array.from({ length: 240 }, (_, i) => ({ date: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, value: Math.floor(i / 12) % 2 ? 1 : -1 }))).map((p) => ({ ...p, trend: 0 }));
  const r = autocorrelation(wave, 24);
  expect(r[11]).toBeCloseTo(-1, 6);
  expect(r[23]).toBeCloseTo(1, 6);
});

it('keeps the season out of the 12-month mean at the ends and at gaps', () => {
  expect(points[5].movingAvg).toBeUndefined();
  expect(points[355].movingAvg).toBeUndefined();
  const season = processTimeSeries(raw.map((r, i) => ({ date: r.date, value: i % 37 === 0 ? null : 10 * Math.sin(((i % 12) / 6) * Math.PI) })));
  for (const p of season) if (p.movingAvg !== undefined) expect(p.movingAvg).toBeCloseTo(0, 5);
  expect(season.filter((p) => p.movingAvg !== undefined).length).toBeGreaterThan(330);
});

it('writes a well-formed SVG and PDF', () => {
  const scene = drawFigure(charts.map((c) => c.build(palette)), 'A <b> & "c" −2', fonts, options);
  const svg = toSvg(scene, fonts);
  expect(svg).toContain('width="183mm"');
  expect(svg).toContain('A &lt;b&gt; &amp; &quot;c&quot;');
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  const pdf = toPdf(scene, fonts);
  const text = Buffer.from(pdf).toString('latin1');
  expect(text).not.toMatch(/NaN|undefined|Infinity/);
  const start = Number(/startxref\n(\d+)/.exec(text)![1]);
  expect(text.slice(start, start + 4)).toBe('xref');
  [...text.slice(start).matchAll(/^(\d{10}) 00000 n /gm)].forEach((m, i) => expect(text.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true));
});

it('writes the resolution into a PNG', () => {
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const out = Buffer.from(withResolution(png, 300));
  expect(out.toString('latin1', 37, 41)).toBe('pHYs');
  expect(out.readUInt32BE(41)).toBe(11811);
  // Known checksum of this chunk, as written by ImageMagick and Pillow.
  expect(out.toString('hex', 50, 54)).toBe('78a53f76');
  expect(out.length).toBe(png.length + 21);
});

it('lists the numbers of a figure', () => {
  const csv = figureCsv([charts[0].build(palette), charts[8].build(palette)]);
  expect(csv.split('\n')[0]).toBe('panel,series,x,y,low,high');
  expect(csv).toContain('b,Jul,2024,');
});

it('turns a chart of the app into a panel', () => {
  const panel = panelOf({ title: 'T', labels: ['A', 'B'], yLabel: 'mm', horizontal: true, series: [{ label: 'x', kind: 'bar', color: '#111111', colors: ['#111111', '#222222'], data: [2, -1] }] }, palette);
  expect(panel.names).toEqual(['A', 'B']);
  expect(panel.layers[0]).toMatchObject({ kind: 'bars', colors: [palette.series[0], palette.series[1]], width: 0.8 });
  const monthly = panelOf({ title: 'T', labels: ['2001-01', '2001-07'], yLabel: 'mm', series: [{ label: 'x', color: '#111111', data: [2, null] }] }, palette);
  expect(monthly.names).toBeUndefined();
  expect((monthly.layers[0] as { x: number[] }).x[1]).toBeCloseTo(2001.5417, 3);
  const scene = drawFigure([panel], 'T', fonts, options);
  expect(scene.marks.filter((m) => m.kind === 'path' && m.fill).length).toBe(2);
});

it('labels the value axis of a horizontal chart, marks zero, and keeps the meaning of colours', () => {
  const chart = {
    title: 'T', labels: ['Dhaka', 'Delhi'], yLabel: 'Change per decade', horizontal: true,
    series: [
      { label: 'Clear rise', kind: 'points' as const, color: DIVERGING[2], data: [1, null], ranges: { low: [0.5, null], high: [1.5, null] } },
      { label: 'Not clear', kind: 'points' as const, color: NEUTRAL, data: [null, 0.1], ranges: { low: [null, -1], high: [null, 1] } },
    ],
  };
  const panel = panelOf(chart, palette);
  expect(panel.layers.map((l) => l.kind)).toEqual(['points', 'points', 'rule']);
  expect(panel.layers[0]).toMatchObject({ color: palette.high, low: [0.5, null] });
  expect(panel.layers[1]).toMatchObject({ color: palette.soft });
  const text = drawFigure([panel], 'T', fonts, options).marks.flatMap((m) => (m.kind === 'text' ? [m.text] : []));
  expect(text).toEqual(expect.arrayContaining(['Change per decade', 'Clear rise', 'Not clear', 'Dhaka']));
});
