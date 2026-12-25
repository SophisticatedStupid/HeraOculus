/** Alert rules: checked in the browser on request, and by a daily GitHub workflow that sends the emails. */
import { downloadJson } from './downloads';

export type AlertMeasure = 'tmax' | 'tmin' | 'rain';

export interface AlertRule {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  measure: AlertMeasure;
  /** Mean over this many days for temperature, total for rain. */
  days: 1 | 3 | 7 | 30 | 90;
  above: boolean;
  threshold: number;
}

export const MEASURES: Record<AlertMeasure, { name: string; unit: string; parameter: string }> = {
  tmax: { name: 'Daily maximum temperature', unit: '°C', parameter: 'T2M_MAX' },
  tmin: { name: 'Daily minimum temperature', unit: '°C', parameter: 'T2M_MIN' },
  rain: { name: 'Rain', unit: 'mm', parameter: 'PRECTOTCORR' },
};

const KEY = 'heraoculus-alert-rules';
export const MAX_RULES = 50;

export function readRules(text: string | null): AlertRule[] {
  try {
    const raw = JSON.parse(text ?? '[]');
    const list = Array.isArray(raw) ? raw : raw?.rules;
    return (Array.isArray(list) ? list : []).filter(
      (r): r is AlertRule =>
        typeof r?.id === 'string' && typeof r.name === 'string' && Math.abs(r.latitude) <= 90 && Math.abs(r.longitude) <= 180 &&
        r.measure in MEASURES && [1, 3, 7, 30, 90].includes(r.days) && typeof r.above === 'boolean' && Number.isFinite(r.threshold)
    ).slice(0, MAX_RULES);
  } catch {
    return [];
  }
}

export const loadRules = () => { try { return readRules(localStorage.getItem(KEY)); } catch { return []; } };
export const saveRules = (rules: AlertRule[]) => { try { localStorage.setItem(KEY, JSON.stringify(rules)); } catch { /* private window: the rules last until the page closes */ } };
export const rulesFile = (rules: AlertRule[]) => `${JSON.stringify({ rules }, null, 2)}\n`;

export const describeRule = (r: AlertRule) =>
  `${r.days === 1 ? MEASURES[r.measure].name : `${r.measure === 'rain' ? 'Total rain' : `Mean ${MEASURES[r.measure].name.toLowerCase()}`} over ${r.days} days`} ${r.above ? 'above' : 'below'} ${r.threshold} ${MEASURES[r.measure].unit}`;

export interface AlertState {
  /** Last day with data for the whole window. */
  day: string;
  value: number;
  triggered: boolean;
}

/** Null when the newest days do not fill one window. Values below -900 mean "no data". */
export function evaluate(rule: AlertRule, days: [string, number][]): AlertState | null {
  const valid = days.filter(([, v]) => v > -900).map(([d]) => d);
  const day = valid[valid.length - 1];
  if (!day) return null;
  const end = days.findIndex(([d]) => d === day);
  const window = days.slice(Math.max(0, end - rule.days + 1), end + 1).map(([, v]) => v);
  if (window.length < rule.days || window.some((v) => v <= -900)) return null;
  const total = window.reduce((a, b) => a + b, 0);
  const value = rule.measure === 'rain' ? total : total / rule.days;
  return { day: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`, value, triggered: rule.above ? value > rule.threshold : value < rule.threshold };
}

export async function checkRule(rule: AlertRule, signal?: AbortSignal): Promise<AlertState | null> {
  const compact = (d: Date) => d.toISOString().slice(0, 10).replaceAll('-', '');
  const start = new Date(Date.now() - (rule.days + 14) * 86_400_000);
  const { parameter } = MEASURES[rule.measure];
  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=${parameter}&community=AG&latitude=${rule.latitude}&longitude=${rule.longitude}&start=${compact(start)}&end=${compact(new Date())}&format=JSON`;
  const { data } = await downloadJson<{ properties?: { parameter?: Record<string, Record<string, number>> } }>(url, { signal, timeoutMs: 40_000, maxAgeDays: 0.1 });
  const values = data.properties?.parameter?.[parameter];
  if (!values) throw new Error('NASA POWER answered without data.');
  return evaluate(rule, Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
}
