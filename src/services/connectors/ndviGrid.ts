/** Monthly NDVI for whole areas, MODIS Terra to 2019 and VIIRS from 2020, from the grid bundled with the app (scripts/build_ndvi.py). */
import { loadBundled } from '../areas';
import { Country, countryGrid } from '../countries';
import { loadPacked } from '../packed';
import type { CountryCells } from './powerCountry';

interface NdviMeta {
  first: string;
  months: number;
  south: number;
  step: number;
  tile: number;
  tiles: string[];
  version: string;
  downloadedAt: string;
}

const NO_DATA = 255;

export async function fetchNdviCells(country: Country, startYear = 2000, endYear = 9999, signal?: AbortSignal): Promise<CountryCells> {
  const meta = await loadBundled<NdviMeta>('ndvi/meta.json');
  const { step, tile, south } = meta;
  const [y0, m0] = meta.first.split('-').map(Number);
  const all = Array.from({ length: meta.months }, (_, i) => {
    const month = y0 * 12 + m0 - 1 + i;
    return `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`;
  });
  const kept = all.flatMap((d, i) => (Number(d.slice(0, 4)) >= startYear && Number(d.slice(0, 4)) <= endYear ? [i] : []));
  const [latOrigin, lonOrigin] = [south + step / 2, -180 + step / 2];
  const grid = countryGrid(country, step, step, latOrigin, lonOrigin);
  const totalWeight = grid.reduce((s, c) => s + c.weight, 0);
  const cells = await Promise.all(grid.map(async (c) => {
    const [row, column] = [Math.round((c.lat - latOrigin) / step), Math.round((c.lon - lonOrigin) / step)];
    const name = `${Math.floor(row / tile)}_${Math.floor(column / tile)}`;
    if (!meta.tiles.includes(name)) return { ...c, values: kept.map(() => NaN) };
    const data = new Uint8Array(await loadPacked(`ndvi/${name}.bin`, tile * tile * meta.months));
    const at = ((row % tile) * tile + (column % tile)) * meta.months;
    return { ...c, values: kept.map((i) => (data[at + i] === NO_DATA ? NaN : data[at + i] / 200)) };
  }));
  signal?.throwIfAborted();
  // Cells of water never have a value and are no part of the vegetation mean.
  const land = cells.filter((c) => c.values.some(isFinite));
  if (land.length === 0) throw new Error('There is no vegetation data here. The grid covers land between 60° south and 80° north.');
  const water = cells.reduce((s, c) => s + c.weight, 0) - land.reduce((s, c) => s + c.weight, 0);
  return {
    parameter: 'NDVI', dates: kept.map((i) => all[i]), cells: land, totalWeight: totalWeight - water,
    gridLabel: `${step}° x ${step}°`, latStep: step, lonStep: step, dataVersion: meta.version, downloadedAt: meta.downloadedAt,
    about: {
      short: 'NDVI from MODIS Terra and VIIRS, NASA GIBS.',
      source: 'Monthly NDVI at 1 km from MODIS on Terra to 2019 (MOD13A3) and VIIRS on NOAA-20 from 2020 (VJ113A3), read from NASA GIBS and averaged to 0.5°. VIIRS is adjusted to the level of MODIS for each cell and calendar month',
      limit: 'Clouds, smoke and snow lower NDVI. The satellite changes in January 2020. A small step can remain there, typically 0.009 in one cell and 0.004 over a large region, and the confidence intervals do not include it: over 2001-2025 it can shift a trend by about 0.004 per decade in one cell and 0.002 over a large region. Months in which many pixels are missing are left out.',
      reference: 'MODIS NDVI: Didan (2021), MOD13A3 v061, NASA LP DAAC, doi:10.5067/MODIS/MOD13A3.061. VIIRS NDVI: VJ113A3 v002, NASA LP DAAC, doi:10.5067/VIIRS/VJ113A3.002.',
    },
  };
}
