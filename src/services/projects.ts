/** Projects saved in this browser (IndexedDB), and project files to pass on. */
import type { AnalysisRecord, Cell, StoredRecord, TrendCheck } from './results';
import { decodeView, encodeView, ViewState } from './viewLink';

export interface Project {
  id: string;
  name: string;
  note: string;
  savedAt: string;
  /** Link fragment of the place, variable and tool. */
  view: string;
  records: StoredRecord[];
}

const FORMAT = 'heraoculus-project';
const DB_NAME = 'heraoculus-projects';
const STORE = 'projects';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('This browser does not allow saving here (a private window?). Download the project as a file instead.'));
  });
}

async function use<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(new Error('The project could not be saved: the browser storage may be full. Download it as a file instead.'));
    });
  } finally {
    db.close();
  }
}

export const listProjects = async () => ((await use('readonly', (s) => s.getAll())) as Project[]).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
export const saveProject = (p: Project) => use('readwrite', (s) => s.put(p));
export const deleteProject = (id: string) => use('readwrite', (s) => s.delete(id));

export const newProject = (name: string, note: string, view: ViewState, records: StoredRecord[]): Project => ({
  id: crypto.randomUUID(), name, note, savedAt: new Date().toISOString(), view: encodeView(view), records,
});

export const projectFile = (p: Project) => JSON.stringify({ format: FORMAT, version: 1, ...p });

const isText = (v: unknown, max = 20_000): v is string => typeof v === 'string' && v.length <= max;
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => isText(x)).slice(0, 200) : []);
const isCell = (v: unknown): v is Cell => v === null || isText(v) || (typeof v === 'number' && Number.isFinite(v));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readChecks(v: unknown, columns: string[]): TrendCheck[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter(
    (c): c is TrendCheck =>
      isObject(c) && columns.includes(c.column as string) && (c.method === 'monthly' || c.method === 'yearly') && [c.perDecade, c.low, c.high, c.p].every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

function readRecord(v: unknown): StoredRecord | null {
  if (!isObject(v) || !isText(v.kind, 60) || !isText(v.title, 500) || !isText(v.place, 2000) || !isText(v.source) || !isText(v.method) || !isObject(v.table)) return null;
  const columns = texts(v.table.columns);
  const rows = Array.isArray(v.table.rows) ? v.table.rows.filter((r): r is Cell[] => Array.isArray(r) && r.length === columns.length && r.every(isCell)).slice(0, 100_000) : [];
  const optional = (x: unknown) => (isText(x) ? x : undefined);
  const record: AnalysisRecord = {
    kind: v.kind, title: v.title, place: v.place, source: v.source, method: v.method,
    warning: optional(v.warning), dataVersion: optional(v.dataVersion), downloadedAt: optional(v.downloadedAt),
    findings: texts(v.findings), bangla: Array.isArray(v.bangla) ? texts(v.bangla) : undefined, limits: texts(v.limits), references: texts(v.references),
    table: { columns, rows }, checks: readChecks(v.checks, columns),
  };
  return {
    ...record,
    id: `${record.kind}|${record.place}|${record.title}`,
    computedAt: isText(v.computedAt, 40) ? v.computedAt : new Date().toISOString(),
    figures: pictures(v.figures),
  };
}
/** Only PNG pictures are taken over, never links to other sites. */
const pictures = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length < 10_000_000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(x)).slice(0, 20) : []);

/** Reads a project file from anyone: only fields with the right shape are taken over. */
export function readProjectFile(text: string, modes: readonly string[], variables: readonly string[]): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This is not a project file: it is not valid JSON.');
  }
  if (!isObject(raw) || raw.format !== FORMAT || !Array.isArray(raw.records)) throw new Error('This is not a HeraOculus project file.');
  if (raw.version !== 1) throw new Error('This project file comes from a newer version of HeraOculus.');
  const records = raw.records.slice(0, 40).map(readRecord);
  if (records.some((r) => r === null)) throw new Error('This project file is damaged: at least one result is incomplete.');
  const view = isText(raw.view, 1000) ? decodeView(raw.view, modes, variables) : null;
  return {
    id: crypto.randomUUID(),
    name: isText(raw.name, 200) && raw.name.trim() ? raw.name : 'Imported project',
    note: isText(raw.note) ? raw.note : '',
    savedAt: isText(raw.savedAt, 40) && !Number.isNaN(Date.parse(raw.savedAt)) ? raw.savedAt : new Date().toISOString(),
    view: view ? encodeView(view) : '',
    records: records as StoredRecord[],
  };
}
