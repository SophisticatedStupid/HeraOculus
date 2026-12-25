/** Fine particles (PM2.5) in the air, who breathes them, and what that means for health. */
import { loadBundled } from '../areas';
import { Country, countryGrid } from '../countries';
import { correctTogether, YearlyTrend, yearlyTrend } from './trend';

interface AirMeta {
  years: [number, number];
  step: number;
  tile: number;
  tiles: string[];
  worldMean2022: number;
  version: string;
}

/** Yearly mean PM2.5 levels of the WHO (2021): the guideline and the interim targets, in µg/m³. */
export const WHO_LEVELS = [
  { upTo: 5, label: 'Meets the WHO guideline (5)' },
  { upTo: 10, label: '5 to 10' },
  { upTo: 15, label: '10 to 15' },
  { upTo: 25, label: '15 to 25' },
  { upTo: 35, label: '25 to 35' },
  { upTo: Infinity, label: 'Above every WHO target (35)' },
];
export const GUIDELINE = 5;
/** Risk of death from natural causes per 10 µg/m³, 95% range (Chen & Hoek 2020, used for the WHO guideline). */
export const RISK_PER_10 = { low: 1.06, high: 1.09 };
/** The lower estimate lets the risk stop growing here, since most studies were done in cleaner air. */
export const FLAT_ABOVE = 35;

export interface AirCell {
  lat: number;
  lon: number;
  /** km² inside the place. */
  weight: number;
  people: number;
  /** One value a year; NaN without data. */
  pm: number[];
}

export interface AirResult {
  years: number[];
  cells: AirCell[];
  /** Larger cells for the map of a big country. */
  map: (AirCell & { trend: YearlyTrend | null })[];
  mapStep: number;
  people: number;
  /** What the average person breathes, per year. */
  perPerson: number[];
  areaMean: number[];
  /** Share of people in each WHO level, per year. */
  shares: number[][];
  trend: YearlyTrend | null;
  /** Share of deaths of adults from natural causes tied to PM2.5 above the guideline: low and high estimate, last year. */
  deaths: [number, number];
  worldMean: number;
  version: string;
}

const tiles = new Map<string, Promise<{ people: Uint32Array; pm: Uint16Array }>>();

export async function unpackTile(packed: ArrayBuffer, size: number, years: number) {
  // Some servers unpack the file on the way.
  const isGzip = new Uint8Array(packed, 0, 2).join() === '31,139';
  const data = isGzip ? await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : packed;
  if (data.byteLength !== size * size * (4 + 2 * years)) throw new Error('The air quality file is damaged');
  return { people: new Uint32Array(data, 0, size * size), pm: new Uint16Array(data, size * size * 4, size * size * years) };
}

function loadTile(name: string, size: number, years: number) {
  let pending = tiles.get(name);
  if (!pending) {
    pending = fetch(`${import.meta.env?.BASE_URL ?? '/'}data/air/${name}.bin`).then(async (r) => {
      if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error('The air quality data could not be loaded');
      return unpackTile(await r.arrayBuffer(), size, years);
    });
    pending.catch(() => tiles.delete(name));
    tiles.set(name, pending);
  }
  return pending;
}

/** Joins cells into larger ones: PM2.5 as an area mean, people as a sum. */
export function coarsen(cells: AirCell[], step: number, factor: number): AirCell[] {
  if (factor === 1) return cells;
  const size = step * factor;
  const groups = new Map<string, AirCell[]>();
  for (const c of cells) {
    const key = `${Math.floor((c.lat + 90) / size)}_${Math.floor((c.lon + 180) / size)}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups].map(([key, group]) => {
    const [row, column] = key.split('_').map(Number);
    const mean = (i: number) => {
      const known = group.filter((c) => isFinite(c.pm[i]));
      return known.reduce((s, c) => s + c.weight * c.pm[i], 0) / known.reduce((s, c) => s + c.weight, 0);
    };
    return {
      lat: -90 + (row + 0.5) * size, lon: -180 + (column + 0.5) * size,
      weight: group.reduce((s, c) => s + c.weight, 0), people: group.reduce((s, c) => s + c.people, 0),
      pm: group[0].pm.map((_, i) => mean(i)),
    };
  });
}

/** Share of deaths tied to PM2.5 above the guideline when groups of people breathe different air. */
export function attributable(groups: { people: number; pm: number }[], riskPer10: number, flatAbove = Infinity): number {
  const people = groups.reduce((s, g) => s + g.people, 0);
  if (people === 0) return NaN;
  const excess = groups.reduce((s, g) => s + g.people * (riskPer10 ** (Math.max(0, Math.min(g.pm, flatAbove) - GUIDELINE) / 10) - 1), 0) / people;
  return excess / (excess + 1);
}

const MAX_MAP_CELLS = 5000;

export function summarizeAir(cells: AirCell[], firstYear: number, step: number): Omit<AirResult, 'worldMean' | 'version'> {
  const known = cells.filter((c) => c.pm.every(isFinite));
  if (known.length === 0) throw new Error('There is no PM2.5 data here. The data covers land between 60° south and 70° north.');
  const years = known[0].pm.map((_, i) => firstYear + i);
  const people = known.reduce((s, c) => s + c.people, 0);
  const area = known.reduce((s, c) => s + c.weight, 0);
  const perPerson = years.map((_, i) => (people > 0 ? known.reduce((s, c) => s + c.people * c.pm[i], 0) / people : NaN));
  const areaMean = years.map((_, i) => known.reduce((s, c) => s + c.weight * c.pm[i], 0) / area);
  const shares = years.map((_, i) =>
    WHO_LEVELS.map((level, k) => (people > 0 ? known.reduce((s, c) => s + (c.pm[i] <= level.upTo && (k === 0 || c.pm[i] > WHO_LEVELS[k - 1].upTo) ? c.people : 0), 0) / people : NaN))
  );
  const factor = Math.max(1, Math.ceil(Math.sqrt(known.length / MAX_MAP_CELLS)));
  const map = correctTogether(coarsen(known, step, factor).map((c) => ({ ...c, trend: yearlyTrend(c.pm) })));
  const now = known.map((c) => ({ people: c.people, pm: c.pm[years.length - 1] }));
  return {
    years, cells: known, map, mapStep: step * factor, people, perPerson, areaMean, shares,
    trend: yearlyTrend(people > 0 ? perPerson : areaMean),
    deaths: [attributable(now, RISK_PER_10.low, FLAT_ABOVE), attributable(now, RISK_PER_10.high)],
  };
}

export async function airQuality(place: Country | { lat: number; lon: number }, signal?: AbortSignal): Promise<AirResult> {
  const meta = await loadBundled<AirMeta>('air/meta.json');
  const { step, tile } = meta;
  const size = Math.round(tile / step);
  const count = meta.years[1] - meta.years[0] + 1;
  const [south, west] = [-60 + step / 2, -180 + step / 2];
  const full = (lat: number) => (step * 111.195) ** 2 * Math.cos((lat * Math.PI) / 180);
  const wanted = 'polygons' in place
    ? countryGrid(place, step, step, south, west)
    : [{ lat: south + Math.floor((place.lat + 60) / step) * step, lon: west + Math.floor((place.lon + 180) / step) * step, weight: full(place.lat) }];
  const located = wanted.map((c) => {
    const [row, column] = [Math.round((c.lat - south) / step), Math.round((c.lon - west) / step)];
    const name = `${-60 + Math.floor(row / size) * tile}_${-180 + Math.floor(column / size) * tile}`;
    return { ...c, name, index: (((row % size) + size) % size) * size + (column % size) };
  }).filter((c) => meta.tiles.includes(c.name));
  const names = [...new Set(located.map((c) => c.name))];
  const files = new Map(await Promise.all(names.map(async (name) => [name, await loadTile(name, size, count)] as const)));
  signal?.throwIfAborted();
  const cells = located.map((c): AirCell => {
    const file = files.get(c.name)!;
    const share = 'polygons' in place ? Math.min(1, c.weight / full(c.lat)) : 1;
    return {
      lat: c.lat, lon: c.lon, weight: c.weight, people: file.people[c.index] * share,
      pm: Array.from({ length: count }, (_, i) => {
        const v = file.pm[i * size * size + c.index];
        return v === 65535 ? NaN : v / 10;
      }),
    };
  });
  return { ...summarizeAir(cells, meta.years[0], step), worldMean: meta.worldMean2022, version: meta.version };
}
