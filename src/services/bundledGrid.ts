/** One cell of a monthly world grid that comes with the app, packed as bytes in tiles by scripts/build_*.py. */
import { loadBundled } from './areas';
import { loadPacked } from './packed';

interface GridMeta {
  first: string;
  months: number;
  south: number;
  step: number;
  tile: number;
  tiles: string[];
  version: string;
  downloadedAt: string;
}

/** Byte that stands for a month without data. */
export const NO_DATA = 255;

export async function readCell(folder: string, lat: number, lon: number): Promise<{ meta: GridMeta; months: { date: string; code: number }[] }> {
  const meta = await loadBundled<GridMeta>(`${folder}/meta.json`);
  const { step, tile, south } = meta;
  const row = Math.floor((Math.min(lat, 89.999) - south) / step);
  const column = Math.floor((lon + 180) / step) % Math.round(360 / step);
  const name = `${Math.floor(row / tile)}_${Math.floor(column / tile)}`;
  const data = meta.tiles.includes(name) ? new Uint8Array(await loadPacked(`${folder}/${name}.bin`, tile * tile * meta.months)) : null;
  const at = ((row % tile) * tile + (column % tile)) * meta.months;
  const [y, m] = meta.first.split('-').map(Number);
  const months = Array.from({ length: meta.months }, (_, i) => {
    const month = y * 12 + m - 1 + i;
    return { date: `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`, code: data ? data[at + i] : NO_DATA };
  });
  return { meta, months };
}
