/** Colours for figures on white paper. Series also differ in dash or shape, so no meaning hangs on colour alone. */
export interface Palette {
  ink: string;
  /** Quiet lines behind the main ones. */
  soft: string;
  series: string[];
  /** Below and above the average. */
  low: string;
  high: string;
  /** Colour of a value between -1 and 1. */
  scale: (value: number) => string;
}

const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [parse(a), parse(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
/** Solid tint: some journals do not accept transparent areas. */
export const tint = (color: string) => mix(color, '#ffffff', 0.78);

const ramp = (stops: string[]) => (value: number) => {
  const at = ((Math.max(-1, Math.min(1, value)) + 1) / 2) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(at));
  return mix(stops[i], stops[i + 1], at - i);
};

// The Okabe-Ito colours, which stay apart for people with colour blindness.
const SERIES = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#56b4e9', '#e69f00'];
// ColorBrewer's RdBu and BrBG.
const WARM = ['#2166ac', '#67a9cf', '#d1e5f0', '#f7f7f7', '#fddbc7', '#ef8a62', '#b2182b'];
const WET = ['#8c510a', '#d8b365', '#f6e8c3', '#f5f5f5', '#c7eae5', '#5ab4ac', '#01665e'];

export function paletteFor(meaning: 'warm' | 'wet', grey: boolean): Palette {
  const common = { ink: '#1a1a1a', soft: '#a6a6a6' };
  if (grey) return { ...common, series: ['#1a1a1a', '#7a7a7a', '#4d4d4d', '#a6a6a6', '#333333', '#8c8c8c'], low: '#b8b8b8', high: '#333333', scale: ramp(['#ffffff', '#1a1a1a']) };
  const stops = meaning === 'warm' ? WARM : WET;
  return { ...common, series: SERIES, low: meaning === 'warm' ? '#4393c3' : '#bf812d', high: meaning === 'warm' ? '#d6604d' : '#35978f', scale: ramp(stops) };
}
