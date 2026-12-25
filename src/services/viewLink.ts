/** The part of the app's state that a link or a saved project restores. */
import type { AppMode } from '../components/Navbar';
import type { VariableId } from '../types/earthScience';

export interface ViewState {
  mode: AppMode;
  variable: VariableId;
  place: { kind: 'pixel'; lat: number; lon: number; name?: string } | { kind: 'area'; id: string; name?: string };
  /** Tab inside the climate or map tools. */
  tab?: string;
}

export function encodeView(view: ViewState): string {
  const q = new URLSearchParams({ mode: view.mode, var: view.variable });
  if (view.place.kind === 'pixel') {
    q.set('lat', String(+view.place.lat.toFixed(4)));
    q.set('lon', String(+view.place.lon.toFixed(4)));
  } else {
    q.set('area', view.place.id);
  }
  if (view.place.name) q.set('name', view.place.name);
  if (view.tab) q.set('tab', view.tab);
  return `#${q.toString()}`;
}

/** Null for anything that is not a complete, valid link: links come from other people. */
export function decodeView(hash: string, modes: readonly string[], variables: readonly string[]): ViewState | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const mode = q.get('mode');
  const variable = q.get('var');
  if (!mode || !variable || !modes.includes(mode) || !variables.includes(variable)) return null;
  const name = q.get('name')?.slice(0, 120) || undefined;
  const tab = q.get('tab')?.match(/^[a-z-]{1,30}$/)?.[0];
  const area = q.get('area');
  const common = { mode: mode as AppMode, variable: variable as VariableId, tab };
  if (area) return /^[\w.-]{1,60}$/.test(area) ? { ...common, place: { kind: 'area', id: area, name } } : null;
  const lat = q.get('lat') ? Number(q.get('lat')) : NaN;
  const lon = q.get('lon') ? Number(q.get('lon')) : NaN;
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return { ...common, place: { kind: 'pixel', lat, lon, name } };
}
