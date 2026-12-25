import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMlRequest, findCoordinates, MlSetup, predictionsCsv, runMl, usableColumns } from '../src/services/autoMl';
import { parseTable } from '../src/services/csvTable';
import { AutoMlRequest, AutoMlResponse, phase2Api } from '../src/services/phase2Api';

const setup = (s: Partial<MlSetup>): MlSetup => ({ target: 'y', features: [], task: 'auto', split: 'auto', group: '', pastSteps: 0, onlyPast: false, ...s });

describe('machine-learning request', () => {
  it('keeps text as written, gaps as null, and dates shared by several stations', () => {
    const table = parseTable('year,month,station,soil,temp,y\n2020,1,A,clay,1.5,3\n2020,1,B,,NA,\n2020,2,A,sand,2,5');
    expect(table.time).toBeNull(); // two rows share a date
    expect(table.rowDates).toEqual(['2020-01', '2020-01', '2020-02']);
    expect(usableColumns(table)).toEqual(['station', 'soil', 'temp', 'y']);
    const request = buildMlRequest(table, setup({ features: ['soil', 'temp', 'y'] }));
    expect(request.columns).toEqual({ soil: ['clay', null, 'sand'], temp: [1.5, null, 2], y: [3, null, 5] });
    expect(request.features).toEqual(['soil', 'temp']); // never the target itself
    expect(request.dates).toEqual(['2020-01', '2020-01', '2020-02']);
  });

  it('sends the group and coordinates without learning from the group', () => {
    const table = parseTable('Lat,Longitude,site,x,y\n1,2,A,1,1\n3,4,B,2,2');
    expect(findCoordinates(table)).toEqual({ latitude: 'Lat', longitude: 'Longitude' });
    const request = buildMlRequest(table, setup({ features: ['site', 'x'], split: 'group', group: 'site' }));
    expect(request.group).toBe('site');
    expect(request.features).toEqual(['x']);
    expect(Object.keys(request.columns)).toEqual(['Lat', 'Longitude', 'site', 'x', 'y']);
    expect(request.dates).toBeUndefined();
  });

  it('reads the bundled sample', () => {
    const table = parseTable(readFileSync('public/data/ml_sample_dhaka.csv', 'utf8'));
    expect(table.rowCount).toBe(372);
    expect(table.time?.step).toBe('month');
    expect(usableColumns(table)).toContain('rain_class');
  });
});

it('writes predictions as a safe CSV', () => {
  const result = {
    test_predictions: [{ row: 1, date: '2020-01', actual: '=cmd()', predicted: 'a,b', possible: ['a,b', 'c'], unfamiliar: true }],
    new_predictions: [{ row: 2, date: null, predicted: -1.5, low: -2, high: -1, unfamiliar: false }],
  } as unknown as AutoMlResponse;
  expect(predictionsCsv(result)).toBe('row,date,use,actual,predicted,range_low_90,range_high_90,possible_categories_90,unlike_training_data\n1,2020-01,test,\'=cmd(),"a,b",,,"a,b | c",yes\n2,,blank target,,-1.5,-2,-1,,no\n');
});

describe('running a model', () => {
  const context = (signal = new AbortController().signal) => ({ signal, progress: vi.fn(async () => {}) });
  const request = { target: 'y' } as AutoMlRequest;
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('asks directly for a small table and in the background for a large one, surviving one lost answer', async () => {
    vi.useFakeTimers();
    const direct = vi.spyOn(phase2Api, 'runAutoMl').mockResolvedValue({ target: 'direct' } as AutoMlResponse);
    vi.spyOn(phase2Api, 'startMlJob').mockResolvedValue('id');
    const poll = vi.spyOn(phase2Api, 'mlJob')
      .mockResolvedValueOnce({ state: 'running', progress: 0.4, message: 'Comparing models' })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ state: 'done', message: 'Done', result: { target: 'large' } as AutoMlResponse });
    expect((await runMl(request, 100, context())).target).toBe('direct');
    const c = context();
    const running = runMl(request, 50_000, c);
    await vi.advanceTimersByTimeAsync(7000);
    expect((await running).target).toBe('large');
    expect(c.progress).toHaveBeenCalledWith(0.4, 1, 'Comparing models...');
    expect(direct).toHaveBeenCalledTimes(1);
    expect(poll).toHaveBeenCalledTimes(3);
  });

  it('stops the job on the server when cancelled, and reports a failed one', async () => {
    vi.useFakeTimers();
    vi.spyOn(phase2Api, 'startMlJob').mockResolvedValue('id');
    const poll = vi.spyOn(phase2Api, 'mlJob').mockResolvedValue({ state: 'running', message: '' });
    const cancel = vi.spyOn(phase2Api, 'cancelMlJob').mockResolvedValue({ cancelled: true });
    const stop = new AbortController();
    const cancelled = expect(runMl(request, 50_000, context(stop.signal))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    stop.abort();
    await vi.advanceTimersByTimeAsync(2000);
    await cancelled;
    expect(cancel).toHaveBeenCalledWith('id');
    poll.mockResolvedValue({ state: 'failed', message: 'Too few rows' });
    const failed = expect(runMl(request, 50_000, context())).rejects.toThrow('Too few rows');
    await vi.advanceTimersByTimeAsync(2500);
    await failed;
  });
});
