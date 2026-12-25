/** Draws named circles with arrows between them. The same marks go to the screen and to saved figures. */
import type { Mark } from './scene';

export interface NetworkLink {
  from: number;
  to: number;
  /** -1 to 1: the sign gives the colour and the size gives the width. */
  strength: number;
  low: number;
  high: number;
  /** Short text on the arrow, such as the lag. */
  label: string;
  /** Drawn as a straight line, between the bent arrows of the two directions. */
  straight?: boolean;
  arrow: boolean;
}
export interface Network { nodes: string[]; links: NetworkLink[]; note: string }
export interface NetworkColors { ink: string; quiet: string; paper: string; positive: string; negative: string }
interface Frame { left: number; top: number; width: number; height: number }

export function networkMarks({ nodes, links, note }: Network, frame: Frame, size: number, measure: (text: string, size: number) => number, colors: NetworkColors): Mark[] {
  const under: Mark[] = [];
  const over: Mark[] = [];
  const small = Math.max(5, size - 1);
  const r = size * 0.9;
  const lines = nodes.map((name) => twoLines(name));
  const widest = Math.max(...lines.flat().map((l) => measure(l, size)));
  const [cx, cy] = [frame.left + frame.width / 2, frame.top + (frame.height - size * 3.2) / 2];
  const radius = [Math.max(size * 3, frame.width / 2 - widest - r * 1.8), Math.max(size * 3, frame.height / 2 - size * 4.6)];
  const place = nodes.map((_, i) => {
    const angle = (2 * Math.PI * i) / nodes.length - Math.PI / 2;
    return { x: cx + radius[0] * Math.cos(angle), y: cy + radius[1] * Math.sin(angle), side: Math.cos(angle), up: Math.sin(angle) };
  });
  for (const link of [...links].sort((a, b) => Math.abs(a.strength) - Math.abs(b.strength))) {
    const [a, b] = [place[link.from], place[link.to]];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    // Every other arrow bends to its left, so the links of a pair never cover each other.
    const bend = link.straight ? 0 : length * 0.26;
    const middle = [(a.x + b.x) / 2 + uy * bend, (a.y + b.y) / 2 - ux * bend];
    const at = (t: number): [number, number] => [
      (1 - t) ** 2 * a.x + 2 * t * (1 - t) * middle[0] + t * t * b.x,
      (1 - t) ** 2 * a.y + 2 * t * (1 - t) * middle[1] + t * t * b.y,
    ];
    const width = 0.8 + 5 * Math.min(0.8, Math.abs(link.strength)) * (size / 8);
    const color = link.strength > 0 ? colors.positive : colors.negative;
    const head = size * 0.55 + width;
    const clear = (r + 2) / length;
    const stop = 1 - clear - (link.arrow ? head / length : 0);
    const points = Array.from({ length: 25 }, (_, i) => at(clear + ((stop - clear) * i) / 24));
    under.push({ kind: 'path', points, stroke: color, width });
    if (link.arrow) {
      const [end, tip] = [points[24], at(1 - clear)];
      const d = Math.hypot(tip[0] - end[0], tip[1] - end[1]) || 1;
      const [nx, ny] = [-(tip[1] - end[1]) / d, (tip[0] - end[0]) / d];
      const half = head * 0.55;
      under.push({ kind: 'path', points: [tip, [end[0] + nx * half, end[1] + ny * half], [end[0] - nx * half, end[1] - ny * half]], closed: true, fill: color });
    }
    // Off the middle, where many arrows cross.
    const [tx, ty] = at(0.36);
    const half = measure(link.label, small) / 2 + 2;
    over.push({ kind: 'path', points: [[tx - half, ty - small * 0.62], [tx + half, ty - small * 0.62], [tx + half, ty + small * 0.62], [tx - half, ty + small * 0.62]], closed: true, fill: colors.paper });
    over.push({ kind: 'text', x: tx, y: ty + small * 0.35, text: link.label, size: small, anchor: 'middle', color: colors.ink });
  }
  nodes.forEach((_, i) => {
    const p = place[i];
    over.push({ kind: 'circle', x: p.x, y: p.y, r, fill: colors.paper, stroke: colors.ink, width: 1 });
    const aside = Math.abs(p.side) > 0.3;
    const rows = lines[i];
    rows.forEach((text, k) => {
      const y = aside ? p.y + size * (0.35 + (k - (rows.length - 1) / 2) * 1.15) : p.up < 0 ? p.y - r - size * (0.5 + (rows.length - 1 - k) * 1.15) : p.y + r + size * (1.2 + k * 1.15);
      over.push({ kind: 'text', x: aside ? p.x + Math.sign(p.side) * (r + size * 0.5) : p.x, y, text, size, bold: true, anchor: !aside ? 'middle' : p.side > 0 ? 'start' : 'end', color: colors.ink });
    });
  });
  // The key, with the note beside it or on lines of its own.
  const key = [['Same direction', colors.positive], ['Opposite direction', colors.negative]] as const;
  const keyWidth = key.reduce((sum, [text]) => sum + 30 + measure(text, small), 0);
  const beside = keyWidth + measure(note, small) <= frame.width;
  const rows = beside ? [note] : wrap(note, frame.width, (text) => measure(text, small));
  const bottom = frame.top + frame.height - small * 0.4;
  const y = beside ? bottom : bottom - rows.length * small * 1.35;
  let x = frame.left;
  for (const [text, color] of key) {
    over.push({ kind: 'path', points: [[x, y - small * 0.35], [x + 14, y - small * 0.35]], stroke: color, width: 2.5 });
    over.push({ kind: 'text', x: x + 18, y, text, size: small, color: colors.ink });
    x += 30 + measure(text, small);
  }
  rows.forEach((text, i) => over.push({ kind: 'text', x: beside ? x : frame.left, y: beside ? y : y + (i + 1) * small * 1.35, text, size: small, color: colors.quiet }));
  return [...under, ...over];
}

/** Breaks a long name near its middle. */
function twoLines(name: string): string[] {
  if (name.length <= 14 || !name.includes(' ')) return [name];
  const breaks = [...name].flatMap((c, i) => (c === ' ' ? [i] : []));
  const at = breaks.reduce((a, b) => (Math.abs(b - name.length / 2) < Math.abs(a - name.length / 2) ? b : a));
  return [name.slice(0, at), name.slice(at + 1)];
}

function wrap(text: string, width: number, measure: (text: string) => number): string[] {
  const rows = [''];
  for (const word of text.split(' ')) {
    const longer = `${rows[rows.length - 1]} ${word}`.trim();
    if (measure(longer) <= width || !rows[rows.length - 1]) rows[rows.length - 1] = longer;
    else rows.push(word);
  }
  return rows;
}
