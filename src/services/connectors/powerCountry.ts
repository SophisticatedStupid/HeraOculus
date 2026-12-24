/**
 * Whole-country means from the NASA POWER regional API.
 *
 * A regional request covers 2° to 10° each way and returns every grid cell in
 * it, so a country is fetched as a set of tiles and averaged by area.
 */
import type { ConnectorFetchResult, VariableId } from './types';
import { POWER_PARAM_MAP } from './powerConnector';
import { fromPowerUnits } from './powerUnits';
import { processTimeSeries } from '../statistics';
import { AreaMean, Country, countryGrid, GridCell } from '../countries';

export interface Tile {
  south: number;
  north: number;
  west: number;
  east: number;
}

interface CountryMeanOptions {
  startYear?: number;
  endYear?: number;
  isCancelled?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

const REGIONAL_URL = 'https://power.larc.nasa.gov/api/temporal/monthly/regional';
const TILE_DEGREES = 8;
/** Reaches the centre of every 1° cell that touches a tile, within the 10° limit. */
const TILE_MARGIN = 1;
const PARALLEL_REQUESTS = 4;
const RETRY_DELAYS_MS = [1500, 5000];

const cache = new Map<string, ConnectorFetchResult>();

/** Requests that together cover every grid cell of the country. */
export function countryTiles(country: Country): Tile[] {
  const cells = countryGrid(country, 0.5, 0.625);
  const south = Math.min(...cells.map((c) => c.lat));
  const west = Math.min(...cells.map((c) => c.lon));
  const tiles = new Map<string, Tile>();
  for (const { lat, lon } of cells) {
    const key = `${Math.floor((lat - south) / TILE_DEGREES)}_${Math.floor((lon - west) / TILE_DEGREES)}`;
    const t = tiles.get(key) ?? { south: lat, north: lat, west: lon, east: lon };
    tiles.set(key, {
      south: Math.min(t.south, lat),
      north: Math.max(t.north, lat),
      west: Math.min(t.west, lon),
      east: Math.max(t.east, lon),
    });
  }
  // The margin alone makes every tile at least 2° wide, except where it meets the edge of the map.
  const widen = (low: number, high: number, limit: number): [number, number] => {
    const from = Math.max(-limit, Math.min(low - TILE_MARGIN, limit - 2));
    const to = Math.min(limit, Math.max(high + TILE_MARGIN, from + 2));
    return [from, to];
  };
  return [...tiles.values()].map((t) => {
    const [s, n] = widen(t.south, t.north, 90);
    const [w, e] = widen(t.west, t.east, 180);
    return { south: s, north: n, west: w, east: e };
  });
}

interface RegionalResponse {
  features: {
    geometry: { coordinates: number[] };
    properties: { parameter: Record<string, Record<string, number>> };
  }[];
}

async function fetchTile(url: string): Promise<RegionalResponse> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    let retryable = true;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (response.ok) {
        const json = await response.json();
        if (!Array.isArray(json?.features) || json.features.length === 0) throw new Error('Unexpected NASA POWER response');
        return json;
      }
      retryable = response.status === 429 || response.status >= 500;
      throw new Error(`NASA POWER returned status ${response.status}`);
    } catch (err) {
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    } finally {
      clearTimeout(timeout);
    }
  }
}

const cellKey = (lat: number, lon: number) => `${Math.round(lat * 1000)}_${Math.round((lon >= 180 ? lon - 360 : lon) * 1000)}`;

/** The meteorology is on a 0.5° x 0.625° grid; the solar and radiation data are on 1° cells. */
function gridOf(response: RegionalResponse, country: Country): { cells: GridCell[]; label: string } {
  const isOneDegree = response.features.every(({ geometry: { coordinates: [lon, lat] } }) =>
    Math.abs(Math.abs(lon % 1) - 0.5) < 1e-6 && Math.abs(Math.abs(lat % 1) - 0.5) < 1e-6
  );
  return isOneDegree
    ? { cells: countryGrid(country, 1, 1, -89.5, -179.5), label: '1° x 1°' }
    : { cells: countryGrid(country, 0.5, 0.625), label: '0.5° x 0.625°' };
}

export async function fetchCountryMean(
  country: Country,
  variableId: VariableId,
  options: CountryMeanOptions = {}
): Promise<ConnectorFetchResult> {
  const parameter = POWER_PARAM_MAP[variableId];
  const failure = (statusMessage: string): ConnectorFetchResult => ({
    points: [],
    provenance: 'reanalysis_model',
    sourceLabel: 'NASA POWER',
    statusMessage,
  });
  if (!parameter) {
    return failure(
      'Whole-country averages are not available for this variable, because its source serves single points or stations only. ' +
        'Choose another variable or a single pixel. If "Generate GEE script" is shown below, that script covers the whole country.'
    );
  }

  const startYear = options.startYear ?? 1995;
  const endYear = options.endYear ?? new Date().getFullYear();
  const cacheKey = `${country.id}_${variableId}_${startYear}_${endYear}`;
  const cached = cache.get(cacheKey);
  if (cached) return { ...cached, points: cached.points.map((p) => ({ ...p })) };

  const tiles = countryTiles(country);
  const mean = new AreaMean();
  const seen = new Set<string>();
  let weights: Map<string, number> | null = null;
  let totalWeight = 0;
  let gridLabel = '';

  const addTile = (response: RegionalResponse) => {
    if (!weights) {
      const { cells, label } = gridOf(response, country);
      weights = new Map(cells.map((c) => [cellKey(c.lat, c.lon), c.weight]));
      totalWeight = cells.reduce((sum, c) => sum + c.weight, 0);
      gridLabel = label;
    }
    for (const { geometry, properties } of response.features) {
      const key = cellKey(geometry.coordinates[1], geometry.coordinates[0]);
      const weight = weights.get(key);
      if (weight === undefined || seen.has(key)) continue; // outside the country, or shared by two tiles
      seen.add(key);
      for (const [stamp, raw] of Object.entries(properties.parameter[parameter] ?? {})) {
        const year = Number(stamp.slice(0, 4));
        const month = Number(stamp.slice(4, 6));
        if (stamp.length !== 6 || month < 1 || month > 12) continue; // month 13 is the annual mean
        const isValid = typeof raw === 'number' && Number.isFinite(raw) && raw > -900;
        const value = isValid ? fromPowerUnits(parameter, raw, year, month) : null;
        mean.add(weight, `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}`, value);
      }
    }
  };

  let next = 0;
  let done = 0;
  let failed = false;
  const worker = async () => {
    while (next < tiles.length && !failed && !options.isCancelled?.()) {
      const t = tiles[next++];
      addTile(
        await fetchTile(
          `${REGIONAL_URL}?parameters=${parameter}&community=RE` +
            `&longitude-min=${t.west}&longitude-max=${t.east}&latitude-min=${t.south}&latitude-max=${t.north}` +
            `&start=${startYear}&end=${endYear}&format=JSON`
        )
      );
      options.onProgress?.(++done, tiles.length);
    }
  };
  try {
    options.onProgress?.(0, tiles.length);
    await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, worker));
  } catch (err) {
    failed = true;
    console.warn(`NASA POWER country mean failed for ${country.id}/${variableId}:`, err);
    return failure(
      `NASA POWER did not return all the data for ${country.name} (${err instanceof Error ? err.message : String(err)}). ` +
        'A partial average would be misleading, so none is shown. Please try again in a moment.'
    );
  }
  if (options.isCancelled?.()) return failure('Cancelled.');

  const months = mean.result(totalWeight).map((m) => ({ ...m, value: m.value === null ? null : +m.value.toFixed(3) }));
  const valid = months.filter((m) => m.value !== null);
  if (valid.length < 24) {
    return failure(
      `NASA POWER has values for at least 90% of ${country.name} in only ${valid.length} months of this variable, ` +
        'which is too few for a trend. Choose another variable or a single pixel.'
    );
  }
  const result: ConnectorFetchResult = {
    points: processTimeSeries(months),
    provenance: 'reanalysis_model',
    sourceLabel: `NASA POWER (${parameter}), mean over ${country.name}`,
    statusMessage:
      `Area-weighted mean of the ${seen.size} NASA POWER grid cell(s) (${gridLabel}) overlapping ${country.name}, ` +
      `with ${valid.length} valid months. Months covering less than 90% of the area are left missing.`,
    requestedRange: `${startYear}-${endYear}`,
    actualRange: `${valid[0].date.slice(0, 4)}-${valid[valid.length - 1].date.slice(0, 4)}`,
    latestValidObservation: valid[valid.length - 1].date,
  };
  cache.set(cacheKey, { ...result, points: result.points.map((p) => ({ ...p })) });
  return result;
}
