import { expect, it } from 'vitest';
import { cropModel, parseWorldBank, parseYields, seasonWeather } from '../src/services/climate/crops';
import { seeded } from '../src/services/climate/drought';

const normal = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
function simulate(seed: number, perDegree: number, perMm: number, noise: number, n = 42) {
  const r = seeded(seed);
  const weather = Array.from({ length: n + 1 }, (_, i) => ({ year: 1981 + i, temperature: 27 + 0.02 * i + 0.5 * normal(r), rain: 1500 + 250 * normal(r) }));
  const yields = weather.map((w, i) => ({ year: w.year, value: 2 + 0.06 * i + perDegree * (w.temperature - 27) + perMm * (w.rain - 1500) + noise * normal(r) }));
  return { weather, yields, truth: yields[n].value };
}

it('finds a weather effect that is there', () => {
  const { weather, yields } = simulate(1, -0.3, 0.0004, 0.08);
  const r = cropModel(yields, weather);
  expect(r.verdict).toBe('helps');
  const truth = (100 * -0.3) / r.meanYield;
  expect(r.warming.range[0]).toBeLessThan(truth);
  expect(r.warming.range[1]).toBeGreaterThan(truth);
  expect(r.wetter.percent).toBeGreaterThan(0);
});

it('rarely claims that weather helps when it does not, and its ranges hold', () => {
  let [claims, covered, effects] = [0, 0, 0];
  const runs = 150;
  for (let s = 0; s < runs; s++) {
    const none = simulate(100 + s, 0, 0, 0.15);
    const r = cropModel(none.yields, none.weather);
    if (r.verdict === 'helps') claims++;
    const some = simulate(1000 + s, -0.3, 0.0004, 0.12);
    const known = cropModel(some.yields.slice(0, -1), some.weather);
    if (some.truth >= known.next!.low && some.truth <= known.next!.high) covered++;
    const truth = (100 * -0.3) / known.meanYield;
    if (truth >= known.warming.range[0] && truth <= known.warming.range[1]) effects++;
  }
  console.log({ claims: claims / runs, covered: covered / runs, effects: effects / runs });
  expect(claims / runs).toBeLessThan(0.05);
  expect(covered / runs).toBeGreaterThan(0.84);
  expect(effects / runs).toBeGreaterThan(0.87);
}, 120000);

it('uses only earlier years for each prediction', () => {
  const { weather, yields } = simulate(5, -0.3, 0.0004, 0.08);
  const before = cropModel(yields, weather).rows[25].predicted;
  const changed = yields.map((v, i) => (i > 25 ? { ...v, value: v.value * 3 } : v));
  expect(cropModel(changed, weather).rows[25].predicted).toBe(before);
});

it('puts a season over New Year into the year of the harvest', () => {
  const months = Array.from({ length: 36 }, (_, i) => ({ date: `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, value: i }));
  const w = seasonWeather(months, months, 11, 2);
  expect(w.map((v) => v.year)).toEqual([2001, 2002]);
  expect(w[0].temperature).toBe((10 + 11 + 12 + 13) / 4);
  expect(w[0].rain).toBe(46);
  expect(seasonWeather(months, months, 1, 12)).toHaveLength(3);
});

it('reads tables and World Bank answers', () => {
  expect(parseYields('Year,Yield\n2001,3.4\n2000,3.2\n2002,\n')).toEqual([{ year: 2000, value: 3.2 }, { year: 2001, value: 3.4 }]);
  expect(parseYields('2000;3,2\n2001;3,4')[1].value).toBe(3.4);
  expect(() => parseYields('2000,3\n2000,4')).toThrow('more than once');
  expect(() => parseYields('hello')).toThrow('No line');
  expect(parseWorldBank([{ lastupdated: '2026-07-01' }, [{ date: '2001', value: 3400 }, { date: '2000', value: 3200 }, { date: '2025', value: null }]])).toEqual({ yields: [{ year: 2000, value: 3.2 }, { year: 2001, value: 3.4 }], updated: '2026-07-01' });
  expect(() => parseWorldBank([{ message: [] }])).toThrow('no cereal yields');
});
