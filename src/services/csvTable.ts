/**
 * Delimited-text parsing for the Statistical Lab.
 *
 * Every column keeps one entry per data row. A missing cell is NaN, never
 * skipped: skipping it would shift the rest of the column up a row and pair
 * each value with the wrong date and the wrong neighbours.
 */
import { deseasonalize, senSlopeExact } from './statistics/timeseries';

export interface DataColumn {
  name: string;
  /** One value per row; NaN where the cell is missing or not a number. */
  values: number[];
  type: 'numeric' | 'categorical';
  missing: number;
  /** Cells as written, for columns that contain text; null where missing. */
  text?: (string | null)[];
}

export interface TimeAxis {
  /** Finest spacing at which no two rows coincide. */
  step: 'year' | 'month' | 'day';
  /** ISO label per row: YYYY, YYYY-MM or YYYY-MM-DD. */
  labels: string[];
  year: number[];
  /** 1-12 */
  month: number[];
  /** 1-31 */
  day: number[];
}

export interface ParsedTable {
  columns: DataColumn[];
  rowCount: number;
  time: TimeAxis | null;
  /** How time was read, or why it could not be. */
  timeNote: string;
  /** One ISO date per row, even when several rows share a date; null if dates cannot be read. */
  rowDates: string[] | null;
  /** Columns the dates were read from. */
  dateColumns: string[];
}

const MISSING = new Set(['', 'na', 'n/a', 'nan', 'null', 'none', '-', '-999', '-999.0', '-9999', '-9999.0']);
const isMissing = (cell: string) => MISSING.has(cell.toLowerCase());

/** Split one line, honouring double quotes ("" is an escaped quote). */
export function splitLine(line: string, separator: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === separator && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** The whole cell must be a number; parseFloat would read "2001-05" as 2001. */
function parseNumber(cell: string, decimalComma: boolean): number {
  return Number(decimalComma && /^[-+]?\d*,\d+$/.test(cell) ? cell.replace(',', '.') : cell);
}

const pad = (v: number) => String(v).padStart(2, '0');

interface DetectedTime {
  time: TimeAxis | null;
  note: string;
  rowDates: string[] | null;
  dateColumns: string[];
}

function detectTime(headers: string[], rows: string[][]): DetectedTime {
  const find = (pattern: RegExp) => headers.findIndex(h => pattern.test(h.trim()));
  const yearCol = find(/^(year|yr|yyyy)$/i);
  const monthCol = find(/^(month|mon|mo|mm)$/i);
  const dayCol = find(/^(day|dd)$/i);
  const iso = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:[T ].*)?$/;
  const dateCol = find(/^(date|time|datetime|timestamp|period)$/i);

  let read: (row: string[]) => [number, number | null, number | null] | null;
  let dateColumns: string[];
  if (yearCol >= 0) {
    const integer = (cell: string | undefined) => (cell !== undefined && /^\d+$/.test(cell) ? Number(cell) : null);
    read = row => {
      const y = integer(row[yearCol]);
      const m = monthCol >= 0 ? integer(row[monthCol]) : null;
      const d = monthCol >= 0 && dayCol >= 0 ? integer(row[dayCol]) : null;
      if (y === null || (monthCol >= 0 && m === null)) return null;
      return [y, m, d];
    };
    dateColumns = [yearCol, monthCol, monthCol >= 0 ? dayCol : -1].filter(c => c >= 0).map(c => headers[c]);
  } else if (dateCol >= 0) {
    read = row => {
      const match = iso.exec(row[dateCol] ?? '');
      return match ? [Number(match[1]), match[2] ? Number(match[2]) : null, match[3] ? Number(match[3]) : null] : null;
    };
    dateColumns = [headers[dateCol]];
  } else {
    return { time: null, note: 'No date column found. Add "year" and "month" columns, or a "date" column written YYYY-MM or YYYY-MM-DD.', rowDates: null, dateColumns: [] };
  }
  const source = dateColumns.join(' + ');

  const year: number[] = [];
  const month: number[] = [];
  const day: number[] = [];
  let hasMonth = true;
  let hasDay = true;
  for (let i = 0; i < rows.length; i++) {
    const parts = read(rows[i]);
    const [y, m, d] = parts ?? [NaN, null, null];
    const monthOk = m === null || (m >= 1 && m <= 12);
    const dayOk = d === null || (monthOk && d >= 1 && d <= new Date(Date.UTC(y, m ?? 1, 0)).getUTCDate());
    if (!parts || y < 1000 || !monthOk || !dayOk) {
      return { time: null, note: `Data row ${i + 1} has no readable date in "${source}". Dates must be written YYYY-MM or YYYY-MM-DD.`, rowDates: null, dateColumns };
    }
    year.push(y);
    month.push(m ?? 1);
    day.push(d ?? 1);
    hasMonth &&= m !== null;
    hasDay &&= d !== null;
  }

  const labels = {
    year: year.map(y => String(y)),
    month: year.map((y, i) => `${y}-${pad(month[i])}`),
    day: year.map((y, i) => `${y}-${pad(month[i])}-${pad(day[i])}`),
  };
  const rowDates = labels[hasDay ? 'day' : hasMonth ? 'month' : 'year'];
  const unique = (l: string[]) => new Set(l).size === l.length;
  const oneMonthPerYear = !hasMonth || new Set(month).size === 1;
  const step =
    oneMonthPerYear && unique(labels.year) ? 'year'
    : hasMonth && unique(labels.month) ? 'month'
    : hasDay && unique(labels.day) ? 'day'
    : null;
  if (!step) {
    return { time: null, note: `Several rows share the same date in "${source}". Time-based results need one row per date.`, rowDates, dateColumns };
  }
  const name = { year: 'annual', month: 'monthly', day: 'daily' }[step];
  return { time: { step, labels: labels[step], year, month, day }, note: `Read as ${name} data from "${source}".`, rowDates, dateColumns };
}

export function parseTable(text: string): ParsedTable {
  const lines = text
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .filter(l => l.trim().length > 0 && !l.trim().startsWith('#'));
  if (lines.length < 2) throw new Error('CSV must contain a header row and at least 1 data row.');

  const separator = lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const headers = splitLine(lines[0], separator);
  const rows = lines.slice(1).map(l => splitLine(l, separator));

  const columns: DataColumn[] = headers.map((name, j) => {
    let missing = 0;
    let text = false;
    const values = rows.map(row => {
      const cell = row[j] ?? '';
      if (isMissing(cell)) {
        missing++;
        return NaN;
      }
      const value = parseNumber(cell, separator === ';');
      if (!Number.isFinite(value)) {
        text = true;
        return NaN;
      }
      return value;
    });
    if (!text) return { name, values, missing, type: 'numeric' };
    return { name, values, missing, type: 'categorical', text: rows.map(row => (isMissing(row[j] ?? '') ? null : row[j])) };
  });
  if (!columns.some(c => c.type === 'numeric' && c.missing < rows.length)) {
    throw new Error('No numeric columns found in dataset.');
  }
  const { time, note, rowDates, dateColumns } = detectTime(headers, rows);
  return { columns, rowCount: rows.length, time, timeNote: note, rowDates, dateColumns };
}

export interface RegularSeries {
  /** Values in time order; for monthly and annual data absent dates are NaN. */
  values: number[];
  labels: string[];
  /** Position of each value in years. */
  years: number[];
}

/** Put a column in time order, with a slot for every absent month or year. */
export function toRegularSeries(time: TimeAxis, values: number[]): RegularSeries {
  if (time.step === 'day') {
    const order = time.labels.map((_, i) => i).sort((a, b) => (time.labels[a] < time.labels[b] ? -1 : 1));
    return {
      values: order.map(i => values[i]),
      labels: order.map(i => time.labels[i]),
      years: order.map(i => {
        const start = Date.UTC(time.year[i], 0, 1);
        const length = Date.UTC(time.year[i] + 1, 0, 1) - start;
        return time.year[i] + (Date.UTC(time.year[i], time.month[i] - 1, time.day[i]) - start) / length;
      }),
    };
  }
  const perYear = time.step === 'month' ? 12 : 1;
  const slot = (i: number) => (perYear === 12 ? time.year[i] * 12 + time.month[i] - 1 : time.year[i]);
  let first = Infinity;
  let last = -Infinity;
  for (let i = 0; i < values.length; i++) {
    first = Math.min(first, slot(i));
    last = Math.max(last, slot(i));
  }
  first = Math.floor(first / perYear) * perYear; // January, so index % 12 is the calendar month
  const grid = new Array<number>(last - first + 1).fill(NaN);
  values.forEach((v, i) => { grid[slot(i) - first] = v; });
  return {
    values: grid,
    labels: grid.map((_, k) => {
      const s = first + k;
      return perYear === 12 ? `${Math.floor(s / 12)}-${pad((s % 12) + 1)}` : String(s);
    }),
    years: grid.map((_, k) => (first + k) / perYear),
  };
}

/** Average daily values into calendar months. */
function monthlyMeans(time: TimeAxis, values: number[]): { time: TimeAxis; values: number[] } {
  const groups = new Map<number, number[]>();
  values.forEach((v, i) => {
    const key = time.year[i] * 12 + time.month[i] - 1;
    if (!groups.has(key)) groups.set(key, []);
    if (Number.isFinite(v)) groups.get(key)!.push(v);
  });
  const keys = [...groups.keys()].sort((a, b) => a - b);
  const year = keys.map(k => Math.floor(k / 12));
  const month = keys.map(k => (k % 12) + 1);
  return {
    time: { step: 'month', year, month, day: keys.map(() => 1), labels: keys.map((_, i) => `${year[i]}-${pad(month[i])}`) },
    values: keys.map(k => {
      const g = groups.get(k)!;
      return g.length > 0 ? g.reduce((s, v) => s + v, 0) / g.length : NaN;
    }),
  };
}

export interface TrendInput extends RegularSeries {
  seasonLength: number;
  /** Grid steps per slope unit: 12 for monthly data, 1 otherwise. */
  stepsPerUnit: number;
  slopeUnit: 'per year' | 'per row';
  notes: string[];
}

/**
 * Series, season length and slope unit for a trend test. With dates, these come
 * from the data; without, rows are assumed evenly spaced and `seasonLength` is
 * the user's.
 */
export function toTrendInput(time: TimeAxis | null, values: number[], seasonLength: number): TrendInput {
  if (!time) {
    return {
      values,
      labels: values.map((_, i) => `row ${i + 1}`),
      years: values.map((_, i) => i),
      seasonLength,
      stepsPerUnit: 1,
      slopeUnit: 'per row',
      notes: ['No dates were found, so rows are treated as evenly spaced and in time order.'],
    };
  }
  const notes: string[] = [];
  let axis = time;
  let data = values;
  if (time.step === 'day') {
    ({ time: axis, values: data } = monthlyMeans(time, values));
    notes.push('Daily values were averaged into calendar months before testing.');
  }
  const series = toRegularSeries(axis, data);
  const absent = series.values.filter(v => !Number.isFinite(v)).length;
  if (absent > 0) notes.push(`${absent} of ${series.values.length} ${axis.step}s have no value; they are left as gaps.`);
  const perYear = axis.step === 'month' ? 12 : 1;
  return { ...series, seasonLength: perYear, stepsPerUnit: perYear, slopeUnit: 'per year', notes };
}

/** Sen slope of the deseasonalized series, in the unit of `input.slopeUnit`. */
export function senSlopeOf(input: TrendInput): number {
  return senSlopeExact(deseasonalize(input.values, input.seasonLength), input.years);
}
