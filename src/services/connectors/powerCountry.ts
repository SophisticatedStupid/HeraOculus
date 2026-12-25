/**
 * Whole-country means from the NASA POWER regional API.
 *
 * A regional request covers 2° to 10° each way and returns every grid cell in
 * it, so a country is fetched as a set of tiles and averaged by area.
 */
import type { ConnectorFetchResult, VariableId } from './types';
import { POWER_PARAM_MAP } from './powerConnector';
import { fetchNdviCells } from './ndviGrid';
import { fromPowerUnits, isImerg, powerFirstYear, powerTimeStandard } from './powerUnits';
import { processTimeSeries } from '../statistics';
import { downloadJson, powerVersion } from '../downloads';
import { AreaMean, Country, countryGrid } from '../countries';

export interface Tile {
  south: number;
  north: number;
  west: number;
  east: number;
}

interface CountryMeanOptions {
  startYear?: number;
  endYear?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

const REGIONAL_URL = 'https://power.larc.nasa.gov/api/temporal/monthly/regional';
const TILE_DEGREES = 8;
/** Reaches the centre of every 1° cell that touches a tile, within the 10° limit. */
const TILE_MARGIN = 1;
/** IMERG has 0.1° cells; NASA POWER refuses a whole record for more than 2° x 2° of them. */
const IMERG_TILE_DEGREES = 2;
const IMERG_TILE_LIMIT = 80;
const PARALLEL_REQUESTS = 4;
const RETRY_DELAYS_MS = [1500, 5000];

/** Monthly values of every grid cell that touches a country, state, basin or uploaded area. */
export interface CountryCells {
  parameter: string;
  /** "YYYY-MM", in order. */
  dates: string[];
  /** `weight` is the area inside the boundary in km²; a missing month is NaN. */
  cells: { lat: number; lon: number; weight: number; values: number[] }[];
  /** Area of all cells, including any that NASA POWER did not return. */
  totalWeight: number;
  gridLabel: string;
  latStep: number;
  lonStep: number;
  dataVersion: string;
  downloadedAt: string;
  about: {
    /** For the corner of a map. */
    short: string;
    source: string;
    limit: string;
    reference: string;
  };
}

const POWER_ABOUT = {
  short: 'NASA POWER.',
  source: 'NASA POWER monthly regional data (MERRA-2 reanalysis; satellite rain: GPM IMERG)',
  limit: 'Reanalysis can jump when its satellites or rain gauges change. Check striking trends against stations in "Data check".',
  reference: 'NASA POWER Project, NASA Langley Research Center, https://power.larc.nasa.gov (MERRA-2: Gelaro et al. 2017, J. Climate 30, 5419-5454).',
};

/** Variables that can be averaged over an area or mapped cell by cell. */
export const hasGrid = (id: VariableId) => id === 'ndvi' || Boolean(POWER_PARAM_MAP[id]);

const cache = new Map<string, CountryCells>();
const CACHE_LIMIT = 12;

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

function imergTiles(area: Country): Tile[] {
  const tiles = new Map<string, Tile>();
  for (const { lat, lon } of imergCells(area)) {
    const south = Math.floor(lat / IMERG_TILE_DEGREES) * IMERG_TILE_DEGREES;
    const west = Math.floor((lon >= 180 ? lon - 360 : lon) / IMERG_TILE_DEGREES) * IMERG_TILE_DEGREES;
    tiles.set(`${south}_${west}`, { south, north: south + IMERG_TILE_DEGREES, west, east: west + IMERG_TILE_DEGREES });
  }
  if (tiles.size > IMERG_TILE_LIMIT) {
    throw new Error(`${area.name} is too large for the 10 km satellite rain (${tiles.size} downloads). Choose a smaller area, such as a state or a basin, or use "Total Monthly Precipitation"`);
  }
  return [...tiles.values()];
}
const imergCells = (area: Country) => countryGrid(area, 0.1, 0.1, -89.95, -179.95);

interface RegionalResponse {
  header?: { api?: { version?: string }; sources?: string[] };
  features: {
    geometry: { coordinates: number[] };
    properties: { parameter: Record<string, Record<string, number>> };
  }[];
}

const cellKey = (lat: number, lon: number) => `${Math.round(lat * 1000)}_${Math.round((lon >= 180 ? lon - 360 : lon) * 1000)}`;

/** The meteorology is on a 0.5° x 0.625° grid; the solar and radiation data are on 1° cells. */
function gridOf(response: RegionalResponse, country: Country, parameter: string) {
  if (isImerg(parameter)) return { cells: imergCells(country), gridLabel: '0.1° x 0.1°', latStep: 0.1, lonStep: 0.1 };
  const isOneDegree = response.features.every(({ geometry: { coordinates: [lon, lat] } }) =>
    Math.abs(Math.abs(lon % 1) - 0.5) < 1e-6 && Math.abs(Math.abs(lat % 1) - 0.5) < 1e-6
  );
  return isOneDegree
    ? { cells: countryGrid(country, 1, 1, -89.5, -179.5), gridLabel: '1° x 1°', latStep: 1, lonStep: 1 }
    : { cells: countryGrid(country, 0.5, 0.625), gridLabel: '0.5° x 0.625°', latStep: 0.5, lonStep: 0.625 };
}

/** Every grid cell of an area. Throws if any part of it cannot be downloaded: a partial map or average would mislead. */
export async function fetchCountryCells(
  country: Country,
  variableId: VariableId,
  options: CountryMeanOptions = {}
): Promise<CountryCells> {
  if (variableId === 'ndvi') return fetchNdviCells(country, options.startYear, options.endYear, options.signal);
  const parameter = POWER_PARAM_MAP[variableId];
  if (!parameter) throw new Error('NASA POWER has no gridded data for this variable. Choose another one.');
  const startYear = powerFirstYear(parameter, options.startYear ?? 1995);
  const endYear = options.endYear ?? new Date().getFullYear();
  const cacheKey = `${country.id}_${variableId}_${startYear}_${endYear}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const tiles = isImerg(parameter) ? imergTiles(country) : countryTiles(country);
  const found = new Map<string, Map<string, number | null>>();
  let grid: ReturnType<typeof gridOf> | null = null;
  let inside = new Set<string>();
  let dataVersion = '';
  let downloadedAt = '';

  const addTile = (response: RegionalResponse) => {
    if (!grid) {
      grid = gridOf(response, country, parameter);
      inside = new Set(grid.cells.map((c) => cellKey(c.lat, c.lon)));
      dataVersion = powerVersion(response);
    }
    for (const { geometry, properties } of response.features) {
      const key = cellKey(geometry.coordinates[1], geometry.coordinates[0]);
      if (!inside.has(key) || found.has(key)) continue; // outside the area, or shared by two tiles
      const months = new Map<string, number | null>();
      for (const [stamp, raw] of Object.entries(properties.parameter[parameter] ?? {})) {
        const year = Number(stamp.slice(0, 4));
        const month = Number(stamp.slice(4, 6));
        if (stamp.length !== 6 || month < 1 || month > 12) continue; // month 13 is the annual mean
        const isValid = typeof raw === 'number' && Number.isFinite(raw) && raw > -900;
        months.set(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}`, isValid ? fromPowerUnits(parameter, raw, year, month) : null);
      }
      found.set(key, months);
    }
  };

  // One failed tile stops the others.
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < tiles.length && !signal.aborted) {
      const t = tiles[next++];
      const url =
        `${REGIONAL_URL}?parameters=${parameter}&community=RE` +
        `&longitude-min=${t.west}&longitude-max=${t.east}&latitude-min=${t.south}&latitude-max=${t.north}` +
        `&start=${startYear}&end=${endYear}&format=JSON${powerTimeStandard(parameter)}`;
      const tile = await downloadJson<RegionalResponse>(url, {
        signal,
        retryDelaysMs: RETRY_DELAYS_MS,
        check: (json: RegionalResponse) =>
          Array.isArray(json?.features) && json.features.length > 0 ? null : 'Unexpected NASA POWER response',
      });
      addTile(tile.data);
      // The oldest part decides how old the whole is.
      if (!downloadedAt || tile.downloadedAt < downloadedAt) downloadedAt = tile.downloadedAt;
      options.onProgress?.(++done, tiles.length);
    }
  };
  options.onProgress?.(0, tiles.length);
  try {
    await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, worker));
  } catch (err) {
    stop.abort();
    options.signal?.throwIfAborted();
    throw err;
  }
  options.signal?.throwIfAborted();

  const { cells, gridLabel, latStep, lonStep } = grid!;
  const dates = [...new Set([...found.values()].flatMap((months) => [...months.keys()]))].sort();
  const result: CountryCells = {
    parameter,
    dates,
    cells: cells.flatMap((cell) => {
      const months = found.get(cellKey(cell.lat, cell.lon));
      if (!months) return [];
      return [{ ...cell, lon: cell.lon >= 180 ? cell.lon - 360 : cell.lon, values: dates.map((d) => months.get(d) ?? NaN) }];
    }),
    totalWeight: cells.reduce((sum, c) => sum + c.weight, 0),
    gridLabel,
    latStep,
    lonStep,
    dataVersion,
    downloadedAt,
    about: POWER_ABOUT,
  };
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(cacheKey, result);
  return result;
}

/** Monthly area-weighted mean of a set of cells. */
export function meanOfCells(grid: CountryCells): { date: string; value: number | null }[] {
  const mean = new AreaMean();
  for (const cell of grid.cells) {
    grid.dates.forEach((date, i) => mean.add(cell.weight, date, isFinite(cell.values[i]) ? cell.values[i] : null));
  }
  return mean.result(grid.totalWeight).map((m) => ({ ...m, value: m.value === null ? null : +m.value.toFixed(grid.parameter === 'NDVI' ? 5 : 3) }));
}

export async function fetchCountryMean(
  country: Country,
  variableId: VariableId,
  options: CountryMeanOptions = {}
): Promise<ConnectorFetchResult> {
  const isNdvi = variableId === 'ndvi';
  const parameter = isNdvi ? 'NDVI' : POWER_PARAM_MAP[variableId];
  const provider = isNdvi ? 'MODIS and VIIRS NDVI' : 'NASA POWER';
  const failure = (statusMessage: string): ConnectorFetchResult => ({
    points: [],
    provenance: isNdvi ? 'satellite_observation' : 'reanalysis_model',
    sourceLabel: provider,
    statusMessage,
  });
  if (!parameter) {
    return failure(
      'Whole-country averages are not available for this variable, because its source serves single points or stations only. ' +
        'Choose another variable or a single pixel. If "Generate GEE script" is shown below, that script covers the whole country.'
    );
  }
  const startYear = isNdvi ? Math.max(2000, options.startYear ?? 2000) : powerFirstYear(parameter, options.startYear ?? 1995);
  const endYear = options.endYear ?? new Date().getFullYear();
  let grid: CountryCells;
  try {
    grid = await fetchCountryCells(country, variableId, options);
  } catch (err) {
    options.signal?.throwIfAborted();
    console.warn(`${provider} country mean failed for ${country.id}/${variableId}:`, err);
    return failure(
      `${provider} did not return all the data for ${country.name} (${err instanceof Error ? err.message : String(err)}). ` +
        'A partial average would be misleading, so none is shown. Please try again in a moment.'
    );
  }

  const months = meanOfCells(grid);
  const valid = months.filter((m) => m.value !== null);
  if (valid.length < 24) {
    return failure(
      `${provider} has values for at least 90% of ${country.name} in only ${valid.length} months of this variable, ` +
        'which is too few for a trend. Choose another variable or a single pixel.'
    );
  }
  return {
    points: processTimeSeries(months),
    provenance: isNdvi || isImerg(parameter) ? 'satellite_observation' : 'reanalysis_model',
    sourceLabel: `${isNdvi ? 'NDVI from MODIS Terra to 2019 and VIIRS from 2020, through NASA GIBS' : isImerg(parameter) ? 'GPM IMERG satellite rain, through NASA POWER' : `NASA POWER (${parameter})`}, mean over ${country.name}`,
    statusMessage:
      `Area-weighted mean of the ${grid.cells.length} ${provider} grid cell(s) (${grid.gridLabel}) overlapping ${country.name}, ` +
      `with ${valid.length} valid months. Months covering less than 90% of the area are left missing.${isNdvi ? ' Water has no value and does not count. The satellite changes in January 2020, and a small step can remain there: a trend below about 0.002 per decade may come from it.' : ''}`,
    requestedRange: `${startYear}-${endYear}`,
    actualRange: `${valid[0].date.slice(0, 4)}-${valid[valid.length - 1].date.slice(0, 4)}`,
    latestValidObservation: valid[valid.length - 1].date,
    dataVersion: grid.dataVersion,
    downloadedAt: grid.downloadedAt,
  };
}
