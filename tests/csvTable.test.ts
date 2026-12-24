import { describe, expect, it } from 'vitest';
import { parseTable, senSlopeOf, toRegularSeries, toTrendInput } from '../src/services/csvTable';
import { computeCorrelation } from '../src/services/statistics/descriptive';

const column = (csv: string, name: string) => parseTable(csv).columns.find(c => c.name === name)!;

describe('missing values keep their row', () => {
  it('every column has one entry per row, NaN where a cell is empty', () => {
    const csv = 'x,y\n1,10\n,20\n3,NA\n4,-999\n5,50\n6,nan';
    expect(column(csv, 'x').values).toEqual([1, NaN, 3, 4, 5, 6]);
    expect(column(csv, 'y').values).toEqual([10, 20, NaN, NaN, 50, NaN]);
    expect(column(csv, 'y').missing).toBe(3);
  });

  it('a gap in one column does not misalign it with another', () => {
    const rows = Array.from({ length: 30 }, (_, i) => {
      const x = Math.sin(i * 1.7) * 10;
      return `${i === 4 || i === 11 ? '' : x},${2 * x + 1}`;
    });
    const { columns } = parseTable(['x,y', ...rows].join('\n'));
    const r = computeCorrelation(columns[0].values, columns[1].values);
    expect(r.n).toBe(28);
    expect(r.pearsonR).toBeCloseTo(1, 12);
  });
});

describe('cell parsing', () => {
  it('does not read text that merely starts with a number', () => {
    expect(column('when,v\n2001-05-03,1\n2001-06-03,2', 'when').type).toBe('categorical');
    expect(column('a,v\n12abc,1\n13,2', 'a').type).toBe('categorical');
  });

  it('handles quoted separators, a byte-order mark and decimal commas', () => {
    const quoted = parseTable('\uFEFFname,v\n"Smith, A",1.5\n"B ""x""",2');
    expect(quoted.columns.map(c => c.name)).toEqual(['name', 'v']);
    expect(quoted.columns[1].values).toEqual([1.5, 2]);
    expect(column('a;b\n1,5;2\n2,25;3', 'a').values).toEqual([1.5, 2.25]);
  });

  it('rejects a table without numbers', () => {
    expect(() => parseTable('a,b\nx,y')).toThrow(/No numeric columns/);
  });
});

describe('time axis', () => {
  it('reads year and month columns, and puts absent months on the grid', () => {
    const { time, columns } = parseTable('year,month,v\n2001,3,3\n2001,1,1\n2003,1,9');
    expect(time?.step).toBe('month');
    const s = toRegularSeries(time!, columns[2].values);
    expect(s.values).toHaveLength(25);
    expect(s.labels[0]).toBe('2001-01');
    expect(s.labels[24]).toBe('2003-01');
    expect(s.values.filter(v => isFinite(v))).toEqual([1, 3, 9]);
  });

  it('recognises annual and daily data', () => {
    expect(parseTable('year,v\n2001,1\n2002,2').time?.step).toBe('year');
    expect(parseTable('date,v\n2001-01-31,1\n2001-02-01,2\n2001-02-02,2').time?.step).toBe('day');
    expect(parseTable('date,v\n2001-07-01,1\n2002-07-01,2').time?.step).toBe('year');
  });

  it('explains why there is no time axis instead of inventing one', () => {
    const none = parseTable('a,b\n1,2\n3,4');
    expect(none.time).toBeNull();
    expect(none.timeNote).toMatch(/No date column/);
    expect(parseTable('date,v\n01/02/2003,1\n02/02/2003,2').timeNote).toMatch(/Data row 1 has no readable date/);
    expect(parseTable('date,v\n2001-02-30,1\n2001-03-01,2').time).toBeNull();
    expect(parseTable('year,month,v\n2001,1,1\n2001,1,2').timeNote).toMatch(/same date/);
  });

  it('gives the slope per year even when years are missing from the file', () => {
    // 0.1 per year, only every fifth year present, with a seasonal cycle
    const rows: string[] = [];
    for (let y = 1990; y <= 2020; y += 5) {
      for (let m = 1; m <= 12; m++) rows.push(`${y},${m},${0.1 * (y - 1990) + 5 * Math.sin((m * Math.PI) / 6)}`);
    }
    const { time, columns } = parseTable(['year,month,v', ...rows].join('\n'));
    const input = toTrendInput(time, columns[2].values, 99);
    expect(input.seasonLength).toBe(12);
    expect(input.slopeUnit).toBe('per year');
    // Within one calendar year the deseasonalised series is flat, so the
    // median pairwise slope sits just below the true rate.
    expect(senSlopeOf(input)).toBeCloseTo(0.1, 2);
    expect(input.notes.join(' ')).toMatch(/left as gaps/);
  });

  it('without dates, slopes are labelled per row', () => {
    const input = toTrendInput(null, [1, 2, 3, 4], 1);
    expect(input.slopeUnit).toBe('per row');
    expect(senSlopeOf(input)).toBe(1);
  });
});
