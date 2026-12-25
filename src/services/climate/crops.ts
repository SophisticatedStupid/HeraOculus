/**
 * Crop yield and weather. The model works on changes from one year to the next
 * (Lobell & Field 2007), so better seeds and more fertilizer, which change slowly, do not pass for weather.
 */
import { tQuantile } from '../statistics';
import { seeded } from './drought';
import { quantile } from './extremes';

export interface YearValue {
  year: number;
  value: number;
}
export interface SeasonWeather {
  year: number;
  temperature: number;
  rain: number;
}

/** Mean temperature and total rain of the growing season; a season over New Year counts for the year in which it ends. */
export function seasonWeather(temperature: { date: string; value: number | null }[], rain: { date: string; value: number | null }[], from: number, to: number): SeasonWeather[] {
  const length = ((to - from + 12) % 12) + 1;
  const collect = (rows: { date: string; value: number | null }[]) => {
    const seasons = new Map<number, number[]>();
    for (const { date, value } of rows) {
      const [y, m] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
      if ((m - from + 12) % 12 >= length || value === null || !isFinite(value)) continue;
      const year = from > to && m >= from ? y + 1 : y;
      seasons.set(year, [...(seasons.get(year) ?? []), value]);
    }
    return seasons;
  };
  const [t, r] = [collect(temperature), collect(rain)];
  return [...t.keys()].filter((y) => t.get(y)!.length === length && r.get(y)?.length === length).sort((a, b) => a - b).map((year) => ({
    year,
    temperature: t.get(year)!.reduce((a, b) => a + b, 0) / length,
    rain: r.get(year)!.reduce((a, b) => a + b, 0),
  }));
}

/** Reads "year, yield" lines; other columns, a header and decimal commas after a semicolon or tab are allowed. */
export function parseYields(text: string): YearValue[] {
  const rows = text.split(/\r?\n/).map((line) => {
    const cells = /[;\t]/.test(line) ? line.split(/[;\t]/).map((c) => c.trim().replace(',', '.')) : line.split(',').map((c) => c.trim());
    return cells.map((c) => (c === '' ? NaN : Number(c.replace(/^"|"$/g, ''))));
  }).filter((cells) => cells.length >= 2 && cells[0] >= 1900 && cells[0] <= 2100 && Number.isInteger(cells[0]) && cells[1] > 0 && isFinite(cells[1]));
  const byYear = new Map(rows.map(([year, value]) => [year, value]));
  if (byYear.size !== rows.length) throw new Error('A year appears more than once. Give one crop and one place per table.');
  if (byYear.size === 0) throw new Error('No line with a year and a yield was found. Each line needs a year and a number, such as "2015, 4.41".');
  return [...byYear].map(([year, value]) => ({ year, value })).sort((a, b) => a.year - b.year);
}

/** Least squares with an intercept; null when the predictors cannot be told apart. */
function fit(x: number[][], y: number[]): number[] | null {
  const k = x[0].length + 1;
  const a = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0));
  x.forEach((row, i) => {
    const full = [1, ...row];
    for (let p = 0; p < k; p++) {
      for (let q = 0; q < k; q++) a[p][q] += full[p] * full[q];
      a[p][k] += full[p] * y[i];
    }
  });
  for (let c = 0; c < k; c++) {
    let pivot = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    if (Math.abs(a[pivot][c]) < 1e-9) return null;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let q = c; q <= k; q++) a[r][q] -= f * a[c][q];
    }
  }
  return a.map((row, i) => row[k] / row[i]);
}

export interface CropResult {
  /** Every year with a yield; the rest is null where it could not be computed. */
  rows: { year: number; yield: number; temperature: number | null; rain: number | null; predicted: number | null; simple: number | null }[];
  /** Effect on yield as % of the mean yield, with 95% range: per 1 °C and per 10% more rain. */
  warming: { percent: number; range: [number, number] };
  wetter: { percent: number; range: [number, number] };
  /** Typical error (RMSE) of predictions for years the model had not seen. */
  error: number;
  simpleError: number;
  /** Share of the simple guess's error that the weather removes, with 95% range; negative means worse. */
  gain: number;
  gainRange: [number, number];
  verdict: 'helps' | 'unclear' | 'worse';
  tested: number;
  meanYield: number;
  /** The first year after the last yield, when its season is over. */
  next: { year: number; value: number; low: number; high: number } | null;
}

const FIRST_TRAIN = 15;
const DRAWS = 2000;

export function cropModel(yields: YearValue[], weather: SeasonWeather[]): CropResult {
  const w = new Map(weather.map((v) => [v.year, v]));
  const y = new Map(yields.map((v) => [v.year, v.value]));
  const steps = yields.filter((v) => y.has(v.year - 1) && w.has(v.year) && w.has(v.year - 1)).map((v) => ({
    year: v.year,
    dy: v.value - y.get(v.year - 1)!,
    dx: [w.get(v.year)!.temperature - w.get(v.year - 1)!.temperature, w.get(v.year)!.rain - w.get(v.year - 1)!.rain],
  }));
  if (steps.length < FIRST_TRAIN + 8) {
    throw new Error(`Only ${steps.length} pairs of neighbouring years have both a yield and weather (NASA data start in 1981). At least ${FIRST_TRAIN + 8} are needed for a fair test.`);
  }
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const meanYield = mean(yields.map((v) => v.value));
  const meanRain = mean(weather.map((v) => v.rain));
  const all = fit(steps.map((s) => s.dx), steps.map((s) => s.dy));
  if (!all) throw new Error('The weather of this season does not change enough from year to year to fit a model.');

  // Each year is predicted from earlier years only, as a real forecast would be.
  const predicted = new Map<number, { model: number; simple: number }>();
  const errors: { model: number; simple: number }[] = [];
  for (let i = FIRST_TRAIN; i < steps.length; i++) {
    const past = steps.slice(0, i);
    const c = fit(past.map((s) => s.dx), past.map((s) => s.dy));
    if (!c) continue;
    const before = y.get(steps[i].year - 1)!;
    const simple = before + mean(past.map((s) => s.dy));
    const model = before + c[0] + c[1] * steps[i].dx[0] + c[2] * steps[i].dx[1];
    predicted.set(steps[i].year, { model, simple });
    errors.push({ model: y.get(steps[i].year)! - model, simple: y.get(steps[i].year)! - simple });
  }
  const rmse = (pick: 'model' | 'simple', of = errors) => Math.sqrt(mean(of.map((e) => e[pick] ** 2)));

  // Neighbouring changes share a year, so whole blocks of years are redrawn.
  const random = seeded(20260101);
  const redraw = <T,>(items: T[]): T[] => {
    const out: T[] = [];
    while (out.length < items.length) {
      const start = Math.floor(random() * items.length);
      for (let j = 0; j < 3 && out.length < items.length; j++) out.push(items[(start + j) % items.length]);
    }
    return out;
  };
  const effects: number[][] = [];
  const gains: number[] = [];
  for (let d = 0; d < DRAWS; d++) {
    const sample = redraw(steps);
    const c = fit(sample.map((s) => s.dx), sample.map((s) => s.dy));
    if (c) effects.push(c);
    const e = redraw(errors);
    gains.push(1 - rmse('model', e) / rmse('simple', e));
  }
  const range = (v: number[]): [number, number] => {
    const s = [...v].sort((a, b) => a - b);
    return [quantile(s, 0.025), quantile(s, 0.975)];
  };
  // Redrawn samples alone give ranges a little too narrow for so few years.
  const widen = (tQuantile(0.975, steps.length - 3) / 1.96) * Math.sqrt(steps.length / (steps.length - 3));
  const effect = (index: number, scale: number) => {
    const percent = (100 * all[index] * scale) / meanYield;
    const [low, high] = range(effects.map((c) => (100 * c[index] * scale) / meanYield));
    return { percent, range: [percent + widen * (low - percent), percent + widen * (high - percent)] as [number, number] };
  };
  const error = rmse('model');
  const simpleError = rmse('simple');
  const gainRange = range(gains);
  const verdict = gainRange[0] > 0 ? 'helps' : gainRange[1] < 0 ? 'worse' : 'unclear';

  const last = yields[yields.length - 1];
  const [now, then] = [w.get(last.year + 1), w.get(last.year)];
  let next: CropResult['next'] = null;
  if (now && then) {
    // The model that did not help is not used for the forecast.
    const value = verdict === 'helps'
      ? last.value + all[0] + all[1] * (now.temperature - then.temperature) + all[2] * (now.rain - then.rain)
      : last.value + mean(steps.map((s) => s.dy));
    const half = tQuantile(0.95, errors.length - 1) * (verdict === 'helps' ? error : simpleError);
    next = { year: last.year + 1, value, low: Math.max(0, value - half), high: value + half };
  }
  return {
    rows: yields.map((v) => ({ year: v.year, yield: v.value, temperature: w.get(v.year)?.temperature ?? null, rain: w.get(v.year)?.rain ?? null, predicted: predicted.get(v.year)?.model ?? null, simple: predicted.get(v.year)?.simple ?? null })),
    warming: effect(1, 1), wetter: effect(2, 0.1 * meanRain),
    error, simpleError, gain: 1 - error / simpleError, gainRange, verdict, tested: errors.length, meanYield, next,
  };
}

/** Our outlines use other codes than the World Bank for a few countries. */
const WORLD_BANK_CODES: Record<string, string> = { SDS: 'SSD', KOS: 'XKX', PSX: 'PSE' };
export const cerealYieldUrl = (country: string) =>
  `https://api.worldbank.org/v2/country/${encodeURIComponent(WORLD_BANK_CODES[country] ?? country)}/indicator/AG.YLD.CREL.KG?format=json&per_page=200`;

/** World Bank cereal yields in tonnes per hectare. */
export function parseWorldBank(json: unknown): { yields: YearValue[]; updated: string } {
  const [head, rows] = Array.isArray(json) ? json : [];
  if (!Array.isArray(rows)) throw new Error('The World Bank has no cereal yields for this country. Use your own table instead.');
  const yields = rows
    .filter((r) => typeof r?.value === 'number' && r.value > 0)
    .map((r) => ({ year: Number(r.date), value: r.value / 1000 }))
    .sort((a, b) => a.year - b.year);
  if (yields.length === 0) throw new Error('The World Bank has no cereal yields for this country. Use your own table instead.');
  return { yields, updated: String(head?.lastupdated ?? '') };
}
