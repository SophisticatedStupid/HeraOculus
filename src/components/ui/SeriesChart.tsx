import React, { createContext, Suspense, useContext, useMemo, useState } from 'react';
import {
  BarElement, CategoryScale, Chart as ChartJS, ChartData, ChartOptions, Filler, Legend, LinearScale, LineElement, LogarithmicScale, PointElement, Tooltip,
} from 'chart.js';
import { Chart } from 'react-chartjs-2';
import { Image as ImageIcon } from 'lucide-react';
import { tokens } from '../../theme/tokens';
import { alpha } from '../../theme/chart';

ChartJS.register(CategoryScale, LinearScale, LogarithmicScale, PointElement, LineElement, BarElement, Tooltip, Legend, Filler);

export interface ChartSeries {
  label: string;
  data: (number | null)[];
  color: string;
  kind?: 'line' | 'bar' | 'points';
  /** Colour of each bar or point, where it means something other than the series. */
  colors?: string[];
  dash?: boolean;
  /** Range of each point, drawn as a thin line through it. */
  ranges?: { low: (number | null)[]; high: (number | null)[] };
  /** Lower and upper edge of a shaded range around the line. */
  band?: { label: string; low: (number | null)[]; high: (number | null)[] };
}

interface SeriesChartProps {
  /** What the chart shows, for screen readers. */
  title: string;
  labels: (string | number)[];
  series: ChartSeries[];
  yLabel: string;
  xLabel?: string;
  height?: number;
  logarithmic?: boolean;
  decimals?: number;
  /** Horizontal bars, for ranked names. */
  horizontal?: boolean;
}

const FigureDialog = React.lazy(() => import('../Figures/FigureDialog'));
/** Place and data of the charts inside, for the captions of saved figures. */
export const FigureContext = createContext<string | undefined>(undefined);

const finite = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null);

/** Line, bar and point charts in one style: thin marks, quiet grid, one value axis, tooltip for a whole column. */
export const SeriesChart: React.FC<SeriesChartProps> = ({ title, labels, series, yLabel, xLabel, height = 280, logarithmic = false, decimals = 2, horizontal = false }) => {
  const context = useContext(FigureContext);
  const [saving, setSaving] = useState(false);
  const content = useMemo(
    () => ({ title, labels, series, yLabel, xLabel, logarithmic, horizontal, context }),
    [title, labels, series, yLabel, xLabel, logarithmic, horizontal, context]
  );
  const datasets = series.flatMap((s): ChartData<'bar' | 'line'>['datasets'] => {
    const kind = s.kind ?? 'line';
    const main = {
      type: kind === 'bar' ? ('bar' as const) : ('line' as const),
      label: s.label,
      data: s.data.map(finite),
      borderColor: s.color,
      backgroundColor: s.colors ?? s.color,
      borderWidth: kind === 'bar' ? 0 : 2,
      showLine: kind !== 'points',
      borderDash: s.dash ? [6, 4] : undefined,
      pointRadius: kind === 'points' ? 4 : labels.length > 40 ? 0 : 3,
      pointBackgroundColor: s.colors ?? s.color,
      pointHoverRadius: 5,
      pointHitRadius: 12,
      borderRadius: 3,
      maxBarThickness: 28,
      spanGaps: false,
      order: 1,
    };
    if (s.ranges) {
      const { low, high } = s.ranges;
      const bars = low.map((l, i) => (finite(l) !== null && finite(high[i]) !== null ? [l, high[i]] : null));
      return [main, { type: 'bar' as const, label: `${s.label} (range)`, data: bars as unknown as number[], backgroundColor: (s.colors ?? labels.map(() => s.color)).map((c) => alpha(c, 0.6)), barThickness: 2, grouped: false, order: 2 }];
    }
    if (!s.band) return [main];
    const edge = { type: 'line' as const, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, backgroundColor: alpha(s.color, 0.2), order: 2 };
    return [
      main,
      { ...edge, label: s.band.label, data: s.band.high.map(finite), fill: '+1' },
      { ...edge, label: `${s.band.label} (lower edge)`, data: s.band.low.map(finite), fill: false },
    ];
  });
  const isEdge = (text: string | undefined) => Boolean(text?.endsWith('(lower edge)') || series.some((s) => s.ranges && text === `${s.label} (range)`));
  // Bars show their size by length and need a zero; lines and points do not.
  const beginAtZero = series.some((s) => s.kind === 'bar');
  const values = { beginAtZero, title: { display: true, text: yLabel, color: tokens.silver300, font: { size: 12 } }, ticks: { color: tokens.silver500, font: { size: 12 } }, grid: { color: (c: { tick?: { value: number } }) => (series.some((s) => s.ranges) && c.tick?.value === 0 ? tokens.silver600 : 'rgba(192,192,192,0.08)') } };
  const names = {
    title: { display: Boolean(xLabel), text: xLabel, color: tokens.silver300, font: { size: 12 } },
    ticks: { color: tokens.silver500, font: { size: 12 }, maxRotation: 0, autoSkip: !horizontal, autoSkipPadding: 18 },
    grid: { display: false },
  };
  const options: ChartOptions<'bar' | 'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    indexAxis: horizontal ? 'y' : 'x',
    interaction: { mode: 'index', intersect: false, axis: horizontal ? 'y' : 'x' },
    scales: horizontal ? { x: { ...values }, y: { ...names } } : { x: { ...names }, y: { ...values, type: logarithmic ? 'logarithmic' : 'linear' } },
    plugins: {
      legend: {
        display: datasets.filter((d) => !isEdge(d.label)).length > 1,
        labels: { color: tokens.silver300, font: { size: 12 }, boxWidth: 12, boxHeight: 12, filter: (item) => !isEdge(item.text) },
      },
      tooltip: {
        filter: (item) => !isEdge(item.dataset.label) && !series.some((s) => s.band && item.dataset.label?.startsWith(s.band.label)),
        callbacks: {
          label: (item) => {
            const s = series.find((x) => x.label === item.dataset.label);
            const value = (item.parsed as { x: number; y: number })[horizontal ? 'x' : 'y'];
            const text = `${item.dataset.label}: ${value.toFixed(decimals)}`;
            const low = (s?.band ?? s?.ranges)?.low[item.dataIndex];
            const high = (s?.band ?? s?.ranges)?.high[item.dataIndex];
            return typeof low === 'number' && typeof high === 'number' ? `${text} (${low.toFixed(decimals)} to ${high.toFixed(decimals)})` : text;
          },
        },
      },
    },
  };
  return (
    <div>
      <div style={{ height }} role="img" aria-label={title}>
        <Chart type="bar" data={{ labels, datasets }} options={options} />
      </div>
      <button type="button" onClick={() => setSaving(true)} className="mt-1 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-silver-300 hover:bg-ink-800 hover:text-silver-100">
        <ImageIcon className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Save as figure
      </button>
      {saving && <Suspense fallback={null}><FigureDialog chart={content} onClose={() => setSaving(false)} /></Suspense>}
    </div>
  );
};

export default SeriesChart;
