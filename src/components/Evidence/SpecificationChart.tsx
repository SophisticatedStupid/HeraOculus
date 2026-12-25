import React, { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { Factor, FACTORS, METHODS, Multiverse, Specification } from '../../services/climate/multiverse';
import { formatP } from '../../services/climate/trend';
import { Choice, Panel, tickText, ticksFor } from '../../services/figures/layout';
import type { Palette } from '../../services/figures/palette';
import { DIVERGING, NEUTRAL } from '../../theme/chart';
import { tokens } from '../../theme/tokens';
import { signed } from '../ClimateLab/shared';
import { FigureContext } from '../ui/SeriesChart';

const FigureDialog = React.lazy(() => import('../Figures/FigureDialog'));

const CLASSES = ['Clear rise', 'Clear fall', 'Not clear'] as const;
const classOf = (s: Specification) => (s.p >= 0.05 ? 2 : s.perDecade > 0 ? 0 : 1);

/** One group of rows per choice, in the order of the specifications. */
export function choicesOf(specs: Specification[]): Choice[][] {
  const order = Object.keys(METHODS);
  const name: Record<Factor, (v: string | number) => string> = {
    dataset: String, method: (v) => METHODS[v as keyof typeof METHODS].name, from: (v) => `From ${v}`, to: (v) => `To ${v}`,
  };
  return (Object.keys(FACTORS) as Factor[]).map((f) => {
    const levels = [...new Set(specs.map((s) => s[f]))].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : f === 'method' ? order.indexOf(a as string) - order.indexOf(b as string) : 0));
    return levels.map((level) => ({ name: name[f](level), on: specs.map((s) => s[f] === level) }));
  });
}

export function specificationPanels({ specs, median }: Multiverse, title: string, yLabel: string, palette: Palette): Panel[] {
  const colors = [palette.series[1], palette.series[0], palette.soft];
  return [{
    title, yLabel, xLabel: 'Analyses, from the lowest rate to the highest',
    layers: [
      { kind: 'rule', y: 0 },
      { kind: 'rule', label: 'Middle estimate', y: median, dash: [3, 2] },
      ...CLASSES.flatMap((label, c) => {
        const at = specs.flatMap((s, i) => (classOf(s) === c ? [i] : []));
        return at.length ? [{ kind: 'points' as const, label, color: colors[c], x: at.map((i) => i + 1), y: at.map((i) => specs[i].perDecade), low: at.map((i) => specs[i].low), high: at.map((i) => specs[i].high) }] : [];
      }),
    ],
    choices: choicesOf(specs),
  }];
}

const PLOT = 240;
const ROW = 15;
const GAP = 8;
const TOP = 10;
const COLORS = [DIVERGING[2], DIVERGING[0], NEUTRAL];

/** Every analysis as one column: its rate and range above, the choices behind it below. */
export const SpecificationChart: React.FC<{ result: Multiverse; title: string; yLabel: string; unit: string }> = ({ result, title, yLabel, unit }) => {
  const { specs, median } = result;
  const context = useContext(FigureContext);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const choices = useMemo(() => choicesOf(specs), [specs]);
  const build = useCallback((palette: Palette) => specificationPanels(result, title, yLabel, palette), [result, title, yLabel]);
  const height = TOP + PLOT + choices.reduce((a, g) => a + g.length * ROW + GAP, GAP);
  const left = Math.min(width * 0.42, 172);
  const step = (width - left - 6) / specs.length;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const c = element?.getContext('2d');
    if (!element || !c || width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.round(width * ratio);
    element.height = Math.round(height * ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    c.font = '11px Inter, system-ui, sans-serif';
    c.textBaseline = 'middle';
    const low = Math.min(0, ...specs.map((s) => s.low));
    const high = Math.max(0, ...specs.map((s) => s.high));
    const y = (v: number) => TOP + PLOT - ((v - low) / (high - low || 1)) * PLOT;
    const x = (i: number) => left + (i + 0.5) * step;
    const line = (at: number, color: string, dash: number[] = []) => {
      c.strokeStyle = color;
      c.setLineDash(dash);
      c.beginPath(); c.moveTo(left, at); c.lineTo(width, at); c.stroke();
      c.setLineDash([]);
    };
    if (active !== null) { c.fillStyle = tokens.line; c.fillRect(x(active) - Math.max(2, step / 2), 0, Math.max(4, step), height); }
    const ticks = ticksFor(low, high, 5);
    c.textAlign = 'right';
    tickText(ticks).forEach((text, i) => {
      line(y(ticks[i]), ticks[i] === 0 ? tokens.silver500 : 'rgba(192,192,192,0.08)');
      c.fillStyle = tokens.silver500;
      c.fillText(text, left - 8, y(ticks[i]));
    });
    line(y(median), tokens.silver100, [5, 4]);
    specs.forEach((s, i) => {
      c.strokeStyle = c.fillStyle = COLORS[classOf(s)];
      c.globalAlpha = 0.55;
      c.lineWidth = Math.max(0.6, Math.min(2, step * 0.6));
      c.beginPath(); c.moveTo(x(i), y(s.low)); c.lineTo(x(i), y(s.high)); c.stroke();
      c.globalAlpha = 1;
      c.beginPath(); c.arc(x(i), y(s.perDecade), Math.max(1.6, Math.min(4, step * 0.7)), 0, 7); c.fill();
    });
    c.lineWidth = 1;
    let row = TOP + PLOT + GAP * 1.5;
    for (const group of choices) {
      for (const { name, on } of group) {
        line(row + ROW / 2, 'rgba(192,192,192,0.08)');
        c.fillStyle = active !== null && on[active] ? tokens.silver100 : tokens.silver500;
        let text = name;
        while (c.measureText(text).width > left - 10 && text.length > 3) text = `${text.slice(0, -2).trimEnd()}…`;
        c.fillText(text, left - 8, row + ROW / 2);
        c.fillStyle = tokens.silver300;
        const wide = Math.max(0.7, Math.min(6, step * 0.8));
        on.forEach((yes, i) => { if (yes) c.fillRect(x(i) - wide / 2, row + 3, wide, ROW - 6); });
        row += ROW;
      }
      row += GAP;
    }
  }, [specs, median, choices, width, height, left, step, active]);

  const point = (event: React.PointerEvent) => {
    const i = Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left - left) / step);
    setActive(i >= 0 && i < specs.length ? i : null);
  };
  const press = (event: React.KeyboardEvent) => {
    const move = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!move) return;
    event.preventDefault();
    setActive((a) => Math.max(0, Math.min(specs.length - 1, a === null ? 0 : a + move)));
  };
  const s = active === null ? null : specs[active];
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-silver-100">{title}</h4>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-silver-300">
        {CLASSES.map((label, i) => specs.some((x) => classOf(x) === i) && (
          <span key={label} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: COLORS[i] }} aria-hidden />{label}</span>
        ))}
        <span className="inline-flex items-center gap-1.5"><span className="w-4 border-t border-dashed border-silver-100" aria-hidden />Middle estimate</span>
        <span className="text-silver-500">{yLabel}</span>
      </p>
      <div ref={box}>
        <canvas
          ref={canvas} role="img" tabIndex={0} aria-label={`${title}. ${specs.length} analyses. Use the arrow keys to read them one by one, or open the table of numbers.`}
          style={{ width: '100%', height, touchAction: 'pan-y' }} className="block rounded-lg"
          onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)} onKeyDown={press}
        />
      </div>
      <p aria-live="polite" className="min-h-10 text-xs leading-relaxed text-silver-300">
        {s
          ? `${active! + 1} of ${specs.length}: ${s.dataset}, ${s.from}-${s.to}, ${METHODS[s.method].name}: ${signed(s.perDecade)} ${unit} per decade (${signed(s.low)} to ${signed(s.high)}), p ${formatP(s.p)}.`
          : 'Each column is one analysis. Its marks below show the choices behind it. Point at a column, or tap it, to read it.'}
      </p>
      <button type="button" onClick={() => setSaving(true)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-silver-300 hover:bg-ink-800 hover:text-silver-100">
        <ImageIcon className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Save as figure
      </button>
      {saving && <Suspense fallback={null}><FigureDialog chart={{ title, context, build }} onClose={() => setSaving(false)} /></Suspense>}
    </div>
  );
};
