import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { analyseGas, Monthly, NO_GAS_DATA, readGas, yearly } from '../src/services/atmosphere';
import { parseColourTable } from '../src/services/gibsValues';
import type { MonthValue } from '../src/services/gibsValues';

afterEach(() => vi.unstubAllGlobals());

/** Season of size 5 on a rise of 1 per year. */
const months = (from: number, to: number, change: (year: number, month: number, value: number) => Partial<MonthValue> = () => ({})): MonthValue[] =>
  Array.from({ length: (to - from + 1) * 12 }, (_, i) => {
    const [y, m] = [from + Math.floor(i / 12), (i % 12) + 1];
    const value = 20 + (y - from) + 5 * Math.cos((2 * Math.PI * m) / 12);
    return { date: `${y}-${String(m).padStart(2, '0')}`, value, ...change(y, m, value) };
  });

it('finds the rise under the seasons, also when months are missing', () => {
  expect(yearly(months(2005, 2020)).trend!.perDecade).toBeCloseTo(10, 6);
  // Without the correction for the season, a year without winter would look 2 lower.
  const gaps = yearly(months(2005, 2020, (y, m) => (y % 3 === 0 && (m === 12 || m === 1) ? { value: null } : {})));
  expect(gaps.trend!.perDecade).toBeGreaterThan(9.5);
  expect(gaps.trend!.perDecade).toBeLessThan(10.5);
  const poor = yearly(months(2005, 2020, (y, m) => (y === 2010 && m > 6 ? { value: null } : {})));
  expect(poor.values[5]).toBeNaN();
});

it('leaves a calendar month out of every year once it was beyond the scale', () => {
  const y = yearly(months(2005, 2020, (_, m, v) => (m <= 2 && v > 30 ? { value: null, beyond: 'above' } : {})));
  expect(y.leftOut).toEqual([1, 2]);
  expect(y.trend!.perDecade).toBeCloseTo(10, 6);
});

it('gives no trend for fewer than ten years', () => {
  expect(yearly(months(2015, 2022)).trend).toBeNull();
  expect(yearly([]).trend).toBeNull();
});

const source: Omit<Monthly, 'months'> = { source: 's', method: 'm', limits: [], references: [] };
it('says rose, fell or no clear trend, and refuses a place without data', () => {
  const noise = (i: number) => Math.sin(i * 12.9898) * 43758.5453 % 1;
  const rising = analyseGas('CH4', 10, 10, { ...source, months: months(2003, 2020) });
  expect(rising.record.findings[0]).toMatch(/rose from 2003 to 2020: \+10\.0 ppb per decade/);
  const flat = analyseGas('CH4', 10, 10, { ...source, months: months(2003, 2020, (y) => ({ value: 1800 + noise(y) })) });
  expect(flat.record.findings[0]).toContain('no clear steady trend');
  expect(analyseGas('CH4', 10, 10, { ...source, months: months(2003, 2020) }, 2010).yearly.years[0]).toBe(2010);
  expect(() => analyseGas('CO', 0, 0, { ...source, months: months(2003, 2020, () => ({ value: null })) })).toThrow('no Carbon monoxide');
  expect(NO_GAS_DATA.SO2).toContain('no sulfur dioxide record');
});

it('shows the known changes of NO2 in the bundled record', async () => {
  vi.resetModules();
  const fresh = await import('../src/services/atmosphere');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(readFileSync(`public${url}`))));
  const mean = async (lat: number, lon: number, from: number) => {
    const { yearly: y } = fresh.analyseGas('NO2', lat, lon, await fresh.readGas('NO2', lat, lon));
    return y.values.slice(from - y.years[0], from - y.years[0] + 3).reduce((a, b) => a + b, 0) / 3;
  };
  // Los Angeles fell by about half, Dhaka rose, Shanghai peaked around 2010, the Amazon stayed clean.
  expect((await mean(34, -118.2, 2017)) / (await mean(34, -118.2, 2005))).toBeLessThan(0.6);
  expect((await mean(23.7, 90.4, 2016)) / (await mean(23.7, 90.4, 2005))).toBeGreaterThan(1.6);
  expect((await mean(31.2, 121.5, 2010)) / (await mean(31.2, 121.5, 2020))).toBeGreaterThan(1.3);
  expect(await mean(-5, -65, 2015)).toBeLessThan(0.5);
});

it('reads NO2 of the right cell from the bundled grid', async () => {
  const meta = { first: '2004-12', months: 3, south: -60, step: 0.5, tile: 60, tiles: ['3_10'], version: 'v', downloadedAt: '2026-01-01T00:00:00Z' };
  // Shanghai, 31.2 N 121.5 E: row 182, column 603, so tile 3_10, cell 2 / 3.
  const cells = new Uint8Array(60 * 60 * 3).fill(255);
  cells.set([178, 254, 255], (2 * 60 + 3) * 3);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('meta.json') ? Response.json(meta) : new Response(gzipSync(cells)))));
  const { months: got } = await readGas('NO2', 31.2, 121.5);
  expect(got).toEqual([{ date: '2004-12', value: 10 }, { date: '2005-01', value: null, beyond: 'above' }, { date: '2005-02', value: null }]);
  const sea = await readGas('NO2', 0, -140);
  expect(() => analyseGas('NO2', 0, -140, sea)).toThrow('no NO₂ data here');
  const south = await readGas('NO2', -80, 0);
  expect(south.months.every((m) => m.value === null)).toBe(true);
});

it('reads colour tables with infinite ends', () => {
  const steps = Array.from({ length: 5 }, (_, i) => `<ColorMapEntry rgb="${i},1,1" transparent="false" value="[${1600 + 2 * i}.0,${1602 + 2 * i}.0)"/>`);
  const table = parseColourTable(`<ColorMapEntry rgb="9,9,9" transparent="false" value="[-INF,1600.0)"/>${steps.join('')}<ColorMapEntry rgb="8,8,8" transparent="false" value="[2.0e+03,+INF)"/>`);
  expect(table).toEqual({ '0,1,1': 1601, '1,1,1': 1603, '2,1,1': 1605, '3,1,1': 1607, '4,1,1': 1609, '9,9,9': -Infinity, '8,8,8': Infinity });
});
