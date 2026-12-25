/** The figures that can be drawn from one monthly series. Each repeats the app's own numbers and methods. */
import type { EarthVariable, HotspotRegion, TimeSeriesPoint, TrendAnalysisResult } from '../../types/earthScience';
import { quantile } from '../climate/extremes';
import { correctTogether, yearlyTrend } from '../climate/trend';
import { rateDigits } from '../statistics';
import type { Box, Panel } from './layout';
import type { Palette } from './palette';

export interface FigureData {
  region: HotspotRegion;
  variable: EarthVariable;
  points: TimeSeriesPoint[];
  stats: TrendAnalysisResult;
}
export interface Chart {
  id: string;
  name: string;
  /** What it is good for. */
  help: string;
  /** One sentence for the caption, without its letter. */
  caption: string;
  build: (palette: Palette) => Panel;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const minus = (text: string) => text.replaceAll('-', '\u2212');
const ACF_MONTHS = 24;

/** Unit as it stands on an axis. */
export const shortUnit = (unit: string) => ({ 'Dobson Units (DU)': 'DU', 'index (0–1)': 'index', 'fraction (0–1)': 'fraction', 'm (MSL)': 'm' })[unit] ?? unit;

export function trendText(stats: TrendAnalysisResult): string {
  const digits = rateDigits(stats.slopePerDecade);
  const signed = (v: number) => minus(`${v > 0 ? '+' : ''}${v.toFixed(digits)}`);
  const range = stats.slopeRangePerDecade;
  const p = stats.mkPValue < 0.001 ? 'p < 0.001' : `p = ${stats.mkPValue.toFixed(3)}`;
  return `${signed(stats.slopePerDecade)} ${shortUnit(stats.unit)} per decade${range ? ` (95% range ${signed(range[0])} to ${signed(range[1])})` : ''}, ${p}`;
}

/** Box of the middle half, whiskers to the last value within 1.5 times its height. */
export function boxOf(values: number[]): Box | null {
  if (values.length < 5) return null;
  const v = [...values].sort((a, b) => a - b);
  const [q1, median, q3] = [0.25, 0.5, 0.75].map((p) => quantile(v, p));
  const reach = 1.5 * (q3 - q1);
  const inside = v.filter((x) => x >= q1 - reach && x <= q3 + reach);
  return { q1, median, q3, low: Math.min(q1, inside[0]), high: Math.max(q3, inside[inside.length - 1]), outliers: v.filter((x) => x < q1 - reach || x > q3 + reach) };
}

/** Correlation of the detrended anomalies with themselves some months later, over pairs that both exist. */
export function autocorrelation(points: TimeSeriesPoint[], lags: number): number[] {
  const byMonth = new Map(points.flatMap((p) => (p.anomaly !== undefined && p.trend !== undefined ? [[p.year * 12 + p.month, p.anomaly - p.trend] as const] : [])));
  const centre = mean([...byMonth.values()]);
  const variance = mean([...byMonth.values()].map((v) => (v - centre) ** 2));
  return Array.from({ length: lags }, (_, k) => {
    const pairs = [...byMonth].flatMap(([t, v]) => (byMonth.has(t + k + 1) ? [(v - centre) * (byMonth.get(t + k + 1)! - centre)] : []));
    return pairs.length > 2 ? mean(pairs) / variance : NaN;
  });
}

/** Mean anomaly of each year that has nearly all the months this place can have. */
function yearly(points: TimeSeriesPoint[]): { years: number[]; values: number[] } {
  const usable = new Set(points.flatMap((p) => (p.anomaly !== undefined ? [p.month] : []))).size;
  const [first, last] = [points[0].year, points[points.length - 1].year];
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return {
    years,
    values: years.map((y) => {
      const v = points.flatMap((p) => (p.year === y && p.anomaly !== undefined ? [p.anomaly] : []));
      return v.length >= usable - 2 && v.length >= usable * 0.8 ? mean(v) : NaN;
    }),
  };
}

export function chartsFor({ variable, points: all, stats }: FigureData): Chart[] {
  const points = all.filter((p) => p.year >= Number(stats.startDate.slice(0, 4)));
  const valid = points.filter((p) => p.raw !== null && p.anomaly !== undefined);
  if (valid.length < 24) return [];
  const unit = shortUnit(variable.unit);
  const value = `${variable.shortName} (${unit})`;
  const difference = `Difference from average (${unit})`;
  const x = points.map((p) => p.year + (p.month - 0.5) / 12);
  const anomalies = points.map((p) => p.anomaly ?? null);
  // The trend is fitted to the anomalies; over the values themselves it is drawn around their mean.
  const centre = mean(valid.map((p) => p.raw! - p.anomaly!));
  const shifted = (v: number | undefined) => (v === undefined ? null : v + centre);
  // The line of the running mean passes over a single missing month.
  const running = points.flatMap((p, i) => (p.raw === null && points[i - 1]?.movingAvg !== undefined && points[i + 1]?.movingAvg !== undefined ? [] : [{ x: x[i], y: p.movingAvg ?? null }]));
  const trend = trendText(stats);
  const { years, values: yearMeans } = yearly(points);
  const monthsWithData = MONTHS.map((_, m) => valid.filter((p) => p.month === m + 1));
  const middle = Math.floor((years[0] + years[years.length - 1] + 1) / 2);
  const halves = [valid.filter((p) => p.year < middle), valid.filter((p) => p.year >= middle)];
  const names = [`${years[0]}–${middle - 1}`, `${middle}–${years[years.length - 1]}`];
  const charts: Chart[] = [];

  charts.push({
    id: 'series', name: 'Monthly values and trend', help: 'The main result: data, trend and its range.',
    caption: `Monthly values, their 12-month running mean, and the linear trend of the values without their seasonal cycle, with its 95% confidence band. Trend: ${trend}.`,
    build: (c) => ({
      title: `Monthly ${variable.shortName}`, yLabel: value, note: `Trend: ${trend}`,
      layers: [
        { kind: 'band', label: '95% range', x, low: points.map((p) => shifted(p.ciLower)), high: points.map((p) => shifted(p.ciUpper)), color: c.series[1] },
        { kind: 'line', label: 'Monthly', x, y: points.map((p) => p.raw), color: c.soft, width: 0.6 },
        { kind: 'line', label: '12-month mean', x: running.map((r) => r.x), y: running.map((r) => r.y), color: c.series[0], width: 1.1 },
        { kind: 'line', label: 'Trend', x, y: points.map((p) => shifted(p.trend)), color: c.series[1], width: 1.3, dash: [5, 2.5] },
      ],
    }),
  });
  if (yearMeans.filter(Number.isFinite).length >= 5) {
    charts.push({
      id: 'yearly', name: 'Yearly means and trend', help: 'A calmer picture for long records.',
      caption: 'Yearly means of the months, corrected for missing months, with the trend of the monthly values and its 95% confidence band.',
      build: (c) => ({
        title: 'Yearly means', yLabel: value,
        layers: [
          { kind: 'band', label: '95% range', x, low: points.map((p) => shifted(p.ciLower)), high: points.map((p) => shifted(p.ciUpper)), color: c.series[1] },
          { kind: 'line', x: years.map((y) => y + 0.5), y: yearMeans.map((v) => v + centre), color: c.series[0], width: 0.7 },
          { kind: 'points', label: 'Yearly mean', x: years.map((y) => y + 0.5), y: yearMeans.map((v) => v + centre), color: c.series[0] },
          { kind: 'line', label: 'Trend', x, y: points.map((p) => shifted(p.trend)), color: c.series[1], width: 1.3, dash: [5, 2.5] },
        ],
      }),
    });
  }
  charts.push({
    id: 'anomalies', name: 'Anomaly bars', help: 'Which months were above or below normal.',
    caption: `Difference of each month from the mean of its calendar month over ${years[0]} to ${years[years.length - 1]}.`,
    build: (c) => ({
      title: 'Monthly anomalies', yLabel: difference,
      layers: [
        { kind: 'bars', label: 'Above average', x, y: anomalies.map((v) => (v !== null && v > 0 ? v : null)), color: c.high, width: 1 / 12 },
        { kind: 'bars', label: 'Below average', x, y: anomalies.map((v) => (v !== null && v <= 0 ? v : null)), color: c.low, width: 1 / 12 },
        { kind: 'line', label: 'Trend', x, y: points.map((p) => p.trend ?? null), color: c.ink, width: 1.1, dash: [5, 2.5] },
        { kind: 'rule', y: 0 },
      ],
    }),
  });
  charts.push({
    id: 'cycle', name: 'Seasonal cycle', help: 'The usual year, and whether it has shifted.',
    caption: `Mean of each calendar month in ${names[0]} and ${names[1]}; the band is one standard deviation around the mean of all years.`,
    build: (c) => {
      const all = monthsWithData.map((v) => v.map((p) => p.raw!));
      const spread = all.map((v) => (v.length > 2 ? Math.sqrt(v.reduce((a, b) => a + (b - mean(v)) ** 2, 0) / (v.length - 1)) : NaN));
      const index = MONTHS.map((_, i) => i);
      const of = (half: TimeSeriesPoint[]) => MONTHS.map((_, m) => mean(half.filter((p) => p.month === m + 1).map((p) => p.raw!)));
      return {
        title: 'Seasonal cycle', yLabel: value, names: MONTHS,
        layers: [
          { kind: 'band', label: '±1 SD, all years', x: index, low: all.map((v, i) => mean(v) - spread[i]), high: all.map((v, i) => mean(v) + spread[i]), color: c.soft },
          { kind: 'line', label: names[0], x: index, y: of(halves[0]), color: c.series[0], width: 1.2 },
          { kind: 'line', label: names[1], x: index, y: of(halves[1]), color: c.series[1], width: 1.2, dash: [4, 2] },
        ],
      };
    },
  });
  const perMonth = correctTogether(MONTHS.map((_, m) => ({
    trend: yearlyTrend(years.map((y) => points.find((p) => p.year === y && p.month === m + 1)?.raw ?? NaN)),
  })));
  if (perMonth.some((r) => r.trend)) {
    charts.push({
      id: 'months', name: 'Trend of each month', help: 'Shows which part of the year is changing.',
      caption: 'Theil-Sen trend of each calendar month with its 95% range. Filled points have p < 0.05 (Mann-Kendall, corrected for persistence and for testing 12 months).',
      build: (c) => ({
        title: 'Trend by calendar month', yLabel: `Change (${unit} per decade)`, names: MONTHS,
        layers: [
          { kind: 'rule', y: 0, dash: [2, 2] },
          { kind: 'points', x: MONTHS.map((_, i) => i), y: perMonth.map((r) => r.trend?.perDecade ?? null), low: perMonth.map((r) => r.trend?.range[0] ?? null), high: perMonth.map((r) => r.trend?.range[1] ?? null), hollow: perMonth.map((r) => !r.trend || r.trend.pAdjusted >= 0.05), color: c.series[0] },
        ],
      }),
    });
  }
  charts.push({
    id: 'boxes', name: 'Box plot by month', help: 'Spread and outliers of each month.',
    caption: 'Values of each calendar month: median, middle half (box), the range within 1.5 times the height of the box (whiskers), and outliers.',
    build: (c) => ({
      title: 'Spread by calendar month', yLabel: value, names: MONTHS,
      layers: [{ kind: 'boxes', x: MONTHS.map((_, i) => i), boxes: monthsWithData.map((v) => boxOf(v.map((p) => p.raw!))), color: c.series[0] }],
    }),
  });
  const decades = [...new Set(valid.map((p) => Math.floor(p.year / 10) * 10))].map((d) => ({ d, v: valid.filter((p) => Math.floor(p.year / 10) * 10 === d) })).filter((g) => g.v.length >= 24);
  if (decades.length >= 2) {
    const label = (g: (typeof decades)[number]) => `${g.v[0].year}–${String(g.v[g.v.length - 1].year).slice(2)}`;
    charts.push({
      id: 'decades', name: 'Box plot by decade', help: 'Compares decades without assuming a straight line.',
      caption: 'Monthly anomalies in each decade: median, middle half (box), whiskers to 1.5 times the height of the box, and outliers.',
      build: (c) => ({
        title: 'Anomalies by decade', yLabel: difference, names: decades.map(label),
        layers: [{ kind: 'rule', y: 0, dash: [2, 2] }, { kind: 'boxes', x: decades.map((_, i) => i), boxes: decades.map((g) => boxOf(g.v.map((p) => p.anomaly!))), color: c.series[0] }],
      }),
    });
  }
  if (halves.every((h) => h.length >= 24)) {
    charts.push({
      id: 'histogram', name: 'Histogram of two periods', help: 'Shows a shift of the whole distribution.',
      caption: `Share of months by their anomaly in ${names[0]} (filled) and ${names[1]} (outline).`,
      build: (c) => {
        const values = valid.map((p) => p.anomaly!);
        const [low, high] = [Math.min(...values), Math.max(...values)];
        const count = Math.min(24, Math.max(8, Math.ceil(Math.log2(values.length) + 1) + 4));
        const wide = (high - low) / count || 1;
        const share = (half: TimeSeriesPoint[]) => {
          const bins = new Array<number>(count).fill(0);
          for (const p of half) bins[Math.min(count - 1, Math.floor((p.anomaly! - low) / wide))] += 100 / half.length;
          return bins;
        };
        const second = share(halves[1]);
        const edges = Array.from({ length: count + 1 }, (_, i) => low + i * wide);
        return {
          title: 'Distribution of anomalies', yLabel: 'Share of months (%)', xLabel: difference,
          layers: [
            { kind: 'bars', label: names[0], x: edges.slice(0, -1).map((e) => e + wide / 2), y: share(halves[0]), color: c.soft, width: wide * 0.94 },
            { kind: 'line', label: names[1], x: [low, ...edges.slice(0, -1).flatMap((e) => [e, e + wide]), high], y: [0, ...second.flatMap((v) => [v, v]), 0], color: c.series[1], width: 1.3 },
          ],
        };
      },
    });
  }
  const sorted = valid.map((p) => Math.abs(p.anomaly!)).sort((a, b) => a - b);
  // A few extreme months must not make all others pale.
  const limit = quantile(sorted, 0.98) || 1;
  charts.push({
    id: 'heatmap', name: 'Heat map, year by month', help: 'The whole record at a glance.',
    caption: 'Difference of each month from the mean of its calendar month. White fields have no data; the colours end at the 98th percentile of the differences.',
    build: (c) => ({
      title: 'Anomalies by year and month', yLabel: '', rowNames: MONTHS,
      layers: [{ kind: 'cells', x: years, rows: MONTHS.map((_, m) => years.map((y) => points.find((p) => p.year === y && p.month === m + 1)?.anomaly ?? null)), colour: c.scale, limit, unit }],
    }),
  });
  if (yearMeans.filter(Number.isFinite).length >= 10) {
    const top = Math.max(...yearMeans.filter(Number.isFinite).map(Math.abs)) || 1;
    charts.push({
      id: 'stripes', name: 'Climate stripes', help: 'For a cover, a poster or a talk.',
      caption: 'Difference of each year from the average of the record, one stripe per year.',
      build: (c) => ({
        title: 'Yearly anomalies', yLabel: '',
        layers: [{ kind: 'cells', x: years, rows: [yearMeans], colour: c.scale, limit: top, unit }],
      }),
    });
  }
  const acf = autocorrelation(points, ACF_MONTHS);
  if (valid.length >= 60 && acf.every(Number.isFinite)) {
    const bound = 1.96 / Math.sqrt(valid.length);
    charts.push({
      id: 'acf', name: 'Autocorrelation', help: 'Reviewers ask for it: how long a warm or wet spell lingers.',
      caption: 'Autocorrelation of the anomalies after removing the trend; dashed lines show the 95% bounds for independent values.',
      build: (c) => ({
        title: 'Autocorrelation of the residuals', yLabel: 'Autocorrelation', xLabel: 'Lag (months)',
        layers: [
          { kind: 'bars', x: acf.map((_, i) => i + 1), y: acf, color: c.series[0], width: 0.55 },
          { kind: 'rule', y: 0 }, { kind: 'rule', y: bound, dash: [3, 2] }, { kind: 'rule', y: -bound, dash: [3, 2] },
        ],
      }),
    });
  }
  return charts;
}

/** A caption that names place, period, data and version, ready to paste. */
export function captionFor(chosen: Chart[], { region, variable, points, stats }: FigureData): string {
  const [lat, lon] = region.coordinates;
  const where = region.country ? 'mean of the whole area' : `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(2)}°${lon < 0 ? 'W' : 'E'}`;
  const parts = chosen.map((c, i) => (chosen.length > 1 ? `(${String.fromCharCode(97 + i)}) ${c.caption}` : c.caption));
  const missing = points.filter((p) => p.raw === null).length;
  const source = [stats.provenanceSource ?? 'source not recorded', stats.dataVersion, stats.downloadedAt && `downloaded ${stats.downloadedAt.slice(0, 10)}`].filter(Boolean).join('; ');
  return `${variable.name} at ${region.name} (${where}), ${stats.startDate} to ${stats.endDate}. ${parts.join(' ')} ${missing ? `${missing} of ${points.length} months have no value. ` : ''}Data: ${source}.`;
}
