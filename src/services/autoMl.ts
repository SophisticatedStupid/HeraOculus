/** Turns a parsed table into a machine-learning request, and its result into a CSV. */
import type { ParsedTable } from './csvTable';
import type { AutoMlRequest, AutoMlResponse } from './phase2Api';

export const MAX_ML_ROWS = 10_000;
export const MAX_ML_COLUMNS = 60;

export interface MlSetup {
  target: string;
  features: string[];
  task: AutoMlRequest['task'];
  split: AutoMlRequest['split'];
  group: string;
}

export function findCoordinates(table: ParsedTable): { latitude?: string; longitude?: string } {
  const find = (pattern: RegExp) => table.columns.find((c) => c.type === 'numeric' && pattern.test(c.name.trim()))?.name;
  const latitude = find(/^lat(itude)?$/i);
  const longitude = find(/^(lon|lng|long|longitude)$/i);
  return latitude && longitude ? { latitude, longitude } : {};
}

/** Every column that can be used, except the ones the dates come from: time of year is added from those. */
export function usableColumns(table: ParsedTable): string[] {
  return table.columns.filter((c) => !table.dateColumns.includes(c.name) && c.missing < table.rowCount).map((c) => c.name);
}

export function buildMlRequest(table: ParsedTable, setup: MlSetup): AutoMlRequest {
  const { latitude, longitude } = findCoordinates(table);
  const group = setup.split === 'group' && setup.group ? setup.group : undefined;
  const features = setup.features.filter((f) => f !== setup.target && f !== group);
  const needed = new Set([setup.target, ...features, ...[latitude, longitude, group].filter((n): n is string => !!n)]);
  return {
    columns: Object.fromEntries(
      table.columns
        .filter((c) => needed.has(c.name))
        .map((c) => [c.name, c.text ?? c.values.map((v) => (Number.isFinite(v) ? v : null))])
    ),
    target: setup.target,
    features,
    dates: table.rowDates ?? undefined,
    latitude,
    longitude,
    group,
    task: setup.task,
    split: setup.split,
  };
}

/** Text that a spreadsheet would run as a formula is quoted as plain text. */
function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function predictionsCsv(result: AutoMlResponse): string {
  const rows: (string | number | null | undefined)[][] = [
    ['row', 'date', 'use', 'actual', 'predicted'],
    ...result.test_predictions.map((p) => [p.row, p.date, 'test', p.actual, p.predicted]),
    ...result.new_predictions.map((p) => [p.row, p.date, 'blank target', null, p.predicted]),
  ];
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
