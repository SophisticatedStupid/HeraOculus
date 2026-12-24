import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AreaMean, countryGrid, findCountryAt, mainBounds, parseCountries, simplifiedBoundary } from '../src/services/countries';

const countries = parseCountries(JSON.parse(readFileSync('public/data/countries.geojson', 'utf8')));
const byId = (id: string) => countries.find((c) => c.id === id)!;
const square = (west: number, south: number, size: number, hole?: number[][]) => ({
  id: 'T', name: 'Test', label: [south, west] as [number, number], areaKm2: 0,
  polygons: [[[[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]], ...(hole ? [hole] : [])]],
});

describe('country boundaries', () => {
  it('has every country once, with a name and an area', () => {
    expect(countries.length).toBe(242);
    expect(new Set(countries.map((c) => c.id)).size).toBe(242);
    expect(countries.every((c) => c.name && c.areaKm2 > 0 && c.polygons.length > 0)).toBe(true);
  });

  it('finds the country at a point, and none at sea', () => {
    const at = (lat: number, lon: number) => findCountryAt(countries, lat, lon)?.id;
    expect(at(23.81, 90.41)).toBe('BGD'); // Dhaka
    expect(at(-29.6, 28.2)).toBe('LSO'); // Lesotho, a hole in South Africa
    expect(at(-26.2, 28.04)).toBe('ZAF');
    expect(at(66.0, -172.0)).toBe('RUS'); // east of the 180° line
    expect(at(0, -30)).toBeUndefined();
  });

  it('zooms to the main landmass of countries that cross the 180° line', () => {
    const [[, west], [, east]] = mainBounds(byId('FJI'));
    expect(east - west).toBeLessThan(5);
  });
});

describe('country grid', () => {
  it('weights cells by the area inside the boundary', () => {
    // A 1° box centred on a grid point: one whole cell, four half cells, four quarters.
    const cells = countryGrid(square(9.5, 0 - 0.5, 1), 0.5, 0.5);
    expect(cells.length).toBe(9);
    const weights = cells.map((c) => c.weight / (0.25 * 111.195 ** 2)).sort((a, b) => a - b);
    [0.25, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.5, 1].forEach((w, i) => expect(weights[i]).toBeCloseTo(w, 2));
  });

  it('leaves holes out', () => {
    const hole = [[11, 1], [12, 1], [12, 2], [11, 2], [11, 1]];
    const area = (cells: { weight: number }[]) => cells.reduce((s, c) => s + c.weight, 0);
    expect(area(countryGrid(square(10, 0, 4, hole), 0.5, 0.625)) / area(countryGrid(square(10, 0, 4), 0.5, 0.625))).toBeCloseTo(15 / 16, 3);
  });

  it('adds up to the area of every country, on both grids NASA POWER uses', () => {
    for (const country of countries) {
      for (const cells of [countryGrid(country, 0.5, 0.625), countryGrid(country, 1, 1, -89.5, -179.5)]) {
        const sum = cells.reduce((s, c) => s + c.weight, 0);
        expect(Math.abs(sum / country.areaKm2 - 1), country.name).toBeLessThan(country.areaKm2 > 1000 ? 0.01 : 0.05);
        expect(cells.every((c) => c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon < 180)).toBe(true);
      }
    }
  });
});

describe('area mean', () => {
  it('weights by area and keeps thinly covered months missing', () => {
    const mean = new AreaMean();
    mean.add(3, '2020-02', 10);
    mean.add(3, '2020-01', 10);
    mean.add(1, '2020-01', 20);
    mean.add(1, '2020-02', null);
    expect(mean.result(4)).toEqual([
      { date: '2020-01', value: 12.5 },
      { date: '2020-02', value: null }, // 75% of the area
    ]);
    // Cells that never arrived count as missing area too.
    expect(mean.result(5).every((m) => m.value === null)).toBe(true);
    expect(mean.result(4.2)[0].value).toBe(12.5);
  });
});

describe('simplified boundary', () => {
  it('stays small and keeps the area', () => {
    for (const id of ['CAN', 'RUS', 'IDN', 'BGD', 'VAT']) {
      const country = byId(id);
      const polygons = simplifiedBoundary(country);
      expect(polygons.flat(2).length).toBeLessThanOrEqual(1500);
      const area = countryGrid({ ...country, polygons }, 0.5, 0.625).reduce((s, c) => s + c.weight, 0);
      expect(Math.abs(area / country.areaKm2 - 1), id).toBeLessThan(0.12);
    }
  });
});
