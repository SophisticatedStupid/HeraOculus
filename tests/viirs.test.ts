import { deflateSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { viirsConnector } from '../src/services/connectors/viirsConnector';
import { centreColour, parseColourTable } from '../src/services/gibsValues';

/** A PNG picture, each row stored with the given filter. */
function png(pixels: number[][], filters: number[]): ArrayBuffer {
  const width = pixels[0].length / 4;
  const rows = pixels.map((row, y) => {
    const at = (r: number, x: number) => (r < 0 || x < 0 ? 0 : pixels[r][x]);
    return [filters[y], ...row.map((v, x) => {
      const [a, b, c] = [at(y, x - 4), at(y - 1, x), at(y - 1, x - 4)];
      const p = a + b - c;
      const nearest = [a, b, c].reduce((best, n) => (Math.abs(p - n) < Math.abs(p - best) ? n : best));
      return (v - [0, a, b, Math.floor((a + b) / 2), nearest][filters[y]] + 256) % 256;
    })];
  });
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(pixels.length, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const file = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))]);
  return new Uint8Array(file).buffer;
}
const plain = (rgba: number[]) => png([0, 1, 2].map(() => [...rgba, ...rgba, ...rgba]), [0, 0, 0]);

afterEach(() => vi.unstubAllGlobals());

it('reads the centre pixel whatever filter a row is stored with', async () => {
  const pixels = [0, 1, 2].map((y) => Array.from({ length: 12 }, (_, x) => (x % 4 === 3 ? 255 : (37 * x + 91 * y + x * y * 13) % 256)));
  for (let f = 0; f < 5; f++) {
    for (let g = 0; g < 5; g++) expect(await centreColour(png(pixels, [f, g, 0]))).toBe(pixels[1].slice(4, 7).join(','));
  }
  expect(await centreColour(plain([1, 2, 3, 0]))).toBeNull();
  await expect(centreColour(new TextEncoder().encode('<ServiceException>'.repeat(5)).buffer as ArrayBuffer)).rejects.toThrow('did not draw');
});

const entries = Array.from({ length: 120 }, (_, i) => `<ColorMapEntry rgb="${i},9,9" transparent="false" sourceValue="[0,1)" value="[${(i / 200).toFixed(3)},${((i + 1) / 200).toFixed(3)})" ref="${i}"/>`);
const colours = `<ColorMapEntry rgb="0,26,105" transparent="true" value="[-0.3,-0.2)" nodata="true" ref="x"/>${entries.join('')}`;

it('takes the middle of each colour step and leaves out colours for no data', () => {
  const table = parseColourTable(colours);
  expect(table['100,9,9']).toBeCloseTo(0.5025, 6);
  expect(table['0,26,105']).toBeUndefined();
});

const gibs = (colour: (month: string) => number[]) => vi.fn(async (url: string) =>
  url.includes('colormaps') ? new Response(colours) : new Response(plain(colour(url.match(/TIME=(\d{4}-\d{2})/)![1])), { headers: { 'content-type': 'image/png' } }));

it('builds a monthly series, keeps gaps and drops months that are not out yet', async () => {
  vi.stubGlobal('fetch', gibs((m) => (m === '2020-02' || m > '2023-06' ? [0, 0, 0, 0] : [Number(m.slice(5)) * 5, 9, 9, 255])));
  const r = await viirsConnector.fetchTimeSeries({ lat: 23.75, lon: 90.25, variableId: 'ndvi' });
  expect(r.sourceLabel).toContain('VIIRS');
  expect([r.points[0].date, r.points[r.points.length - 1].date, r.points.length]).toEqual(['2018-01', '2023-06', 66]);
  expect(r.points.find((p) => p.date === '2020-02')!.raw).toBeNull();
  expect(r.points.find((p) => p.date === '2021-04')!.raw).toBeCloseTo(0.1025, 6);
});

it('gives the night temperature in °C and never falls back to another satellite', async () => {
  const table = `<ColorMapEntry rgb="1,1,1" transparent="false" value="[0.02,200.00)" ref="a"/>${Array.from({ length: 120 }, (_, i) => `<ColorMapEntry rgb="${i},9,9" transparent="false" value="[${(270 + 0.6 * i).toFixed(2)},${(270.6 + 0.6 * i).toFixed(2)})" ref="${i}"/>`).join('')}`;
  expect(parseColourTable(table)['1,1,1']).toBeUndefined();
  const asked = vi.fn(async (url: string) => (url.includes('colormaps') ? new Response(table) : new Response(plain([20, 9, 9, 255]))));
  vi.stubGlobal('fetch', asked);
  const r = await viirsConnector.fetchTimeSeries({ lat: 23.75, lon: 90.25, variableId: 'lst_night' });
  expect(r.points[0].raw).toBeCloseTo(270 + 12.3 - 273.15, 6);
  expect(r.sourceLabel).toContain('VJ121C3');
  expect(asked.mock.calls.some(([u]) => u.includes('VIIRS_NOAA20_L3_Land_Surface_Temp_Monthly_Night'))).toBe(true);

  const failing = vi.fn(async () => new Response('', { status: 404 }));
  vi.stubGlobal('fetch', failing);
  const f = await viirsConnector.fetchTimeSeries({ lat: 10, lon: 10, variableId: 'lst_night' });
  expect(f.points).toHaveLength(0);
  expect(f.statusMessage).toContain('could not be downloaded');
});

it('says that water has no vegetation instead of showing other data', async () => {
  vi.stubGlobal('fetch', gibs(() => [0, 0, 0, 0]));
  const r = await viirsConnector.fetchTimeSeries({ lat: 0, lon: -120, variableId: 'evi' });
  expect([r.points.length, r.unavailable]).toEqual([0, true]);
  expect(r.statusMessage).toContain('over water');
});
