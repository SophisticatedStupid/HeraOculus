/** Future change at a place from 16 CMIP6 models (see scripts/build_cmip6.py). */
import type { Country } from '../countries';
import { countryGrid } from '../countries';
import { loadBundled } from '../areas';
import { quantile } from './extremes';

export type Scenario = 'ssp126' | 'ssp245' | 'ssp585';
export const SCENARIOS: Record<Scenario, { name: string; about: string }> = {
  ssp126: { name: 'Low emissions (SSP1-2.6)', about: 'Emissions fall quickly to zero after 2050.' },
  ssp245: { name: 'Middle emissions (SSP2-4.5)', about: 'Close to current policies.' },
  ssp585: { name: 'Very high emissions (SSP5-8.5)', about: 'Fossil fuel use keeps growing; a worst case, no longer thought likely.' },
};

export interface ProjectionMeta {
  source: string;
  models: string[];
  members: Record<string, string>;
  scenarios: Scenario[];
  baseline: [number, number];
  periods: [number, number][];
  seasons: string[];
  step: number;
  scale: { tas: number; pr: number };
  cells: number[];
  global_warming: Record<Scenario, number[][]>;
}

export interface Change {
  scenario: Scenario;
  period: [number, number];
  season: string;
  /** Median and the 17% to 83% ("likely") range over the models. */
  median: number;
  likely: [number, number];
  /** Share of models agreeing with the sign of the median. */
  agreement: number;
  models: number[];
}

export interface ProjectionResult {
  meta: ProjectionMeta;
  usedModels: string[];
  temperature: Change[];
  /** Percent change of rainfall. Null where a season has under 0.1 mm a day, where percentages mean little. */
  rain: (Change | null)[];
  cellCount: number;
}

/** IPCC AR6 very likely range of 2081-2100 warming under SSP5-8.5, relative to 1995-2014 (Table SPM.1 minus 0.85 °C). */
export const ASSESSED_SSP585: [number, number] = [2.4, 4.8];

export function modelsWithinAssessedRange(meta: ProjectionMeta): boolean[] {
  return meta.global_warming.ssp585.map((w) => w[w.length - 1] >= ASSESSED_SSP585[0] && w[w.length - 1] <= ASSESSED_SSP585[1]);
}

const files = new Map<string, Promise<Int16Array>>();
function loadField(name: string): Promise<Int16Array> {
  let pending = files.get(name);
  if (!pending) {
    pending = fetch(`${import.meta.env?.BASE_URL ?? '/'}data/cmip6/${name}.bin`).then(async (r) => {
      if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error('The climate projections could not be loaded');
      const view = new DataView(await r.arrayBuffer());
      return Int16Array.from({ length: view.byteLength / 2 }, (_, i) => view.getInt16(2 * i, true));
    });
    pending.catch(() => files.delete(name));
    files.set(name, pending);
  }
  return pending;
}

/** Model cells under a point or an area, with their share of it. */
export function modelCells(meta: ProjectionMeta, place: { lat: number; lon: number } | Country): { index: number; weight: number }[] {
  const columns = Math.round(360 / meta.step);
  const position = new Map(meta.cells.map((c, i) => [c, i]));
  const locate = (lat: number, lon: number) => {
    const row = Math.min(Math.round(180 / meta.step) - 1, Math.floor((lat + 90) / meta.step));
    return position.get(row * columns + (((Math.floor((lon + 180) / meta.step) % columns) + columns) % columns));
  };
  if (!('polygons' in place)) {
    const index = locate(place.lat, place.lon);
    return index === undefined ? [] : [{ index, weight: 1 }];
  }
  const cells = countryGrid(place, meta.step, meta.step, -90 + meta.step / 2, -180 + meta.step / 2);
  return cells.flatMap((c) => {
    const index = locate(c.lat, c.lon);
    return index === undefined ? [] : [{ index, weight: c.weight }];
  });
}

export function summarizeChange(models: number[], scenario: Scenario, period: [number, number], season: string): Change {
  const sorted = [...models].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  return {
    scenario, period, season, median, models,
    likely: [quantile(sorted, 0.17), quantile(sorted, 0.83)],
    agreement: models.filter((v) => Math.sign(v) === Math.sign(median)).length / models.length,
  };
}

export async function projectPlace(place: { lat: number; lon: number } | Country, onlyAssessed: boolean): Promise<ProjectionResult> {
  const meta = await loadBundled<ProjectionMeta>('cmip6/meta.json');
  const cells = modelCells(meta, place);
  if (cells.length === 0) throw new Error('The bundled projections cover land only. Choose a place on land.');
  const total = cells.reduce((s, c) => s + c.weight, 0);
  const keep = onlyAssessed ? modelsWithinAssessedRange(meta) : meta.models.map(() => true);
  const [P, S, N] = [meta.periods.length, meta.seasons.length, meta.cells.length];
  const mean = (field: Int16Array, offset: number, scale: number) => cells.reduce((sum, c) => sum + c.weight * field[offset + c.index], 0) / total / scale;
  const base = await loadField('pr_base');

  const temperature: Change[] = [];
  const rain: (Change | null)[] = [];
  for (const scenario of meta.scenarios) {
    const [tas, pr] = await Promise.all([loadField(`tas_${scenario}`), loadField(`pr_${scenario}`)]);
    for (let p = 0; p < P; p++) {
      for (let s = 0; s < S; s++) {
        const over = (f: (m: number) => number) => meta.models.flatMap((_, m) => (keep[m] ? [f(m)] : []));
        const at = (m: number) => ((m * P + p) * S + s) * N;
        temperature.push(summarizeChange(over((m) => mean(tas, at(m), meta.scale.tas)), scenario, meta.periods[p], meta.seasons[s]));
        const usual = over((m) => mean(base, (m * S + s) * N, meta.scale.pr));
        const change = over((m) => mean(pr, at(m), meta.scale.pr));
        rain.push(usual.some((v) => v < 0.1) ? null : summarizeChange(change.map((v, i) => (100 * v) / usual[i]), scenario, meta.periods[p], meta.seasons[s]));
      }
    }
  }
  return { meta, usedModels: meta.models.filter((_, m) => keep[m]), temperature, rain, cellCount: cells.length };
}
