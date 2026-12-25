/**
 * Vegetation (NDVI, EVI) and night land surface temperature of one place from VIIRS on the
 * NOAA-20 satellite, read from NASA GIBS: 1 km pixels, for temperature cells of 0.05° (about 5 km).
 *
 * GIBS serves the monthly products as maps in which every colour stands for one narrow
 * range of values. Asking for a small picture for each month and looking its centre up in
 * NASA's own table gives the value to within half a step (0.0025 for NDVI, 0.3 °C for temperature).
 */
import type { ConnectorFetchOptions, ConnectorFetchResult, EarthDataConnector, VariableId } from './types';
import { globalCoverage } from './types';
import { processTimeSeries } from '../statistics';
import { downloadJson, savedOr } from '../downloads';
import { unpackZlib } from '../packed';
import { modisConnector } from './modisConnector';

const GIBS = 'https://gibs.earthdata.nasa.gov';
interface Product {
  layer: string;
  colours: string;
  name: string;
  /** Turns the value of the colour table into the unit of the app. */
  convert: (value: number) => number;
  version: string;
  size: string;
  empty: string;
  note: string;
}
const vegetation = (index: string, note: string): Product => ({
  layer: `VIIRS_NOAA20_L3_${index}_Monthly`, colours: `MODIS_L3_${index}`, name: index, convert: (v) => +v.toFixed(4), version: 'VJ113A3 v002', size: '1 km',
  empty: 'The satellite saw plants or soil here', note,
});
const PRODUCTS: Partial<Record<VariableId, Product>> = {
  ndvi: vegetation('NDVI', 'Nine years are short for a trend: a whole area has a record since 2000.'),
  evi: vegetation('EVI', 'Nine years are short for a trend.'),
  lst_night: {
    layer: 'VIIRS_NOAA20_L3_Land_Surface_Temp_Monthly_Night', colours: 'MODIS_Land_Surface_Temp', name: 'night surface temperature',
    convert: (kelvin) => +(kelvin - 273.15).toFixed(2), version: 'VJ121C3 v002', size: '0.05° (about 5 km)',
    empty: 'The satellite saw the ground at night here',
    note: 'Nine years are short for a trend. This is the temperature of the ground at about 1:30 at night, not of the air, and only from nights without clouds. In cloudy places, such as the humid tropics, satellites differ by several degrees.',
  },
};
const FIRST_YEAR = 2018;
const PARALLEL_REQUESTS = 6;
const RETRY_DELAYS_MS = [1000, 3000, 8000];

/** Middle of the range of values for each colour, "r,g,b"; colours for no data are left out. */
export function parseColourTable(xml: string): Record<string, number> {
  const table: Record<string, number> = {};
  for (const [entry] of xml.matchAll(/<ColorMapEntry [^>]*>/g)) {
    const rgb = entry.match(/ rgb="([\d,]+)"/)?.[1];
    const range = entry.match(/ value="\[([-\d.]+),([-\d.]+)[)\]]"/);
    // The first and last colour of the temperature table stand for "anything colder" and "anything hotter".
    if (rgb && range && !entry.includes('transparent="true"') && Number(range[2]) - Number(range[1]) < 2) table[rgb] = (Number(range[1]) + Number(range[2])) / 2;
  }
  return table;
}

/** Colour in the centre of a small PNG picture, "r,g,b", or null when it is transparent. */
export async function centreColour(png: ArrayBuffer): Promise<string | null> {
  const bytes = new Uint8Array(png);
  const view = new DataView(png);
  if (bytes.length < 45 || view.getUint32(0) !== 0x89504e47) throw new Error('NASA GIBS did not draw the map');
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  if (bytes[24] !== 8 || bytes[25] !== 6 || bytes[28] !== 0) throw new Error('NASA GIBS sent a picture of an unexpected kind');
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') parts.push(bytes.slice(at + 8, at + 8 + view.getUint32(at)));
  }
  const data = await unpackZlib(parts);
  const row = width * 4;
  if (data.length !== height * (row + 1)) throw new Error('NASA GIBS sent a damaged picture');
  // Each row starts with the filter it is stored with: differences from the left, upper and upper left pixel.
  const pixels = new Uint8Array(height * row);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const at = y * row + x;
      const left = x >= 4 ? pixels[at - 4] : 0;
      const up = y > 0 ? pixels[at - row] : 0;
      const corner = x >= 4 && y > 0 ? pixels[at - row - 4] : 0;
      const guess = left + up - corner;
      const [dl, du, dc] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      pixels[at] = data[y * (row + 1) + 1 + x] + [0, left, up, (left + up) >> 1, paeth][filter];
    }
  }
  const centre = (height >> 1) * row + (width >> 1) * 4;
  return pixels[centre + 3] === 255 ? pixels.slice(centre, centre + 3).join(',') : null;
}

async function colourOf(layer: string, month: string, lat: number, lon: number, signal?: AbortSignal): Promise<string | null> {
  // Three by three pixels of 0.01 degrees: a picture of a single pixel always comes back empty.
  const box = [lon - 0.015, lat - 0.015, lon + 0.015, lat + 0.015].map((v) => v.toFixed(4)).join(',');
  const url = `${GIBS}/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${layer}&STYLES=&SRS=EPSG:4326&BBOX=${box}&WIDTH=3&HEIGHT=3&FORMAT=image/png&TIME=${month}-01`;
  for (let attempt = 0; ; attempt++) {
    try {
      const limit = AbortSignal.timeout(30_000);
      const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
      if (!response.ok) throw new Error(`NASA GIBS returned status ${response.status}`);
      return await centreColour(await response.arrayBuffer());
    } catch (err) {
      signal?.throwIfAborted();
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/** Every complete month since January 2018. */
function monthsUntil(now: Date): string[] {
  const count = (now.getUTCFullYear() - FIRST_YEAR) * 12 + now.getUTCMonth();
  return Array.from({ length: count }, (_, i) => `${FIRST_YEAR + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
}

async function readSeries({ layer, colours, convert }: Product, lat: number, lon: number, signal?: AbortSignal): Promise<{ date: string; value: number | null }[]> {
  const { data: table } = await downloadJson<Record<string, number>>(`${GIBS}/colormaps/v1.3/${colours}.xml`, {
    signal, maxAgeDays: 30, parse: parseColourTable,
    check: (t: Record<string, number>) => (Object.keys(t).length < 100 ? 'NASA GIBS sent an unexpected colour table' : null),
  });
  const months = monthsUntil(new Date());
  const values = new Array<number | null>(months.length);
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, async () => {
    while (next < months.length) {
      const i = next++;
      const colour = await colourOf(layer, months[i], lat, lon, signal);
      values[i] = colour !== null && colour in table ? convert(table[colour]) : null;
    }
  }));
  // The newest month may not be out yet.
  let last = values.length - 1;
  while (last >= 0 && values[last] === null) last--;
  return months.slice(0, last + 1).map((date, i) => ({ date, value: values[i] }));
}

export const viirsConnector: EarthDataConnector = {
  id: 'gibs-viirs',
  name: 'NASA GIBS VIIRS land',
  shortName: 'VIIRS',
  description: 'Monthly NDVI, EVI and night surface temperature from VIIRS on NOAA-20, 2018 to now. Successor of MODIS on Terra, which stopped on 1 December 2026.',
  baseUrl: GIBS,
  capabilities: {
    timeSeries: true,
    mapTiles: false,
    catalogSearch: false,
    pointSubset: true,
    regionSubset: false,
    coverage: globalCoverage('Global land, monthly, 2018 to now, 1 km for NDVI and EVI, 0.05° for temperature. Water has no value; NDVI and EVI also have none for snow and polar night.'),
  },
  supportedVariables: ['ndvi', 'evi', 'lst_night'],
  provenanceType: 'satellite_observation',
  requiresAuth: false,
  requiresProxy: false,
  supportsVariable: (id: VariableId) => id in PRODUCTS,

  async fetchTimeSeries({ lat, lon, variableId, signal }: ConnectorFetchOptions): Promise<ConnectorFetchResult> {
    const product = PRODUCTS[variableId];
    if (!product) {
      return { points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS', statusMessage: `Variable "${variableId}" is not supported by the VIIRS connector.` };
    }
    try {
      const series = await savedOr(`${GIBS}#${product.layer}/${lat.toFixed(3)},${lon.toFixed(3)}`, 7, () => readSeries(product, lat, lon, signal));
      const valid = series.data.filter((p) => p.value !== null);
      if (valid.length < 24) {
        return {
          points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS (NOAA-20)', unavailable: true,
          statusMessage: `${product.empty} in only ${valid.length} months since ${FIRST_YEAR}. This is usual over water${variableId === 'lst_night' ? '' : ', ice and permanent snow'}. Choose a point on land.`,
        };
      }
      return {
        points: processTimeSeries(series.data),
        provenance: 'satellite_observation',
        sourceLabel: `VIIRS on NOAA-20 (${product.version.split(' ')[0]}), ${product.size}, through NASA GIBS`,
        statusMessage: `${valid.length} months of VIIRS ${product.name} since ${FIRST_YEAR}. ${product.note}`,
        dataVersion: `${product.version}, from NASA GIBS`,
        downloadedAt: series.downloadedAt,
        latestValidObservation: valid[valid.length - 1].date,
      };
    } catch (err) {
      signal?.throwIfAborted();
      if (variableId === 'lst_night') {
        const reason = err instanceof Error ? err.message : String(err);
        return { points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS (NOAA-20)', statusMessage: `The night surface temperature could not be downloaded: ${reason}. Try again in a few minutes.` };
      }
      console.warn('VIIRS request failed, trying MODIS:', err);
      return modisConnector.fetchTimeSeries({ lat, lon, variableId, signal });
    }
  },
};
