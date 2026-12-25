/**
 * Downloads kept in the browser (IndexedDB), so opening the same place
 * again is instant and works offline. Every result carries the date the data
 * were really downloaded, also when they come from the saved copy.
 */

export interface Download<T = unknown> {
  data: T;
  /** ISO time at which the source answered. */
  downloadedAt: string;
  fromCache: boolean;
}

export interface DownloadOptions {
  timeoutMs?: number;
  /** Waits before each further attempt after a server error or a lost connection. */
  retryDelaysMs?: number[];
  signal?: AbortSignal;
  /** A saved copy older than this is downloaded again. */
  maxAgeDays?: number;
  /** Return an error message to refuse an answer; refused answers are never saved. */
  check?: (data: never) => string | null;
  /** Turns a text answer into the value to keep; without it the answer is read as JSON. */
  parse?: (text: string) => unknown;
}

const DB_NAME = 'heraoculus-downloads';
const STORE = 'json';
const DAY_MS = 86_400_000;
const KEEP_DAYS = 60;

interface Saved {
  url: string;
  data: unknown;
  downloadedAt: string;
}

let database: Promise<IDBDatabase | null> | null = null;

/** Null where IndexedDB is missing or blocked (tests, some private windows): downloads then simply are not saved. */
function openDatabase(): Promise<IDBDatabase | null> {
  database ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'url' });
      request.onsuccess = () => {
        resolve(request.result);
        void removeOlderThan(request.result, KEEP_DAYS);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}

function removeOlderThan(db: IDBDatabase, days: number): Promise<void> {
  return new Promise((resolve) => {
    const cursor = db.transaction(STORE, 'readwrite').objectStore(STORE).openCursor();
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return resolve();
      if (Date.now() - Date.parse((row.value as Saved).downloadedAt) > days * DAY_MS) row.delete();
      row.continue();
    };
    cursor.onerror = () => resolve();
  });
}

async function readSaved(url: string): Promise<Saved | null> {
  const db = await openDatabase();
  if (!db) return null;
  return new Promise((resolve) => {
    const request = db.transaction(STORE).objectStore(STORE).get(url);
    request.onsuccess = () => resolve((request.result as Saved) ?? null);
    request.onerror = () => resolve(null);
  });
}

async function save(row: Saved): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(STORE, 'readwrite');
    transaction.objectStore(STORE).put(row);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve(); // full disk: carry on without a saved copy
    transaction.onabort = () => resolve();
  });
}

/** Number of saved downloads and their approximate size. */
export async function savedDownloads(): Promise<{ count: number; megabytes: number }> {
  const db = await openDatabase();
  if (!db) return { count: 0, megabytes: 0 };
  const count = await new Promise<number>((resolve) => {
    const request = db.transaction(STORE).objectStore(STORE).count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(0);
  });
  const usage = (await navigator.storage?.estimate?.())?.usage ?? 0;
  return { count, megabytes: usage / 1e6 };
}

export async function clearDownloads(): Promise<void> {
  const db = await openDatabase();
  if (db) await removeOlderThan(db, -1);
}

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    }, { once: true });
  });
}

/** The same for a value put together from many small downloads; `key` names it. */
export async function savedOr<T>(key: string, maxAgeDays: number, load: () => Promise<T>): Promise<Download<T>> {
  const saved = await readSaved(key);
  if (saved && Date.now() - Date.parse(saved.downloadedAt) < maxAgeDays * DAY_MS) {
    return { data: saved.data as T, downloadedAt: saved.downloadedAt, fromCache: true };
  }
  const data = await load();
  const downloadedAt = new Date().toISOString();
  await save({ url: key, data, downloadedAt });
  return { data, downloadedAt, fromCache: false };
}

/** The saved copy when it is fresh enough, otherwise a new download. */
export async function downloadJson<T>(url: string, options: DownloadOptions = {}): Promise<Download<T>> {
  const { timeoutMs = 60_000, retryDelaysMs = [1500, 5000], signal, maxAgeDays = 7, check, parse } = options;
  const saved = await readSaved(url);
  if (saved && Date.now() - Date.parse(saved.downloadedAt) < maxAgeDays * DAY_MS) {
    return { data: saved.data as T, downloadedAt: saved.downloadedAt, fromCache: true };
  }
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    let retryable = true;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        retryable = response.status === 429 || response.status >= 500;
        throw new Error(`${new URL(url, 'http://localhost').hostname} returned status ${response.status}`);
      }
      const data = (parse ? parse(await response.text()) : await response.json()) as T;
      const problem = check?.(data as never);
      if (problem) throw new Error(problem);
      const downloadedAt = new Date().toISOString();
      await save({ url, data, downloadedAt });
      return { data, downloadedAt, fromCache: false };
    } catch (err) {
      signal?.throwIfAborted();
      if (!retryable || attempt >= retryDelaysMs.length) {
        throw isAbort(err) ? new Error(`No answer within ${Math.round(timeoutMs / 1000)} seconds`) : err;
      }
      await wait(retryDelaysMs[attempt], signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
}

/** "NASA POWER API v2.10.6 (MERRA2, POWER)": the version NASA POWER states in its answer. */
export function powerVersion(json: { header?: { api?: { version?: string }; sources?: string[] } }): string {
  const version = json.header?.api?.version;
  const sources = json.header?.sources?.join(', ');
  return `NASA POWER API ${version ?? '(version not stated)'}${sources ? ` (${sources})` : ''}`;
}
