/**
 * Numbers from the maps of NASA GIBS. Some products give every colour one narrow range of values, so
 * the colour of a pixel, looked up in NASA's own table, gives the value to within half a step.
 */
import { downloadJson } from './downloads';
import { unpackZlib } from './packed';

export const GIBS = 'https://gibs.earthdata.nasa.gov';
const PARALLEL_REQUESTS = 6;
const RETRY_DELAYS_MS = [1000, 3000, 8000];

export interface GibsMonthly {
  /** Name of a monthly layer. */
  layer: string;
  /** Name of its colour table. */
  colours: string;
  /** First month, "2018-01". */
  first: string;
  convert: (value: number) => number;
}

/** Middle of the range of values for each colour, "r,g,b"; colours for no data are left out. */
export function parseColourTable(xml: string): Record<string, number> {
  const steps: { rgb: string; from: number; to: number }[] = [];
  for (const [entry] of xml.matchAll(/<ColorMapEntry [^>]*>/g)) {
    const rgb = entry.match(/ rgb="([\d,]+)"/)?.[1];
    const range = entry.match(/ value="\[([^,]+),([^)\]]+)[)\]]"/)?.slice(1).map((v) => Number(v.replace('INF', 'Infinity')));
    if (rgb && range && !entry.includes('transparent="true"')) steps.push({ rgb, from: range[0], to: range[1] });
  }
  // The first and last colour of a table can stand for "anything lower" and "anything higher":
  // written with infinity they are kept, as a very wide step they are left out.
  const usual = steps.map((s) => s.to - s.from).sort((a, b) => a - b)[steps.length >> 1];
  const table: Record<string, number> = {};
  for (const { rgb, from, to } of steps) if (!isFinite(to - from) || to - from < 20 * usual) table[rgb] = (from + to) / 2;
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

/** Every complete month since the first one. */
function monthsUntil(first: string, now: Date): string[] {
  const [y, m] = first.split('-').map(Number);
  const start = y * 12 + m - 1;
  return Array.from({ length: now.getUTCFullYear() * 12 + now.getUTCMonth() - start }, (_, i) => `${Math.floor((start + i) / 12)}-${String(((start + i) % 12) + 1).padStart(2, '0')}`);
}

export interface MonthValue {
  date: string;
  value: number | null;
  /** There is a value, but it lies above or below the scale of the map. */
  beyond?: 'above' | 'below';
}

/** Monthly values of one place; months without data are null, and months that are not out yet are left out. */
export async function readMonthly({ layer, colours, first, convert }: GibsMonthly, lat: number, lon: number, signal?: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<MonthValue[]> {
  const { data: table } = await downloadJson<Record<string, number>>(`${GIBS}/colormaps/v1.3/${colours}.xml`, {
    signal, maxAgeDays: 30, parse: parseColourTable,
    check: (t: Record<string, number>) => (Object.keys(t).length < 100 ? 'NASA GIBS sent an unexpected colour table' : null),
  });
  const months = monthsUntil(first, new Date());
  const found = new Array<Omit<MonthValue, 'date'>>(months.length);
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, async () => {
    while (next < months.length) {
      const i = next++;
      const colour = await colourOf(layer, months[i], lat, lon, signal);
      const value = colour === null ? undefined : table[colour];
      found[i] = value === undefined ? { value: null } : isFinite(value) ? { value: convert(value) } : { value: null, beyond: value > 0 ? 'above' : 'below' };
      onProgress?.(++done, months.length);
    }
  }));
  let last = found.length - 1;
  while (last >= 0 && found[last].value === null && !found[last].beyond) last--;
  return months.slice(0, last + 1).map((date, i) => ({ date, ...found[i] }));
}
