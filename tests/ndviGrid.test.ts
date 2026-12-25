import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, expect, it, vi } from 'vitest';
import { fetchCountryCells, fetchCountryMean } from '../src/services/connectors/powerCountry';
import { trendMap } from '../src/services/climate/maps';
import { parseCountries } from '../src/services/countries';

beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => (existsSync(`public${url}`) ? new Response(readFileSync(`public${url}`), { headers: { 'content-type': url.endsWith('.json') ? 'application/json' : 'application/octet-stream' } }) : new Response('', { status: 404 })));
});
const country = (id: string) => parseCountries(JSON.parse(readFileSync('public/data/countries.geojson', 'utf8'))).find((c) => c.id === id)!;

it('averages real MODIS NDVI over a country', async () => {
  const mean = async (id: string) => {
    const r = await fetchCountryMean(country(id), 'ndvi');
    expect(r.sourceLabel).toContain('MODIS');
    expect(r.points[0].date).toBe('2000-03');
    const v = r.points.map((p) => p.raw).filter((x) => x !== null);
    return v.reduce((a, b) => a + b, 0) / v.length;
  };
  const [brazil, bangladesh, egypt] = [await mean('BRA'), await mean('BGD'), await mean('EGY')];
  expect(brazil).toBeGreaterThan(0.6);
  expect(bangladesh).toBeGreaterThan(0.45);
  expect(egypt).toBeLessThan(0.15);
  expect(brazil).toBeGreaterThan(bangladesh);
});

it('maps the trend from the first complete year', async () => {
  const grid = await fetchCountryCells(country('IND'), 'ndvi', { startYear: 1991 });
  const m = await trendMap(grid);
  expect(m.years[0]).toBe(2001);
  // India's greening since 2000 is well documented (Chen et al. 2019, Nature Sustainability 2, 122-129).
  expect(m.rising).toBeGreaterThan(2 * m.falling);
}, 60000);

it('refuses a place without land', async () => {
  const sea = { id: 'x', name: 'Sea', label: [0, -30], areaKm2: 1e5, polygons: [[[[-32, -1], [-28, -1], [-28, 2], [-32, 2], [-32, -1]]]] };
  await expect(fetchCountryCells(sea as never, 'ndvi')).rejects.toThrow('no vegetation data');
});
