import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildMlRequest, findCoordinates, MlSetup, predictionsCsv, usableColumns } from '../src/services/autoMl';
import { parseTable } from '../src/services/csvTable';
import type { AutoMlResponse } from '../src/services/phase2Api';

const setup = (s: Partial<MlSetup>): MlSetup => ({ target: 'y', features: [], task: 'auto', split: 'auto', group: '', ...s });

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
    test_predictions: [{ row: 1, date: '2020-01', actual: '=cmd()', predicted: 'a,b' }],
    new_predictions: [{ row: 2, date: null, predicted: -1.5 }],
  } as unknown as AutoMlResponse;
  expect(predictionsCsv(result)).toBe('row,date,use,actual,predicted\n1,2020-01,test,\'=cmd(),"a,b"\n2,,blank target,,-1.5\n');
});
