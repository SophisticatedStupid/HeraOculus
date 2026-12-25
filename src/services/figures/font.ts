/** Reads what a figure needs from a TrueType font: the glyph of a letter, its width, and the file to embed. */
export interface Font {
  bytes: Uint8Array;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  box: number[];
  /** Glyph number of a character; 0 when the font does not have it. */
  glyph: (character: string) => number;
  /** Width in units of the font. */
  advance: (glyph: number) => number;
}
export interface Fonts { regular: Font; bold: Font }

export function readFont(bytes: Uint8Array): Font {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, number>();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + 16 * i;
    tables.set(String.fromCharCode(...bytes.subarray(at, at + 4)), view.getUint32(at + 8));
  }
  const table = (name: string) => {
    const at = tables.get(name);
    if (at === undefined) throw new Error('The font of the figures is damaged.');
    return at;
  };
  const [head, hhea, hmtx, cmap] = ['head', 'hhea', 'hmtx', 'cmap'].map(table);
  const glyphs = new Map<number, number>();
  for (let i = 0; i < view.getUint16(cmap + 2); i++) {
    const at = cmap + view.getUint32(cmap + 8 + 8 * i);
    if (view.getUint16(at) !== 4) continue;
    const twice = view.getUint16(at + 6);
    for (let s = 0; s < twice; s += 2) {
      const end = view.getUint16(at + 14 + s);
      const start = view.getUint16(at + 16 + twice + s);
      const delta = view.getUint16(at + 16 + 2 * twice + s);
      const rangeAt = at + 16 + 3 * twice + s;
      const range = view.getUint16(rangeAt);
      for (let c = start; c <= end && c < 0xffff; c++) {
        const raw = range === 0 ? c : view.getUint16(rangeAt + range + 2 * (c - start));
        if (raw !== 0) glyphs.set(c, (raw + delta) & 0xffff);
      }
    }
  }
  const metrics = view.getUint16(hhea + 34);
  return {
    bytes,
    unitsPerEm: view.getUint16(head + 18),
    ascent: view.getInt16(hhea + 4),
    descent: view.getInt16(hhea + 6),
    box: [36, 38, 40, 42].map((o) => view.getInt16(head + o)),
    glyph: (character) => glyphs.get(character.codePointAt(0)!) ?? 0,
    advance: (glyph) => view.getUint16(hmtx + 4 * Math.min(glyph, metrics - 1)),
  };
}

export function textWidth(font: Font, text: string, size: number): number {
  let sum = 0;
  for (const c of text) sum += font.advance(font.glyph(c));
  return (sum / font.unitsPerEm) * size;
}

let loading: Promise<Fonts> | null = null;
/** Arimo, which has the letter widths of Arial and Helvetica. */
export function loadFonts(): Promise<Fonts> {
  const load = async (name: string) => {
    const r = await fetch(`${import.meta.env?.BASE_URL ?? '/'}fonts/arimo-${name}.ttf`);
    if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw new Error('The font of the figures could not be loaded. Please try again.');
    return readFont(new Uint8Array(await r.arrayBuffer()));
  };
  loading ??= Promise.all([load('regular'), load('bold')]).then(([regular, bold]) => ({ regular, bold }));
  loading.catch(() => { loading = null; });
  return loading;
}
