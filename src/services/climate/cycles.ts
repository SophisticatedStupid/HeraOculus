/** Links between a place and El Niño or other climate cycles, with time lags. */
import { benjaminiHochberg, computeCorrelation, gapAwareLag1, normalQuantile, senSlopeExact, tPValue } from '../statistics';
import { loadBundled } from '../areas';
import { quantile } from './extremes';
import { range, seeded } from './drought';

export type CycleId = 'nino34' | 'dmi' | 'tna' | 'soi' | 'nao';

export const CYCLES: Record<CycleId, { name: string; about: string }> = {
  nino34: { name: 'El Niño (Niño 3.4 sea temperature)', about: 'High values are El Niño, low values La Niña.' },
  soi: { name: 'Southern Oscillation (air pressure)', about: 'The air-pressure side of El Niño. Low values are El Niño.' },
  dmi: { name: 'Indian Ocean Dipole', about: 'High values: the western Indian Ocean is warmer than the east.' },
  tna: { name: 'Tropical North Atlantic', about: 'Sea temperature between Africa and the Caribbean.' },
  nao: { name: 'North Atlantic Oscillation', about: 'High values: stronger westerly winds towards Europe.' },
};

export interface CycleData {
  source: string;
  downloadedAt: string;
  base: [number, number];
  first: string;
  indices: Record<CycleId, number[]>;
}

export const loadCycles = () => loadBundled<CycleData>('climate_cycles.json');

export const SEASONS = {
  DJF: { name: 'December to February', last: 2 },
  MAM: { name: 'March to May', last: 5 },
  JJA: { name: 'June to August', last: 8 },
  SON: { name: 'September to November', last: 11 },
} as const;
export type SeasonId = keyof typeof SEASONS;

export interface Link {
  cycle: CycleId;
  /** Months by which the cycle comes first. */
  lag: number;
  r: number;
  range: [number, number];
  p: number;
  /** After Benjamini-Hochberg correction over every cycle and lag tried. */
  pAdjusted: number;
  n: number;
}

/** Mean of a 3-month season ending in a given calendar month, one value per year. */
function seasonMeans(values: Map<string, number>, lastMonth: number, years: number[], lag: number): number[] {
  return years.map((year) => {
    let sum = 0;
    for (let k = 0; k < 3; k++) {
      const index = year * 12 + (lastMonth - 1) - k - lag;
      sum += values.get(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`) ?? NaN;
    }
    return sum / 3;
  });
}

const detrended = (v: number[]) => {
  const slope = senSlopeExact(v);
  return v.map((x, i) => x - slope * i);
};

/** Correlation with a p-value for the number of truly independent years (Bretherton et al. 1999). */
export function persistentCorrelation(x: number[], y: number[]): { r: number; p: number; range: [number, number]; n: number } | null {
  const keep = x.flatMap((v, i) => (isFinite(v) && isFinite(y[i]) ? [i] : []));
  if (keep.length < 15) return null;
  const a = detrended(x.map((v, i) => (isFinite(y[i]) ? v : NaN)));
  const b = detrended(y.map((v, i) => (isFinite(x[i]) ? v : NaN)));
  const n = keep.length;
  const r = computeCorrelation(keep.map((i) => a[i]), keep.map((i) => b[i])).pearsonR;
  const product = Math.max(0, gapAwareLag1(a) * gapAwareLag1(b));
  const effective = Math.max(5, (n * (1 - product)) / (1 + product));
  const t = r * Math.sqrt((effective - 2) / Math.max(1e-12, 1 - r * r));
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)));
  const half = normalQuantile(0.975) / Math.sqrt(effective - 3);
  return { r, p: tPValue(t, effective - 2), range: [Math.tanh(z - half), Math.tanh(z + half)], n };
}

export interface CycleResult {
  season: SeasonId;
  years: number[];
  place: number[];
  links: Link[];
  strongest: Link | null;
  /** Mean of the place in the upper, middle and lower third of the strongest cycle. */
  phases: { label: string; mean: number; range: [number, number]; n: number }[];
  cycleValues: number[];
}

export const MAX_LAG = 9;

export function linkToCycles(months: string[], values: number[], data: CycleData, season: SeasonId): CycleResult {
  const place = new Map(months.map((m, i) => [m, values[i]]));
  const [firstYear, firstMonth] = data.first.split('-').map(Number);
  const series = (id: CycleId) =>
    new Map(data.indices[id].map((v, i) => {
      const k = firstYear * 12 + firstMonth - 1 + i;
      return [`${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`, v];
    }));
  const years: number[] = [];
  for (let y = Number(months[0].slice(0, 4)); y <= Number(months[months.length - 1].slice(0, 4)); y++) years.push(y);
  const last = SEASONS[season].last;
  const target = seasonMeans(place, last, years, 0);

  const links: Link[] = [];
  for (const cycle of Object.keys(CYCLES) as CycleId[]) {
    const index = series(cycle);
    for (let lag = 0; lag <= MAX_LAG; lag++) {
      const c = persistentCorrelation(seasonMeans(index, last, years, lag), target);
      if (c) links.push({ cycle, lag, ...c, pAdjusted: c.p });
    }
  }
  if (links.length === 0) throw new Error('Too few years with data to look for links.');
  const { adjusted } = benjaminiHochberg(links.map((l) => l.p));
  links.forEach((l, i) => { l.pAdjusted = adjusted[i]; });
  const strongest = links.reduce((a, b) => (b.p < a.p ? b : a));

  const cycleValues = seasonMeans(series(strongest.cycle), last, years, strongest.lag);
  const usable = years.flatMap((_, i) => (isFinite(cycleValues[i]) && isFinite(target[i]) ? [i] : []));
  const sorted = usable.map((i) => cycleValues[i]).sort((a, b) => a - b);
  const [low, high] = [quantile(sorted, 1 / 3), quantile(sorted, 2 / 3)];
  const random = seeded(3);
  const phase = (label: string, at: number[]) => {
    const v = at.map((i) => target[i]);
    const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
    const draws = Array.from({ length: 1000 }, () => mean(v.map(() => v[Math.floor(random() * v.length)])));
    return { label, mean: mean(v), range: range(draws, 0.025, 0.975), n: v.length };
  };
  return {
    season, years, place: target, links, strongest, cycleValues,
    phases: [
      phase('Cycle low', usable.filter((i) => cycleValues[i] <= low)),
      phase('Cycle in the middle', usable.filter((i) => cycleValues[i] > low && cycleValues[i] < high)),
      phase('Cycle high', usable.filter((i) => cycleValues[i] >= high)),
    ],
  };
}
