import { expect, it } from 'vitest';
import { generateFloodScript, WATER_DB } from '../src/services/gee/floodScript';

const options = { west: 91, south: 24.8, east: 91.2, north: 25, before: ['2022-04-01', '2022-05-01'], during: ['2022-06-15', '2022-06-30'], orbit: 'ASCENDING', polarization: 'vh', name: "Sylhet'); evil(" } as const;
const make = (o: object = {}) => generateFloodScript({ ...options, ...o } as never);

it('writes a script that parses and holds the rule of the app', () => {
  const script = make();
  expect(() => new Function(script)).not.toThrow();
  expect(script).not.toContain('evil(');
  expect(script).toContain(`var waterBelow = ${WATER_DB.vh};`);
  expect(script).toContain('[91, 24.8, 91.2, 25]');
});

it('refuses impossible areas and dates', () => {
  expect(() => make({ east: 90 })).toThrow('valid box');
  expect(() => make({ during: ['2022-04-15', '2022-04-20'] })).toThrow('must end before');
  expect(() => make({ before: ["x'", '2022-05-01'] })).toThrow('start date');
});
