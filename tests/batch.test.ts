import { describe, expect, it } from 'vitest';
import { batchRecord } from '../src/components/Maps/BatchPanel';
import { BatchPlace, meanOfPlaces, parsePlaces, runBatch, yearlyTable } from '../src/services/climate/batch';
import type { ConnectorFetchResult, VariableId } from '../src/services/connectors/types';
import { processTimeSeries } from '../src/services/statistics';
import { answer } from '../src/services/questions';
import { normals } from './validation/simulate';

const place = (name: string, lat: number, lon = 0): BatchPlace => ({ name, lat, lon });
/** 44 years of months; the latitude sets the trend per decade and the noise. */
function series(p: BatchPlace, from: number, trend: number, shift = 0): ConnectorFetchResult {
  const next = normals(Math.round(p.lat * 100) + 7);
  const yearly = Array.from({ length: 44 }, () => 0.2 * next());
  return {
    provenance: 'reanalysis_model', sourceLabel: 'Test source', statusMessage: 'ok', dataVersion: 'v1', downloadedAt: '2026-12-25T00:00:00Z',
    points: processTimeSeries(Array.from({ length: 44 * 12 }, (_, i) => {
      const y = Math.floor(i / 12);
      return { date: `${1981 + y}-${String((i % 12) + 1).padStart(2, '0')}`, value: 20 + 5 * Math.sin(((i % 12) * Math.PI) / 6) + yearly[y] + (trend * y) / 10 + (y >= 22 ? shift : 0) };
    }).filter((x) => Number(x.date.slice(0, 4)) >= from)),
  };
}

describe('list of places', () => {
  it('reads tables with a header in any order', () => {
    expect(parsePlaces('Lon;City;Lat\n90,41;Dhaka;23,81')).toEqual({ places: [{ name: 'Dhaka', lat: 23.81, lon: 90.41 }], problems: [] });
    expect(parsePlaces('\uFEFFid,latitude (deg),longitude (deg),height\r\nA,1,2,300').places).toEqual([{ name: 'A', lat: 1, lon: 2 }]);
  });
  it('reads plain lines, names with commas, and lines without a name', () => {
    expect(parsePlaces('Paris, France, 48.86, 2.35\n10, 200\n# note\n').places).toEqual([{ name: 'Paris, France', lat: 48.86, lon: 2.35 }, { name: '10.00, -160.00', lat: 10, lon: -160 }]);
  });
  it('names every line it cannot use, and keeps equal names apart', () => {
    const { places, problems } = parsePlaces('A, 1, 2\nA, 3, 4\nB, 120, 30\nC, north, 5\nD, , 7');
    expect(places.map((p) => p.name)).toEqual(['A', 'A (2)']);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain('wrong way round');
    expect(parsePlaces(Array.from({ length: 130 }, (_, i) => `P${i}, 1, ${i}`).join('\n'))).toMatchObject({ places: { length: 100 }, problems: ['Only the first 100 of 130 places are used'] });
  });
});

describe('batch', () => {
  const places = [place('Warm', 1), place('Warm twin', 1.01), place('Steady', 3), place('Broken', 4), place('Jump', 5)];
  const fetch = async (p: BatchPlace, variable: VariableId, from: number) => {
    if (p.name === 'Broken') return { points: [], provenance: 'reanalysis_model', sourceLabel: 'Test source', statusMessage: 'The source did not answer.' } as ConnectorFetchResult;
    if (p.name === 'Jump') return series(p, from, 0, -3);
    return series(p.name === 'Warm twin' ? places[0] : p, from, p.name === 'Steady' ? 0 : variable === 'temp_air' ? 0.5 : -0.5);
  };
  it('computes every trend, counts a shared cell once, and keeps failures as failures', async () => {
    const steps: number[] = [];
    const b = await runBatch(places, ['temp_air', 'precip'], 1981, { fetch, progress: async (d) => void steps.push(d) });
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(b.rows.map((r) => r.place.name)).toEqual([...places, ...places].map((p) => p.name));
    const [warm, twin, steady, broken, jump] = b.rows;
    expect(warm.trend!.perDecade).toBeCloseTo(0.5, 1);
    expect(twin.sameAs).toBe('Warm');
    expect(twin.trend).toEqual(warm.trend);
    expect(steady.trend!.pAdjusted).toBeGreaterThan(0.05);
    expect(broken).toMatchObject({ trend: null, values: [], problem: 'The source did not answer.' });
    expect(jump.jump).toBeGreaterThanOrEqual(2001);
    expect(jump.jump).toBeLessThanOrEqual(2004);
    expect(b.summaries.map((s) => [s.tested, s.rising])).toEqual([[3, 1], [3, 0]]);
    expect(b.summaries[1].falling).toBeGreaterThanOrEqual(1);
    for (const r of b.rows) if (r.trend) expect(r.trend.pAdjusted).toBeGreaterThanOrEqual(r.trend.p);

    const record = batchRecord(b, places);
    expect(record.table.rows).toHaveLength(10);
    for (const row of record.table.rows) expect(row).toHaveLength(record.table.columns.length);
    expect(record.warning).toContain('Broken, Air Temp: The source did not answer.');
    expect(record.findings.join(' ')).toContain('Warm twin (as Warm)');
    expect(record.bangla).toHaveLength(2);
    expect(yearlyTable(b).rows).toHaveLength(2 * 4 * 44);
  });
  it('uses only the chosen years, and says when they are too few', async () => {
    const b = await runBatch([places[0]], ['temp_air'], 2001, { fetch: async (p) => series(p, 1981, 0.5) });
    expect(b.rows[0].years[0]).toBe(2001);
    expect(b.summaries[0].together).toBeNull();
    const short = await runBatch([places[0]], ['temp_air'], 2018, { fetch: async (p) => series(p, 1981, 0.5) });
    expect(short.rows[0].problem).toBe('Only 7 complete years; at least 10 are needed.');
  });
  it('stops when cancelled', async () => {
    const stop = new AbortController();
    let calls = 0;
    const run = runBatch(Array.from({ length: 50 }, (_, i) => place(`P${i}`, i)), ['temp_air'], 1981, { signal: stop.signal, fetch: async (p, _, from) => { if (++calls === 6) stop.abort(); return series(p, from, 0); } });
    await expect(run).rejects.toThrow();
    expect(calls).toBeLessThan(12);
  });
  it('averages differences from normal over the years that all places have', () => {
    const m = meanOfPlaces([{ years: [2000, 2001, 2002, 2003], values: [1, 2, 3, 4] }, { years: [2001, 2002, 2003], values: [100, NaN, 104] }]);
    expect(m).toEqual({ years: [2001, 2002, 2003], values: [-1.5, NaN, 1.5] });
  });
  it('is found by a question', () => {
    expect(answer('What are the trends at many places?', []).topic?.kind).toBe('batch');
  });
});
