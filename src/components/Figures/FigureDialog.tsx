import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ChartSeries } from '../ui/SeriesChart';
import type { Layer, Panel } from '../../services/figures/layout';
import type { Palette } from '../../services/figures/palette';
import { DIVERGING, NEUTRAL } from '../../theme/chart';
import { FigureStudio } from './FigureStudio';

export interface ChartContent {
  title: string;
  labels: (string | number)[];
  series: ChartSeries[];
  yLabel: string;
  xLabel?: string;
  logarithmic?: boolean;
  horizontal?: boolean;
  /** Place and data, for the caption. */
  context?: string;
}

/** A chart that draws its own panels. */
export interface OwnPanels { title: string; context?: string; build: (palette: Palette) => Panel[] }

/** The same chart on white paper, with colours from the palette in place of the ones for the dark screen. */
export function panelOf({ title, labels, series, yLabel, xLabel, logarithmic, horizontal }: ChartContent, palette: Palette): Panel {
  // One colour on screen stays one colour on paper, so its meaning holds.
  // Colours with a fixed meaning keep it.
  const fixed = new Map<string, string>([[NEUTRAL, palette.soft], [DIVERGING[0], palette.low], [DIVERGING[2], palette.high]]);
  const used = [...new Set(series.flatMap((s) => (s.colors ? [...new Set(s.colors)] : [s.color])))].filter((c) => !fixed.has(c));
  const paper = (color: string) => fixed.get(color) ?? palette.series[used.indexOf(color) % palette.series.length];
  // Years and months become a time axis; other labels are names side by side.
  const all = (form: RegExp) => !horizontal && labels.every((l) => form.test(String(l)));
  const [years, months] = [all(/^\d{4}$/), all(/^\d{4}-\d{2}$/)];
  const x = labels.map((l, i) => (years ? Number(l) : months ? Number(String(l).slice(0, 4)) + (Number(String(l).slice(5)) - 0.5) / 12 : i));
  const bars = series.filter((s) => s.kind === 'bar');
  const layers = series.flatMap((s): Layer[] => {
    const color = paper(s.colors?.[0] ?? s.color);
    const colors = s.colors?.map(paper);
    const label = series.length > 1 || s.band ? s.label : undefined;
    const band: Layer[] = s.band ? [{ kind: 'band', label: s.band.label, x, low: s.band.low, high: s.band.high, color }] : [];
    if (s.kind === 'bar') {
      const width = (months ? 1 / 12 : 0.8) / bars.length;
      const shift = (bars.indexOf(s) - (bars.length - 1) / 2) * width;
      return [...band, { kind: 'bars', label, x: x.map((v) => v + shift), y: s.data, color, colors, width }];
    }
    if (s.kind === 'points') return [...band, { kind: 'points', label, x, y: s.data, color, colors, low: s.ranges?.low, high: s.ranges?.high }];
    return [...band, { kind: 'line', label, x, y: s.data, color, width: 1.2, dash: s.dash ? [5, 2.5] : undefined }];
  });
  if (series.some((s) => s.ranges)) layers.push({ kind: 'rule', y: 0 });
  return { title, yLabel, xLabel, names: years || months ? undefined : labels.map(String), logarithmic, horizontal, layers };
}

export const FigureDialog: React.FC<{ chart: ChartContent | OwnPanels; onClose: () => void }> = ({ chart, onClose }) => {
  const dialog = useRef<HTMLDialogElement | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const build = React.useCallback((palette: Palette) => ('build' in chart ? chart.build(palette) : [panelOf(chart, palette)]), [chart]);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label="Save as a figure" className="m-auto max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-ink-700 bg-ink-950 p-4 text-silver-100 backdrop:bg-black/80 sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="font-display text-lg font-semibold">Save as a figure</h2>
        <button type="button" onClick={() => dialog.current?.close()} aria-label="Close" className="rounded-lg p-2 text-silver-300 hover:bg-ink-800"><X className="h-5 w-5" aria-hidden /></button>
      </div>
      <FigureStudio build={build} caption={[chart.title.replace(/\.$/, ''), chart.context].filter(Boolean).join('. ')} name={chart.title} />
    </dialog>
  );
};

export default FigureDialog;
