/**
 * Every finished analysis leaves one record here. The report, saved projects
 * and the question box read these records and nothing else, so they can only
 * repeat numbers that were really computed.
 */
export type Cell = string | number | null;

/** One trend that the exported notebook recomputes from the table. */
export interface TrendCheck {
  column: string;
  method: 'monthly' | 'yearly';
  perDecade: number;
  low: number;
  high: number;
  /** Before any correction for testing many things. */
  p: number;
}

export interface AnalysisRecord {
  /** Stable name of the kind of analysis, e.g. "drought". A new run of the same kind and place replaces the old one. */
  kind: string;
  title: string;
  place: string;
  /** A reason to distrust the whole result, shown before it. */
  warning?: string;
  /** Plain statements with their numbers and ranges. */
  findings: string[];
  /** The main findings in Bangla, written from the same numbers. */
  bangla?: string[];
  method: string;
  /** What the result cannot tell. */
  limits: string[];
  references: string[];
  table: { columns: string[]; rows: Cell[][] };
  checks?: TrendCheck[];
  source: string;
  dataVersion?: string;
  downloadedAt?: string;
}

export interface StoredRecord extends AnalysisRecord {
  id: string;
  computedAt: string;
  /** PNG data URLs of the charts. */
  figures: string[];
}

const MAX_RECORDS = 40;
let records: StoredRecord[] = [];
const listeners = new Set<() => void>();
const publish = (next: StoredRecord[]) => {
  records = next;
  listeners.forEach((l) => l());
};

export const getRecords = () => records;
export const subscribeRecords = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function storeRecord(record: AnalysisRecord, figures: string[] = []): string {
  const id = `${record.kind}|${record.place}|${record.title}`;
  const old = records.find((r) => r.id === id);
  const next: StoredRecord = { ...record, id, computedAt: new Date().toISOString(), figures: figures.length ? figures : old?.figures ?? [] };
  publish([...records.filter((r) => r.id !== id), next].slice(-MAX_RECORDS));
  return id;
}

export const removeRecord = (id: string) => publish(records.filter((r) => r.id !== id));
export const replaceRecords = (next: StoredRecord[]) => publish(next.slice(-MAX_RECORDS));

/** Text for one CSV cell; a leading = + - @ in text would run as a formula in a spreadsheet. */
export function csvCell(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = /^[=+\-@\t\r]/.test(value) && !/^[+-]?[\d.]/.test(value) ? `'${value}` : value;
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function recordCsv(r: AnalysisRecord): string {
  const { columns, rows } = r.table;
  const extra = ['Place', 'Data_Source', 'Data_Version', 'Downloaded_On'];
  const tail: Cell[] = [r.place, r.source, r.dataVersion ?? 'not stated by source', r.downloadedAt?.slice(0, 10) ?? ''];
  return `${[[...columns, ...extra], ...rows.map((row) => [...row, ...tail])].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}

export function saveFile(name: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fileName = (...parts: string[]) => ['HeraOculus', ...parts].join('_').replace(/[^\w.-]+/g, '_').slice(0, 120);
