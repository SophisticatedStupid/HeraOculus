import { tokens } from './tokens';

/** Categorical colours in fixed order; checked for colour-blind separation on the dark surface. Never cycle them. */
export const SERIES = ['#c98500', '#3987e5', '#d55181', '#9085e9', '#d95926', '#199e70'] as const;
/** Two poles around a neutral middle: [low, middle, high]. */
export const DIVERGING = ['#3987e5', '#383838', '#eb6263'] as const;
export const NEUTRAL = tokens.silver500;

const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const [x, y] = [parse(a), parse(b)];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(',')})`;
};
/** Colour for a value between -1 and 1. */
export const diverging = (v: number) => (v < 0 ? mix(DIVERGING[1], DIVERGING[0], Math.min(1, -v)) : mix(DIVERGING[1], DIVERGING[2], Math.min(1, v)));
/** One hue from dark to light for a value between 0 and 1. */
export const sequential = (v: number) => mix('#1b2f4a', '#9ec8ff', Math.max(0, Math.min(1, v)));
export const alpha = (hex: string, a: number) => `rgba(${parse(hex).join(',')},${a})`;
