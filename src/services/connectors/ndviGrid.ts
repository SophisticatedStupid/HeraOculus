/** Monthly MODIS NDVI for whole areas, from the grid bundled with the app (scripts/build_ndvi.py). */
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
      short: 'MODIS Terra NDVI, NASA GIBS.',
      source: 'MODIS Terra monthly NDVI (MOD13A3, 1 km), read from NASA GIBS and averaged to 0.5°',
      limit: 'Clouds, smoke and snow lower NDVI. Terra has passed earlier in the morning since 2020, which may affect the latest years, and stopped collecting data on 1 December 2026, so the record ends there. Months in which many pixels are missing are left out.',
      reference: 'MODIS NDVI: Didan (2021), MOD13A3 v061, NASA LP DAAC, doi:10.5067/MODIS/MOD13A3.061.',
    },
  };
}
