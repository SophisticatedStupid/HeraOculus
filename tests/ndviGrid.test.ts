import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, expect, it, vi } from 'vitest';
import { fetchCountryCells, fetchCountryMean } from '../src/services/connectors/powerCountry';
import { trendMap } from '../src/services/climate/maps';
import { parseCountries } from '../src/services/countries';

beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => (existsSync(`public${url}`) ? new Response(readFileSync(`public${url}`), { headers: { 'content-type': url.endsWith('.json') ? 'application/json' : 'application/octet-stream' } }) : new Response('', { status: 404 })));
});
const country = (id: string) => parseCountries(JSON.parse(readFileSync('public/data/countries.geojson', 'utf8'))).find((c) => c.id === id)!;

it('averages real NDVI over a country', async () => {
  const mean = async (id: string) => {
    const r = await fetchCountryMean(country(id), 'ndvi');
    expect(r.sourceLabel).toContain('MODIS Terra to 2019 and VIIRS from 2020');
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

it('shows the same change in 2020 as a satellite that was not switched', async () => {
  // Suomi NPP alone, 2020-2022 minus 2017-2019, from docs/validation-ndvi.md: [south, north, west, east, change].
  const regions = { india: [10, 30, 72, 86, 0.0346], brazil: [-25, 0, -65, -42, -0.0098], australia: [-37, -15, 115, 150, 0.0105], sahel: [11, 16, -10, 35, 0.0116] };
  for (const [id, [s, n, w, e, change]] of Object.entries(regions)) {
    const box = { id, name: id, label: [(s + n) / 2, (w + e) / 2], areaKm2: 1e6, polygons: [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]] };
    const { points } = await fetchCountryMean(box as never, 'ndvi', { startYear: 2017, endYear: 2022 });
    const mean = (from: number) => {
      const v = points.filter((p) => p.raw !== null && Number(p.date.slice(0, 4)) >= from && Number(p.date.slice(0, 4)) < from + 3).map((p) => p.raw!);
      return v.reduce((a, b) => a + b, 0) / v.length;
    };
    expect(Math.abs(mean(2020) - mean(2017) - change), id).toBeLessThan(0.006);
  }
}, 60000);

it('refuses a place without land', async () => {
  const sea = { id: 'x', name: 'Sea', label: [0, -30], areaKm2: 1e5, polygons: [[[[-32, -1], [-28, -1], [-28, 2], [-32, 2], [-32, -1]]]] };
  await expect(fetchCountryCells(sea as never, 'ndvi')).rejects.toThrow('no vegetation data');
});
