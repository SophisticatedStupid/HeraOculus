/** A finished drawing in points (1/72 inch), y downwards, and its SVG, PDF and PNG files. */
import type { Font, Fonts } from './font';

export interface Look { fill?: string; stroke?: string; width?: number; dash?: number[] }
export type Mark =
  | ({ kind: 'path'; points: [number, number][]; closed?: boolean } & Look)
  | ({ kind: 'circle'; x: number; y: number; r: number } & Look)
  | { kind: 'text'; x: number; y: number; text: string; size: number; anchor?: 'start' | 'middle' | 'end'; bold?: boolean; upwards?: boolean; color?: string };
export interface Scene { width: number; height: number; marks: Mark[]; title: string }

export const POINTS_PER_MM = 72 / 25.4;
const INK = '#1a1a1a';
const num = (v: number) => String(+v.toFixed(2));
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const base64 = (bytes: Uint8Array) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};

export function toSvg(scene: Scene, fonts: Fonts): string {
  const look = (m: Look) => `fill="${m.fill ?? 'none'}"${m.stroke ? ` stroke="${m.stroke}" stroke-width="${num(m.width ?? 0.75)}" stroke-linejoin="round"${m.dash ? ` stroke-dasharray="${m.dash.join(' ')}"` : ''}` : ''}`;
  const body = scene.marks.map((m) => {
    if (m.kind === 'path') return `<path d="M${m.points.map(([x, y]) => `${num(x)} ${num(y)}`).join('L')}${m.closed ? 'Z' : ''}" ${look(m)}/>`;
    if (m.kind === 'circle') return `<circle cx="${num(m.x)}" cy="${num(m.y)}" r="${num(m.r)}" ${look(m)}/>`;
    const place = m.upwards ? `transform="translate(${num(m.x)} ${num(m.y)}) rotate(-90)"` : `x="${num(m.x)}" y="${num(m.y)}"`;
    return `<text ${place} font-size="${num(m.size)}" fill="${m.color ?? INK}"${m.anchor && m.anchor !== 'start' ? ` text-anchor="${m.anchor}"` : ''}${m.bold ? ' font-weight="700"' : ''}>${escape(m.text)}</text>`;
  });
  const face = (font: Font, weight: number) => `@font-face{font-family:Arimo;font-weight:${weight};src:url(data:font/ttf;base64,${base64(font.bytes)})}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(scene.width / POINTS_PER_MM)}mm" height="${num(scene.height / POINTS_PER_MM)}mm" viewBox="0 0 ${num(scene.width)} ${num(scene.height)}" font-family="Arimo, Arial, Helvetica, sans-serif">
<title>${escape(scene.title)}</title><style>${face(fonts.regular, 400)}${face(fonts.bold, 700)}</style>
<rect width="100%" height="100%" fill="#ffffff"/>
${body.join('\n')}
</svg>
`;
}

const hex4 = (v: number) => v.toString(16).padStart(4, '0');

/** Vector PDF with both fonts embedded and text that can be selected. */
export function toPdf(scene: Scene, fonts: Fonts): Uint8Array {
  const used = { regular: new Map<number, string>(), bold: new Map<number, string>() };
  const rgb = (hex: string) => [1, 3, 5].map((i) => num(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
  const up = (y: number) => num(scene.height - y);
  const paint = (m: Look, path: string) =>
    `${m.fill ? `${rgb(m.fill)} rg ` : ''}${m.stroke ? `${rgb(m.stroke)} RG ${num(m.width ?? 0.75)} w [${(m.dash ?? []).join(' ')}] 0 d ` : ''}${path} ${m.fill && m.stroke ? 'B' : m.fill ? 'f' : 'S'}`;
  const content = scene.marks.map((m) => {
    if (m.kind === 'path') return paint(m, `${m.points.map(([x, y], i) => `${num(x)} ${up(y)} ${i ? 'l' : 'm'}`).join(' ')}${m.closed ? ' h' : ''}`);
    if (m.kind === 'circle') {
      const k = m.r * 0.5523;
      const at = (dx: number, dy: number) => `${num(m.x + dx)} ${up(m.y + dy)}`;
      return paint(m, `${at(m.r, 0)} m ${at(m.r, k)} ${at(k, m.r)} ${at(0, m.r)} c ${at(-k, m.r)} ${at(-m.r, k)} ${at(-m.r, 0)} c ${at(-m.r, -k)} ${at(-k, -m.r)} ${at(0, -m.r)} c ${at(k, -m.r)} ${at(m.r, -k)} ${at(m.r, 0)} c h`);
    }
    const weight = m.bold ? 'bold' : 'regular';
    const font = fonts[weight];
    let width = 0;
    let glyphs = '';
    for (const c of m.text) {
      const glyph = font.glyph(c);
      used[weight].set(glyph, c);
      width += font.advance(glyph);
      glyphs += hex4(glyph);
    }
    const shift = ((m.anchor === 'middle' ? 0.5 : m.anchor === 'end' ? 1 : 0) * width * m.size) / font.unitsPerEm;
    const matrix = m.upwards ? `0 1 -1 0 ${num(m.x)} ${num(scene.height - m.y - shift)}` : `1 0 0 1 ${num(m.x - shift)} ${up(m.y)}`;
    return `BT ${rgb(m.color ?? INK)} rg /${weight} ${num(m.size)} Tf ${matrix} Tm <${glyphs}> Tj ET`;
  });

  const encode = (text: string) => new TextEncoder().encode(text);
  const objects: Uint8Array[][] = [];
  const add = (...parts: (string | Uint8Array)[]) => objects.push(parts.map((p) => (typeof p === 'string' ? encode(p) : p)));
  const stream = (data: Uint8Array, extra = '') => add(`<< /Length ${data.length}${extra} >>\nstream\n`, data, '\nendstream');
  const utf16 = (text: string) => [...Array(text.length).keys()].map((i) => hex4(text.charCodeAt(i))).join('');

  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(scene.width)} ${num(scene.height)}] /Contents 4 0 R /Resources << /Font << /regular 6 0 R /bold 11 0 R >> >> >>`);
  stream(encode(`1 j\n${content.join('\n')}`));
  add(`<< /Title <feff${utf16(scene.title)}> /Creator (HeraOculus) >>`);
  for (const weight of ['regular', 'bold'] as const) {
    const font = fonts[weight];
    const first = objects.length + 1;
    const name = weight === 'bold' ? 'Arimo-Bold' : 'Arimo-Regular';
    const scale = (v: number) => Math.round((v * 1000) / font.unitsPerEm);
    const glyphs = [...used[weight].keys()].sort((a, b) => a - b);
    add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${first + 1} 0 R] /ToUnicode ${first + 4} 0 R >>`);
    add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${first + 2} 0 R /CIDToGIDMap /Identity /W [${glyphs.map((g) => `${g} [${scale(font.advance(g))}]`).join(' ')}] >>`);
    add(`<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${font.box.map(scale).join(' ')}] /ItalicAngle 0 /Ascent ${scale(font.ascent)} /Descent ${scale(font.descent)} /CapHeight 716 /StemV ${weight === 'bold' ? 140 : 80} /FontFile2 ${first + 3} 0 R >>`);
    stream(font.bytes, ` /Length1 ${font.bytes.length}`);
    const lines = glyphs.map((g) => `<${hex4(g)}> <${utf16(used[weight].get(g)!)}>`);
    const blocks = Array.from({ length: Math.ceil(lines.length / 100) }, (_, i) => lines.slice(i * 100, i * 100 + 100));
    stream(encode(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <0000> <ffff> endcodespacerange
${blocks.map((b) => `${b.length} beginbfchar\n${b.join('\n')}\nendbfchar`).join('\n')}
endcmap CMapName currentdict /CMap defineresource pop end end`));
  }

  const parts: Uint8Array[] = [encode('%PDF-1.7\n%âãÏÓ\n')];
  let size = parts[0].length;
  const starts = objects.map((object, i) => {
    const start = size;
    for (const p of [encode(`${i + 1} 0 obj\n`), ...object, encode('\nendobj\n')]) {
      parts.push(p);
      size += p.length;
    }
    return start;
  });
  parts.push(encode(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((s) => `${String(s).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
};

/** Writes the resolution into a PNG file, so that word processors and journals read its true size. */
export function withResolution(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // pHYs
  view.setUint32(8, Math.round(dpi / 0.0254));
  view.setUint32(12, Math.round(dpi / 0.0254));
  chunk[16] = 1; // per metre
  view.setUint32(17, crc(chunk.subarray(4, 17)));
  const afterHeader = 33;
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, afterHeader));
  out.set(chunk, afterHeader);
  out.set(png.subarray(afterHeader), afterHeader + chunk.length);
  return out;
}

export const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export async function toPng(scene: Scene, fonts: Fonts, dpi: number): Promise<Uint8Array<ArrayBuffer>> {
  const image = new Image();
  image.src = svgUrl(toSvg(scene, fonts));
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((scene.width / 72) * dpi);
  canvas.height = Math.round((scene.height / 72) * dpi);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('This browser could not make a picture of that size. Choose 300 dpi, or PDF.');
  return withResolution(new Uint8Array(await blob.arrayBuffer()), dpi);
}
