/** Loads a bundled gzip file of numbers once; a failed download can be tried again. */
const loaded = new Map<string, Promise<ArrayBuffer>>();

export async function unpack(packed: ArrayBuffer): Promise<ArrayBuffer> {
  // Some servers unpack the file on the way.
  if (new Uint8Array(packed, 0, 2).join() !== '31,139') return packed;
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Unpacks zlib data, the format inside PNG pictures. */
export async function unpackZlib(parts: Uint8Array<ArrayBuffer>[]): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
}

/** `path` inside the data folder, `bytes` the size after unpacking. */
export function loadPacked(path: string, bytes: number): Promise<ArrayBuffer> {
  let pending = loaded.get(path);
  if (!pending) {
    pending = fetch(`${import.meta.env?.BASE_URL ?? '/'}data/${path}`).then(async (r) => {
      if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error('A data file of the app could not be loaded. Please try again.');
      const data = await unpack(await r.arrayBuffer());
      if (data.byteLength !== bytes) throw new Error('A data file of the app is damaged.');
      return data;
    });
    pending.catch(() => loaded.delete(path));
    loaded.set(path, pending);
  }
  return pending;
}
