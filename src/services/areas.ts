/** Where an area to average over can come from: countries, their states and districts, river basins, or the user's own file. */
import { Country, loadCountries } from './countries';

export type AreaLayer = 'country' | 'admin1' | 'admin2' | 'basin' | 'upload';

export const AREA_LAYERS: { id: AreaLayer; label: string }[] = [
  { id: 'country', label: 'Countries' },
  { id: 'admin1', label: 'States and provinces' },
  { id: 'admin2', label: 'Districts' },
  { id: 'basin', label: 'River basins' },
  { id: 'upload', label: 'My own boundary file' },
];

export interface AreaSet {
  areas: Country[];
  /** Origin and licence of the outlines, for the page and for exports. */
  source: string;
  licence: string;
}

interface RegionFile {
  source: string;
  licence: string;
  year?: string;
  areas: Country[];
}

const base = `${import.meta.env?.BASE_URL ?? '/'}data`;
const loaded = new Map<string, Promise<unknown>>();

/** Downloads a bundled file once; a failed download can be tried again. */
export function loadBundled<T>(path: string): Promise<T> {
  let pending = loaded.get(path) as Promise<T> | undefined;
  if (!pending) {
    pending = fetch(`${base}/${path}`).then((response) => {
      // A missing file is answered with the app's own page, not with a 404.
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
        throw new Error('This file is not available');
      }
      return response.json() as Promise<T>;
    });
    pending.catch(() => loaded.delete(path));
    loaded.set(path, pending);
  }
  return pending;
}

/** Which countries have states and districts, with the number of areas. */
export const loadRegionIndex = () => loadBundled<Record<'admin1' | 'admin2', Record<string, number>>>('regions.json');

export const COUNTRY_SOURCE = 'Natural Earth 1:50m admin-0 countries, version 5.1.1';

/** `within` is a country id for states and districts, and a continent code for basins. */
export async function loadAreas(layer: Exclude<AreaLayer, 'upload'>, within?: string): Promise<AreaSet> {
  if (layer === 'country') return { areas: await loadCountries(), source: COUNTRY_SOURCE, licence: 'Public domain' };
  if (!within) throw new Error('Choose a country first');
  const file = await loadBundled<RegionFile>(`${layer}/${within}.json`);
  const source = file.year ? `${file.source}, ${file.year}` : file.source;
  return { areas: file.areas.map((a) => ({ ...a, boundarySource: source })), source, licence: file.licence };
}

/** "BGD" is a country, "BGD.BGD-1806" a state, "BGD.d12" a district, "basin.as.4120" a basin. */
export async function findArea(id: string): Promise<{ area: Country; layer: AreaLayer; within?: string } | null> {
  const [first, second] = id.split('.');
  const layer: Exclude<AreaLayer, 'upload'> = !second ? 'country' : first === 'basin' ? 'basin' : /^d\d+$/.test(second) ? 'admin2' : 'admin1';
  const within = layer === 'country' ? undefined : layer === 'basin' ? second : first;
  const { areas } = await loadAreas(layer, within);
  const area = areas.find((a) => a.id === id);
  return area ? { area, layer, within } : null;
}
