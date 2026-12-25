/**
 * Looks for sudden jumps in the yearly means of a daily record.
 *
 * Reanalysis mixes changing satellites and rain gauges, and a change of input
 * can look like a change of climate. A jump here does not prove a fault in the
 * data, but trends computed across it should not be trusted without a check
 * against stations or a second dataset.
 */
import { benjaminiHochberg, pettittChangePoint } from '../statistics';
import type { DailySeries } from './daily';

export interface DataBreak {
  field: 'tmax' | 'tmin' | 'rain';
  year: number;
  before: number;
  after: number;
  p: number;
}

const LABEL = { tmax: 'daily maximum temperature', tmin: 'daily minimum temperature', rain: 'rain' };
/** Smaller steps than these are common in real climate and are not reported: °C, and share of the mean for rain. */
const NOTABLE = { tmax: 0.8, tmin: 0.8, rain: 0.3 };

export function findDataBreaks(d: DailySeries): DataBreak[] {
  const years: number[] = [];
  const sums = { tmax: [] as number[], tmin: [] as number[], rain: [] as number[] };
  let from = 0;
  while (from < d.dates.length) {
    const year = Number(d.dates[from].slice(0, 4));
    let to = from;
    while (to < d.dates.length && Number(d.dates[to].slice(0, 4)) === year) to++;
    if (to - from >= 365) {
      years.push(year);
      for (const f of ['tmax', 'tmin', 'rain'] as const) {
        const v = d[f].slice(from, to).filter(isFinite);
        sums[f].push(v.length > 300 ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
      }
    }
    from = to;
  }
  if (years.length < 20) return [];
  const tests = (['tmax', 'tmin', 'rain'] as const).flatMap((field) => {
    if (!sums[field].every(isFinite)) return [];
    const r = pettittChangePoint(sums[field], years.map(String));
    return [{ field, r }];
  });
  const { adjusted } = benjaminiHochberg(tests.map((t) => t.r.pValue));
  return tests.flatMap(({ field, r }, i) => {
    const size = field === 'rain' ? Math.abs(r.shift) / Math.max(0.05, r.meanBefore) : Math.abs(r.shift);
    // Steady warming also moves the mean. A cooling, or a jump in rain, has no such simple explanation.
    const looksLikeWarming = field !== 'rain' && r.shift > 0 && Boolean(r.warnings?.length);
    return adjusted[i] < 0.05 && size >= NOTABLE[field] && !looksLikeWarming
      ? [{ field, year: Number(r.changePointDate), before: r.meanBefore, after: r.meanAfter, p: adjusted[i] }]
      : [];
  });
}

/** One plain warning, or null when nothing stands out. */
export function breakWarning(d: DailySeries, fields: DataBreak['field'][] = ['tmax', 'tmin', 'rain']): string | null {
  const breaks = findDataBreaks(d).filter((b) => fields.includes(b.field));
  if (breaks.length === 0) return null;
  const parts = breaks.map((b) => {
    const unit = b.field === 'rain' ? 'mm a day' : '°C';
    return `${LABEL[b.field]} jumps from ${b.before.toFixed(1)} to ${b.after.toFixed(1)} ${unit} around ${b.year}`;
  });
  return `Caution: ${parts.join('; ')}. In reanalysis data such a jump is often a change in the input data and not in the climate. Do not trust trends across it until a station or a second dataset shows the same.`;
}
