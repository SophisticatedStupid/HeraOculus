import { afterEach, expect, it, vi } from 'vitest';
import '../src/services/connectors';
import { fetchPoint } from '../src/services/connectors/point';
import { gibsMonthlyConnector, withoutCutMonths } from '../src/services/connectors/gibsMonthlyConnector';
import { EARTH_VARIABLES } from '../src/services/nasaData';

afterEach(() => vi.unstubAllGlobals());

it('never shows values when no source answers', async () => {
  // The waits before each new attempt are skipped.
  const wait = setTimeout;
  vi.stubGlobal('setTimeout', (run: () => void) => wait(run, 0));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const { id } of EARTH_VARIABLES) {
    const result = await fetchPoint(40.7, -74, id);
    expect(result.points, id).toEqual([]);
    expect(result.provenance, id).not.toBe('synthetic_demo');
    expect(result.statusMessage.length, id).toBeGreaterThan(20);
  }
});

it('stops when the user cancels', async () => {
  const controller = new AbortController();
  controller.abort();
  vi.stubGlobal('fetch', vi.fn(async (_: string, init?: RequestInit) => { init?.signal?.throwIfAborted(); return new Response('{}'); }));
  await expect(fetchPoint(40.7, -74, 'temp_air', controller.signal)).rejects.toThrow();
});

it('leaves out a calendar month in all years once it was beyond the scale', () => {
  const months = [2001, 2002].flatMap((y) => ['01', '07'].map((m) => ({ date: `${y}-${m}`, value: 20 as number | null, ...(y === 2002 && m === '07' ? { value: null, beyond: 'above' as const } : {}) })));
  const r = withoutCutMonths(months);
  expect(r.removed).toEqual(['July']);
  expect(r.months.map((m) => m.value)).toEqual([20, null, 20, null]);
});

it('has a real source for sea temperature and soil moisture', () => {
  expect(gibsMonthlyConnector.supportedVariables).toEqual(['sst', 'soil_moist']);
});
