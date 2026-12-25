/** Turns panels of data into a finished drawing. All sizes are in points. */
import { Font, Fonts, textWidth } from './font';
import { Mark, POINTS_PER_MM, Scene } from './scene';
import { Network, networkMarks } from './network';
import { mix, tint } from './palette';

type Values = (number | null)[];
export interface Box { q1: number; median: number; q3: number; low: number; high: number; outliers: number[] }
export type Layer =
  | { kind: 'line'; label?: string; x: number[]; y: Values; color: string; width?: number; dash?: number[] }
  | { kind: 'band'; label?: string; x: number[]; low: Values; high: Values; color: string }
  | { kind: 'bars'; label?: string; x: number[]; y: Values; color: string; colors?: string[]; width: number }
  | { kind: 'points'; label?: string; x: number[]; y: Values; color: string; colors?: string[]; shape?: 'circle' | 'square'; hollow?: boolean[]; low?: Values; high?: Values }
  | { kind: 'boxes'; label?: string; x: number[]; boxes: (Box | null)[]; color: string }
  /** One coloured field per value; row 0 is at the bottom. */
  | { kind: 'cells'; label?: string; x: number[]; rows: Values[]; colour: (value: number) => string; limit: number; unit: string }
  | { kind: 'rule'; label?: string; y: number; dash?: number[] };

export interface Panel {
  title: string;
  yLabel: string;
  xLabel?: string;
  /** Names for x = 0, 1, 2 …; without them x is a number, usually a year. */
  names?: string[];
  /** Names for the rows of `cells`. */
  rowNames?: string[];
  /** The names go down the side and the bars to the right. */
  horizontal?: boolean;
  logarithmic?: boolean;
  /** Short text over the plot, such as the trend. */
  note?: string;
  layers: Layer[];
  /** Rows of marks under the plot, in groups: which choices were made for each step of x from its first value. */
  choices?: Choice[][];
  /** Circles and arrows in place of axes, with the colours for positive and negative. */
  network?: Network & { positive: string; negative: string };
}
export interface Choice { name: string; on: boolean[] }

const choiceRow = (fontSize: number) => Math.max(5, fontSize - 1) * 1.25;
const choicesHeight = (panel: Panel, fontSize: number) => (panel.choices ?? []).reduce((a, group) => a + (group.length + 0.5) * choiceRow(fontSize), 0);

export interface FigureOptions {
  widthMm: number;
  perRow: number;
  /** Height of a panel as a share of its width. */
  shape: number;
  fontSize: number;
  titles: boolean;
}

/** Round steps that cover a range with about `count` intervals. */
export function ticksFor(min: number, max: number, count: number): number[] {
  const rough = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough * 0.999) ?? 10 * power;
  const out: number[] = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k++) out.push(+(k * step).toPrecision(12));
  return out;
}

export function tickText(ticks: number[]): string[] {
  const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : Math.abs(ticks[0] ?? 1);
  const digits = Math.min(8, Math.max(0, -Math.floor(Math.log10(step || 1) + 1e-9)));
  const text = ticks.map((t) => t.toFixed(digits).replace('-', '\u2212'));
  return text.map((t) => (/^\u22120(\.0+)?$/.test(t) ? t.slice(1) : t));
}

const present = (values: Values) => values.filter((v): v is number => v !== null && Number.isFinite(v));

function rangeOf(panel: Panel): [number, number] {
  const values = panel.layers.flatMap((l): number[] => {
    switch (l.kind) {
      case 'line': return present(l.y);
      case 'band': return present([...l.low, ...l.high]);
      case 'bars': return [0, ...present(l.y)];
      case 'points': return present([...l.y, ...(l.low ?? []), ...(l.high ?? [])]);
      case 'boxes': return l.boxes.flatMap((b) => (b ? [b.low, b.high, ...b.outliers] : []));
      case 'cells': return [];
      case 'rule': return [l.y];
    }
  });
  if (values.length === 0) return [0, 1];
  const low = values.reduce((a, b) => Math.min(a, b));
  const high = values.reduce((a, b) => Math.max(a, b));
  const spare = (high - low || Math.abs(high) || 1) * 0.05;
  const bars = panel.layers.some((l) => l.kind === 'bars');
  return [bars && low === 0 ? 0 : low - spare, bars && high === 0 ? 0 : high + spare];
}

function wrap(font: Font, text: string, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && textWidth(font, `${last} ${word}`, size) <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

function shorten(font: Font, text: string, size: number, width: number): string {
  if (textWidth(font, text, size) <= width) return text;
  let end = text.length;
  while (end > 1 && textWidth(font, `${text.slice(0, end)}…`, size) > width) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

const AXIS = 0.6;
const GRID = '#e6e6e6';

function drawPanel(panel: Panel, letter: string, left: number, top: number, width: number, fullHeight: number, fonts: Fonts, o: FigureOptions): Mark[] {
  const height = fullHeight - choicesHeight(panel, o.fontSize);
  const back: Mark[] = [];
  const marks: Mark[] = [];
  const size = o.fontSize;
  const small = Math.max(5, size - 1);
  const ink = '#1a1a1a';
  const measure = (text: string) => textWidth(fonts.regular, text, small);
  const cells = panel.layers.find((l) => l.kind === 'cells');
  const { horizontal = false, logarithmic = false, names } = panel;

  // Above the plot: letter and title, note, legend.
  let y = top + size;
  const indent = letter ? size * 1.8 : 0;
  if (letter) marks.push({ kind: 'text', x: left, y, text: `(${letter})`, size, bold: true });
  if (o.titles) {
    for (const line of wrap(fonts.bold, panel.title, size, width - indent)) {
      marks.push({ kind: 'text', x: left + indent, y, text: line, size, bold: true });
      y += size * 1.2;
    }
  }
  if (panel.note) {
    for (const line of wrap(fonts.regular, panel.note, small, width - indent)) {
      marks.push({ kind: 'text', x: left + indent, y, text: line, size: small });
      y += small * 1.25;
    }
  }
  const named = panel.layers.filter((l) => l.label);
  if (named.length > 0 && !cells) {
    let x = left + indent;
    for (const l of named) {
      const wide = 16 + measure(l.label!) + 10;
      if (x > left + indent && x + wide - 10 > left + width) {
        x = left + indent;
        y += small * 1.35;
      }
      const middle = y - small * 0.32;
      if (l.kind === 'line' || l.kind === 'rule') marks.push({ kind: 'path', points: [[x, middle], [x + 13, middle]], stroke: l.kind === 'line' ? l.color : ink, width: l.kind === 'line' ? l.width ?? 1 : 0.6, dash: l.dash });
      else if (l.kind === 'points') marks.push(...dot(x + 6.5, middle, l.color, l.shape, false));
      else if (l.kind !== 'cells') marks.push({ kind: 'path', points: [[x + 2, middle - 3], [x + 13, middle - 3], [x + 13, middle + 3], [x + 2, middle + 3]], closed: true, fill: l.kind === 'band' ? tint(l.color) : l.color });
      marks.push({ kind: 'text', x: x + 16, y, text: l.label!, size: small });
      x += wide;
    }
    y += small * 1.35;
  } else if (letter && y === top + size) y += size * 0.4;
  const plotTop = Math.max(top + 4, y - size * 0.5);

  if (panel.network) {
    const { positive, negative } = panel.network;
    const frame = { left, top: plotTop, width, height: top + height - plotTop };
    return [...marks, ...networkMarks(panel.network, frame, size, (text, s) => textWidth(fonts.bold, text, s), { ink, quiet: mix(ink, '#ffffff', 0.35), paper: '#ffffff', positive, negative })];
  }

  // Room for the text around the plot.
  const [low, high] = rangeOf(panel);
  const [labelX, labelY] = horizontal ? [panel.yLabel, panel.xLabel] : [panel.xLabel, panel.yLabel];
  const xText = labelX ? size * 1.35 : 0;
  const bottom = top + height - xText - small * 1.6;
  const valueTicks = (length: number, each: number) => {
    if (logarithmic) {
      const t: number[] = [];
      for (let e = Math.ceil(Math.log10(low) - 1e-9); 10 ** e <= high; e++) t.push(10 ** e);
      if (t.length > 1) return t;
    }
    return ticksFor(low, high, Math.max(2, Math.min(7, Math.floor(length / each))));
  };
  const rowNames = panel.rowNames ?? [];
  const sideNames = horizontal ? (names ?? []).map((n) => shorten(fonts.regular, n, small, width * 0.38)) : rowNames;
  const yTicks = horizontal || cells ? [] : valueTicks(bottom - plotTop, size * 2.6);
  const yTexts = logarithmic ? yTicks.map(String) : tickText(yTicks);
  const choiceNames = (panel.choices ?? []).flat().map((c) => shorten(fonts.regular, c.name, small, width * 0.32));
  const widest = Math.max(0, ...[...(horizontal || cells ? sideNames : yTexts), ...choiceNames].map(measure));
  const plotLeft = left + (labelY ? size * 1.5 : 0) + widest + 5;
  const plotRight = left + width - (cells ? small * 5.2 : 4);
  const w = plotRight - plotLeft;
  const h = bottom - plotTop;

  // From data to paper.
  const xs = panel.layers.flatMap((l) => ('x' in l ? l.x : []));
  const half = Math.max(0, ...panel.layers.map((l) => (l.kind === 'bars' ? l.width / 2 : l.kind === 'cells' ? 0.5 : 0)));
  const [x0, x1] = names
    ? [-0.5, names.length - 0.5]
    : [xs.reduce((a, b) => Math.min(a, b), Infinity) - half, xs.reduce((a, b) => Math.max(a, b), -Infinity) + half];
  const across = (v: number) => (v - x0) / (x1 - x0 || 1);
  const along = logarithmic ? (v: number) => Math.log(v / low) / Math.log(high / low) : (v: number) => (v - low) / (high - low);
  const at = (x: number, v: number): [number, number] =>
    horizontal ? [plotLeft + along(v) * w, plotTop + across(x) * h] : [plotLeft + across(x) * w, bottom - along(v) * h];
  const field = (xa: number, xb: number, va: number, vb: number): [number, number][] => [at(xa, va), at(xb, va), at(xb, vb), at(xa, vb)];

  // Axes.
  if (horizontal) {
    const ticks = valueTicks(w, size * 5);
    tickText(ticks).forEach((text, i) => {
      const x = plotLeft + along(ticks[i]) * w;
      back.push({ kind: 'path', points: [[x, plotTop], [x, bottom]], stroke: GRID, width: 0.5 });
      marks.push({ kind: 'text', x, y: bottom + small * 1.25, text, size: small, anchor: 'middle' });
    });
    sideNames.forEach((text, i) => marks.push({ kind: 'text', x: plotLeft - 4, y: plotTop + across(i) * h + small * 0.35, text, size: small, anchor: 'end' }));
  } else {
    yTicks.forEach((t, i) => {
      const [, ty] = at(x0, t);
      back.push({ kind: 'path', points: [[plotLeft, ty], [plotRight, ty]], stroke: GRID, width: 0.5 });
      marks.push({ kind: 'path', points: [[plotLeft - 2.5, ty], [plotLeft, ty]], stroke: ink, width: AXIS });
      marks.push({ kind: 'text', x: plotLeft - 4.5, y: ty + small * 0.35, text: yTexts[i], size: small, anchor: 'end' });
    });
    if (cells) sideNames.forEach((text, i) => marks.push({ kind: 'text', x: plotLeft - 4.5, y: bottom - ((i + 0.5) / rowNames.length) * h + small * 0.35, text, size: small, anchor: 'end' }));
    // Text never overlaps: names are thinned, and years are whole numbers.
    const widestName = Math.max(1, ...(names ?? []).map(measure));
    const every = names ? Math.max(1, Math.ceil(((widestName + 5) * names.length) / w)) : 1;
    const ticks = names ? names.map((_, i) => i).filter((i) => i % every === 0) : ticksFor(x0, x1, Math.max(2, Math.floor(w / (small * 4.2))));
    const texts = names ? ticks.map((i) => names[i]) : tickText(ticks);
    ticks.forEach((t, i) => {
      const x = plotLeft + across(t) * w;
      marks.push({ kind: 'path', points: [[x, bottom], [x, bottom + 2.5]], stroke: ink, width: AXIS });
      const reach = measure(texts[i]) / 2;
      marks.push({ kind: 'text', x: Math.min(Math.max(x, left + reach), left + width - reach), y: bottom + small * 1.35, text: texts[i], size: small, anchor: 'middle' });
    });
  }
  if (labelX && xText) marks.push({ kind: 'text', x: plotLeft + w / 2, y: top + height - size * 0.2, text: shorten(fonts.regular, labelX, size, w * 1.1), size, anchor: 'middle' });
  if (labelY) marks.push({ kind: 'text', x: left + size * 0.85, y: plotTop + h / 2, text: shorten(fonts.regular, labelY, size, h * 1.1), size, anchor: 'middle', upwards: true });

  // Data.
  const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v) && (!logarithmic || v > 0);
  const order = ['cells', 'band', 'bars', 'boxes', 'rule', 'line', 'points'];
  const drawn: Mark[] = [];
  for (const l of [...panel.layers].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
    if (l.kind === 'line' || l.kind === 'band') {
      const edge = l.kind === 'line' ? l.y : l.low;
      let run: number[] = [];
      const flush = () => {
        if (l.kind === 'line' && run.length === 1) drawn.push({ kind: 'circle', x: at(l.x[run[0]], edge[run[0]]!)[0], y: at(l.x[run[0]], edge[run[0]]!)[1], r: (l.width ?? 1) / 2, fill: l.color });
        if (run.length > 1) {
          const line = run.map((i) => at(l.x[i], edge[i]!));
          if (l.kind === 'line') drawn.push({ kind: 'path', points: line, stroke: l.color, width: l.width ?? 1, dash: l.dash });
          else drawn.push({ kind: 'path', points: [...line, ...run.reverse().map((i) => at(l.x[i], l.high[i]!))], closed: true, fill: tint(l.color) });
        }
        run = [];
      };
      l.x.forEach((_, i) => (ok(edge[i]) && (l.kind === 'line' || ok(l.high[i])) ? run.push(i) : flush()));
      flush();
    } else if (l.kind === 'bars') {
      const base = logarithmic ? low : Math.min(Math.max(0, low), high);
      l.x.forEach((x, i) => {
        const v = l.y[i];
        if (ok(v)) drawn.push({ kind: 'path', points: field(x - l.width / 2, x + l.width / 2, base, v), closed: true, fill: l.colors?.[i] ?? l.color });
      });
    } else if (l.kind === 'points') {
      l.x.forEach((x, i) => {
        const v = l.y[i];
        const color = l.colors?.[i] ?? l.color;
        if (ok(l.low?.[i]) && ok(l.high?.[i])) drawn.push({ kind: 'path', points: [at(x, l.low![i]!), at(x, l.high![i]!)], stroke: color, width: 0.9 });
        if (ok(v)) drawn.push(...dot(...at(x, v), color, l.shape, l.hollow?.[i] ?? false));
      });
    } else if (l.kind === 'boxes') {
      l.x.forEach((x, i) => {
        const b = l.boxes[i];
        if (!b) return;
        const line = { stroke: ink, width: 0.7 };
        drawn.push({ kind: 'path', points: [at(x, b.low), at(x, b.q1)], ...line }, { kind: 'path', points: [at(x, b.q3), at(x, b.high)], ...line });
        drawn.push({ kind: 'path', points: field(x - 0.3, x + 0.3, b.q1, b.q3), closed: true, fill: tint(l.color), ...line });
        drawn.push({ kind: 'path', points: [at(x - 0.3, b.median), at(x + 0.3, b.median)], stroke: ink, width: 1.4 });
        for (const v of b.outliers) drawn.push({ kind: 'circle', x: at(x, v)[0], y: at(x, v)[1], r: 1.1, stroke: ink, width: 0.5 });
      });
    } else if (l.kind === 'cells') {
      const tall = h / l.rows.length;
      l.rows.forEach((row, r) => row.forEach((v, i) => {
        if (!ok(v)) return;
        const [xa, xb] = [plotLeft + across(l.x[i] - 0.5) * w, plotLeft + across(l.x[i] + 0.5) * w];
        const yb = bottom - r * tall;
        const fill = l.colour(v / l.limit);
        // The thin line of the same colour closes the seams that viewers draw between neighbours.
        drawn.push({ kind: 'path', points: [[xa, yb], [xb, yb], [xb, yb - tall], [xa, yb - tall]], closed: true, fill, stroke: fill, width: 0.15 });
      }));
      const bar = plotRight + 7;
      const slices = 48;
      for (let i = 0; i < slices; i++) {
        const fill = l.colour(((i + 0.5) / slices) * 2 - 1);
        const [ya, yb] = [bottom - (i / slices) * h, bottom - ((i + 1) / slices) * h];
        marks.push({ kind: 'path', points: [[bar, ya], [bar + 6, ya], [bar + 6, yb], [bar, yb]], closed: true, fill, stroke: fill, width: 0.15 });
      }
      marks.push({ kind: 'path', points: [[bar, bottom], [bar + 6, bottom], [bar + 6, plotTop], [bar, plotTop]], closed: true, stroke: ink, width: 0.4 });
      const ticks = ticksFor(-l.limit, l.limit, 4);
      tickText(ticks).forEach((text, i) => marks.push({ kind: 'text', x: bar + 8.5, y: bottom - ((ticks[i] / l.limit + 1) / 2) * h + small * 0.35, text, size: small }));
      marks.push({ kind: 'text', x: left + width, y: plotTop - 3, text: l.unit, size: small, anchor: 'end' });
    } else {
      drawn.push({ kind: 'path', points: [at(x0, l.y), at(x1, l.y)], stroke: ink, width: 0.6, dash: l.dash });
    }
  }
  let row = top + height + choiceRow(size) / 2;
  let drawnNames = 0;
  for (const group of panel.choices ?? []) {
    for (const { on } of group) {
      const [ya, yb] = [row + choiceRow(size) * 0.2, row + choiceRow(size) * 0.8];
      back.push({ kind: 'path', points: [[plotLeft, (ya + yb) / 2], [plotRight, (ya + yb) / 2]], stroke: GRID, width: 0.5 });
      marks.push({ kind: 'text', x: plotLeft - 4.5, y: (ya + yb) / 2 + small * 0.35, text: choiceNames[drawnNames++], size: small, anchor: 'end' });
      const reach = Math.min(1.7, Math.max(0.35, (w / on.length) * 0.42));
      on.forEach((yes, i) => {
        if (!yes) return;
        const x = plotLeft + across((names ? 0 : x0 + half) + i) * w;
        drawn.push({ kind: 'path', points: [[x - reach, ya], [x + reach, ya], [x + reach, yb], [x - reach, yb]], closed: true, fill: ink });
      });
      row += choiceRow(size);
    }
    row += choiceRow(size) / 2;
  }
  const frame: Mark = cells
    ? { kind: 'path', points: [[plotLeft, plotTop], [plotRight, plotTop], [plotRight, bottom], [plotLeft, bottom]], closed: true, stroke: ink, width: AXIS }
    : { kind: 'path', points: [[plotLeft, plotTop], [plotLeft, bottom], [plotRight, bottom]], stroke: ink, width: AXIS };
  return [...back, ...drawn, frame, ...marks];
}

function dot(x: number, y: number, color: string, shape: 'circle' | 'square' = 'circle', hollow: boolean): Mark[] {
  const look = { fill: hollow ? '#ffffff' : color, stroke: color, width: 0.8 };
  if (shape === 'circle') return [{ kind: 'circle', x, y, r: 1.9, ...look }];
  return [{ kind: 'path', points: [[x - 1.7, y - 1.7], [x + 1.7, y - 1.7], [x + 1.7, y + 1.7], [x - 1.7, y + 1.7]], closed: true, ...look }];
}

export function drawFigure(panels: Panel[], title: string, fonts: Fonts, options: FigureOptions): Scene {
  const width = options.widthMm * POINTS_PER_MM;
  const perRow = Math.max(1, Math.min(options.perRow, panels.length));
  const [margin, gapX, gapY] = [4, 14, 12];
  const each = (width - 2 * margin - gapX * (perRow - 1)) / perRow;
  const extra = options.titles ? options.fontSize * 1.2 : 0;
  // Ranked names need a line each.
  const tall = (p: Panel) => Math.max(each * options.shape + extra, p.horizontal ? (p.names?.length ?? 0) * options.fontSize * 1.3 + 40 : 0) + choicesHeight(p, options.fontSize);
  const marks: Mark[] = [];
  let y = margin;
  for (let i = 0; i < panels.length; i += perRow) {
    const row = panels.slice(i, i + perRow);
    const height = Math.max(...row.map(tall));
    row.forEach((p, k) => marks.push(...drawPanel(p, panels.length > 1 ? String.fromCharCode(97 + i + k) : '', margin + k * (each + gapX), y, each, height, fonts, options)));
    y += height + gapY;
  }
  return { width, height: y - gapY + margin, marks, title };
}

/** The numbers behind a figure, which many journals ask for. */
export function figureCsv(panels: Panel[]): string {
  const cell = (v: unknown) => (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const rows: unknown[][] = [['panel', 'series', 'x', 'y', 'low', 'high']];
  panels.forEach((p, i) => {
    const letter = String.fromCharCode(97 + i);
    const name = (x: number) => p.names?.[x] ?? +x.toFixed(4);
    for (const l of p.network?.links ?? []) rows.push([letter, `lag ${l.label}`, `${p.network!.nodes[l.from]} ${l.arrow ? '->' : '--'} ${p.network!.nodes[l.to]}`, l.strength, l.low, l.high]);
    const firstX = p.choices ? p.layers.flatMap((l) => ('x' in l ? l.x : [])).reduce((a, b) => Math.min(a, b), Infinity) : 0;
    for (const l of p.layers) {
      const label = l.label ?? p.title;
      if (l.kind === 'rule') continue;
      if (l.kind === 'cells') l.rows.forEach((row, r) => row.forEach((v, k) => rows.push([letter, p.rowNames?.[r] ?? label, l.x[k], v])));
      else if (l.kind === 'band') l.x.forEach((x, k) => rows.push([letter, label, name(x), null, l.low[k], l.high[k]]));
      else if (l.kind === 'boxes') l.boxes.forEach((b, k) => b && rows.push([letter, 'whiskers', name(l.x[k]), b.median, b.low, b.high], [letter, 'box (quartiles)', name(l.x[k]), b.median, b.q1, b.q3], ...b.outliers.map((v) => [letter, 'outlier', name(l.x[k]), v])));
      else l.x.forEach((x, k) => rows.push([letter, label, name(x), l.y[k], l.kind === 'points' ? l.low?.[k] : null, l.kind === 'points' ? l.high?.[k] : null]));
    }
    for (const c of (p.choices ?? []).flat()) c.on.forEach((yes, k) => yes && rows.push([letter, `choice: ${c.name}`, name((p.names ? 0 : firstX) + k), 1]));
  });
  return `${rows.map((r) => Array.from({ length: 6 }, (_, k) => cell(r[k])).join(',')).join('\n')}\n`;
}
