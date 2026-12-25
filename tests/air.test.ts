import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { airRecord } from '../src/components/Maps/AirPanel';
import { airQuality, attributable, coarsen, summarizeAir } from '../src/services/climate/air';
import { parseCountries } from '../src/services/countries';
import { vi, beforeAll } from 'vitest';

beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => new Response(readFileSync(`public${url}`), { headers: { 'content-type': url.endsWith('.json') ? 'application/json' : 'application/octet-stream' } }));
});
const country = (id: string) => parseCountries(JSON.parse(readFileSync('public/data/countries.geojson', 'utf8'))).find((c) => c.id === id)!;
const cell = (people: number, pm: number[]) => ({ lat: 0.1, lon: 0.1, weight: 100, people, pm });

it('weights by people, not by land', () => {
  const r = summarizeAir([cell(900, Array(12).fill(40)), cell(100, Array(12).fill(4))], 2000, 0.2);
  expect(r.perPerson[11]).toBeCloseTo(36.4);
  expect(r.areaMean[11]).toBe(22);
  expect(r.shares[11]).toEqual([0.1, 0, 0, 0, 0, 0.9]);
});

it('gives the attributable share by hand', () => {
  expect(attributable([{ people: 1, pm: 15 }], 1.08)).toBeCloseTo(1 - 1 / 1.08, 10);
  expect(attributable([{ people: 1, pm: 5 }], 1.08)).toBe(0);
  expect(attributable([{ people: 5, pm: 15 }, { people: 5, pm: 3 }], 1.08)).toBeCloseTo(0.04 / 1.04, 10);
  expect(attributable([{ people: 1, pm: 90 }], 1.06, 35)).toBeCloseTo(1 - 1.06 ** -3, 10);
});

it('keeps people and means when cells are joined', () => {
  const cells = Array.from({ length: 16 }, (_, i) => ({ lat: 0.1 + 0.2 * Math.floor(i / 4), lon: 0.1 + 0.2 * (i % 4), weight: 1, people: i, pm: [i] }));
  const joined = coarsen(cells, 0.2, 2);
  expect(joined).toHaveLength(4);
  expect(joined.reduce((s, c) => s + c.people, 0)).toBe(120);
  expect(joined[0]).toMatchObject({ pm: [2.5] });
  expect(joined[0].lat).toBeCloseTo(0.2);
});

it('reads the bundled data for Bangladesh', async () => {
  const r = await airQuality(country('BGD'));
  expect(r.people / 1e6).toBeGreaterThan(150);
  expect(r.people / 1e6).toBeLessThan(180);
  expect(r.years).toHaveLength(25);
  const now = r.perPerson[24];
  expect(now).toBeGreaterThan(40);
  expect(now).toBeLessThan(80);
  expect(r.deaths[0]).toBeLessThan(r.deaths[1]);
  const dhaka = await airQuality({ lat: 23.8103, lon: 90.4125 });
  expect(dhaka.cells).toHaveLength(1);
  expect(Math.abs(dhaka.cells[0].lat - 23.8103)).toBeLessThanOrEqual(0.1);
  expect(Math.abs(dhaka.cells[0].lon - 90.4125)).toBeLessThanOrEqual(0.1);
  console.log(airRecord(r, 'Bangladesh').findings, dhaka.perPerson.at(-1), airRecord(r, 'x').bangla);
});

it('handles a big country and says so when there is no data', async () => {
  const t = Date.now();
  const r = await airQuality(country('RUS'));
  console.log(r.cells.length, r.map.length, r.mapStep, r.people / 1e6, Date.now() - t);
  expect(r.map.length).toBeLessThan(6500);
  await expect(airQuality({ lat: 0, lon: -140 })).rejects.toThrow('no PM2.5');
}, 60000);
