import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { countryGrid } from '../src/services/countries';

const read = (path: string) => JSON.parse(readFileSync(`public/data/${path}`, 'utf8'));
const index = read('regions.json') as Record<string, Record<string, number>>;

it.each(['admin1', 'admin2', 'basin'])('has a file for every entry of %s, with outlines that hold area', (layer) => {
  const files = readdirSync(`public/data/${layer}`).map((f) => f.replace('.json', '')).sort();
  expect(files).toEqual(Object.keys(index[layer]).sort());
  const ids = new Set<string>();
  for (const id of files) {
    const { areas, source, licence } = read(`${layer}/${id}.json`);
    expect(areas).toHaveLength(index[layer][id]);
    expect(source && licence).toBeTruthy();
    for (const a of areas) {
      expect(ids.has(a.id)).toBe(false);
      ids.add(a.id);
      expect(a.areaKm2).toBeGreaterThanOrEqual(0); // tiny islands round to 0
    }
  }
}, 60000);

it('gives grid cells that add up to the size of the area', () => {
  const dhaka = read('admin2/BGD.json').areas.find((a: { name: string }) => a.name === 'Dhaka District');
  const ganges = read('basin/as.json').areas.find((a: { name: string }) => /Ganges.*whole/.test(a.name));
  for (const a of [dhaka, ganges]) {
    const sum = countryGrid(a, 0.5, 0.625).reduce((s, c) => s + c.weight, 0);
    expect(Math.abs(sum / a.areaKm2 - 1)).toBeLessThan(0.02);
  }
  // Published sizes: Dhaka District 1,464 km2; Ganges-Brahmaputra-Meghna about 1.6 to 1.75 million km2.
  expect(dhaka.areaKm2).toBeGreaterThan(1400);
  expect(ganges.areaKm2).toBeGreaterThan(1.5e6);
});
