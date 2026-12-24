import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countryGrid, parseCountries } from '../src/services/countries';
import { powerConnector } from '../src/services/connectors/powerConnector';
import { countryTiles, fetchCountryMean } from '../src/services/connectors/powerCountry';

const countries = parseCountries(JSON.parse(readFileSync('public/data/countries.geojson', 'utf8')));
const byId = (id: string) => countries.find((c) => c.id === id)!;

/** Stands in for NASA POWER: every grid cell in the box, with a value that depends on where it is. */
function serve(parameter: string, step: [number, number], origin: [number, number], value: (lat: number, lon: number, month: number) => number) {
  return vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const [w, e, s, n] = ['longitude-min', 'longitude-max', 'latitude-min', 'latitude-max'].map((k) => Number(q.get(k)));
    const features = [];
    for (let lat = origin[0]; lat <= 90; lat += step[0]) {
      for (let lon = origin[1]; lon < 180; lon += step[1]) {
        if (lat < s || lat > n || lon < w || lon > e) continue;
        const series: Record<string, number> = {};
        for (let y = 2000; y <= 2002; y++) for (let m = 1; m <= 13; m++) series[`${y}${String(m).padStart(2, '0')}`] = m === 13 ? 9999 : value(lat, lon, m);
        features.push({ geometry: { coordinates: [lon, lat, 0] }, properties: { parameter: { [parameter]: series } } });
      }
    }
    return { ok: true, status: 200, json: async () => ({ features }) };
  });
}
const range = { startYear: 2000, endYear: 2002 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('country tiles', () => {
  it('cover every cell of every country within the limits of the API', () => {
    for (const country of countries) {
      const tiles = countryTiles(country);
      for (const t of tiles) {
        for (const size of [t.north - t.south, t.east - t.west]) {
          expect(size, country.name).toBeGreaterThanOrEqual(2);
          expect(size, country.name).toBeLessThanOrEqual(10);
        }
        expect(t.south >= -90 && t.north <= 90 && t.west >= -180 && t.east <= 180).toBe(true);
      }
      for (const cells of [countryGrid(country, 0.5, 0.625), countryGrid(country, 1, 1, -89.5, -179.5)]) {
        const missed = cells.filter((c) => !tiles.some((t) => c.lat >= t.south && c.lat <= t.north && c.lon >= t.west && c.lon <= t.east));
        expect(missed, country.name).toEqual([]);
      }
    }
  });
});

describe('country mean', () => {
  it('weights by area and counts cells shared by tiles once', async () => {
    const country = byId('FRA');
    vi.stubGlobal('fetch', serve('T2M', [0.5, 0.625], [-90, -180], (lat, _lon, m) => lat + m));
    const res = await fetchCountryMean(country, 'temp_air', range);
    const cells = countryGrid(country, 0.5, 0.625);
    const total = cells.reduce((s, c) => s + c.weight, 0);
    const expected = cells.reduce((s, c) => s + c.weight * (c.lat + 1), 0) / total;
    expect(res.points.length).toBe(36); // no annual means
    expect(res.points[0].raw).toBeCloseTo(expected, 2);
    expect(res.statusMessage).toContain(`mean of the ${cells.length} NASA POWER grid cell(s) (0.5° x 0.625°)`);
  });

  it('recognises the 1° grid, and converts units', async () => {
    vi.stubGlobal('fetch', serve('ALLSKY_SFC_SW_DWN', [1, 1], [-89.5, -179.5], () => 4.8));
    const solar = await fetchCountryMean(byId('BGD'), 'radiation_sw', range);
    expect(solar.points[0].raw).toBe(200); // 4.8 kWh/m²/day in W/m²
    expect(solar.statusMessage).toContain('1° x 1°');
    vi.stubGlobal('fetch', serve('PRECTOTCORR', [0.5, 0.625], [-90, -180], () => 2));
    const rain = await fetchCountryMean(byId('BGD'), 'precip', range);
    expect(rain.points.slice(0, 2).map((p) => p.raw)).toEqual([62, 58]); // January and February 2000
  });

  it('leaves months missing when much of the country has no value', async () => {
    vi.stubGlobal('fetch', serve('T2M', [0.5, 0.625], [-90, -180], (lat, _lon, m) => (m === 1 && lat > 24 ? -999 : 20)));
    const res = await fetchCountryMean(byId('BGD'), 'temp_air', { ...range, startYear: 1999 });
    expect(res.points[0].raw).toBeNull();
    expect(res.points[1].raw).toBe(20);
  });

  it('shows nothing rather than a partial or invented average when a tile fails', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const good = serve('T2M', [0.5, 0.625], [-90, -180], () => 20);
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (++calls === 2 || calls > 4 ? { ok: false, status: 503 } : good(url))));
    const pending = fetchCountryMean(byId('IND'), 'temp_air', range);
    await vi.runAllTimersAsync();
    const res = await pending;
    expect(res.points).toEqual([]);
    expect(res.statusMessage).toContain('A partial average would be misleading');
  });

  it('tries again when the service is busy', async () => {
    vi.useFakeTimers();
    const good = serve('T2M', [0.5, 0.625], [-90, -180], () => 20);
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (++calls === 1 ? { ok: false, status: 429 } : good(url))));
    const pending = fetchCountryMean(byId('NPL'), 'temp_air', range);
    await vi.runAllTimersAsync();
    expect((await pending).points.length).toBe(36);
  });

  it('says so when a variable has no gridded source', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const res = await fetchCountryMean(byId('BGD'), 'ndvi', range);
    expect(res.points).toEqual([]);
    expect(res.statusMessage).toContain('not available for this variable');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('gives single pixels the same units', async () => {
    const values = Object.fromEntries(Array.from({ length: 36 }, (_, i) => [`${2000 + Math.floor(i / 12)}${String((i % 12) + 1).padStart(2, '0')}`, 4.8]));
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ properties: { parameter: { ALLSKY_SFC_SW_DWN: values } } }) }));
    const res = await powerConnector.fetchTimeSeries({ lat: 24, lon: 90, variableId: 'radiation_sw', ...range });
    expect(res.points[0].raw).toBe(200);
  });
});
