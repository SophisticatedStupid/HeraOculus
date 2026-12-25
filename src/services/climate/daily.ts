/** Daily reanalysis data for one grid cell, 1981 to a few days ago. */
import { downloadJson, powerVersion } from '../downloads';

export interface DailySeries {
  lat: number;
  lon: number;
  /** One slot per calendar day, "YYYY-MM-DD", no gaps. Missing values are NaN. */
  dates: string[];
  tmax: number[];
  tmin: number[];
  tmean: number[];
  /** mm per day */
  rain: number[];
  humidity: number[];
  /** m/s at 2 m */
  wind: number[];
  source: string;
  dataVersion: string;
  downloadedAt: string;
}

export type DailyDataset = 'merra2' | 'era5';
export const DAILY_DATASETS: Record<DailyDataset, string> = { merra2: 'NASA MERRA-2 (about 55 km)', era5: 'ECMWF ERA5 (about 25 km)' };

export const DAILY_FIRST_YEAR = 1981;
const PARAMETERS = { tmax: 'T2M_MAX', tmin: 'T2M_MIN', tmean: 'T2M', rain: 'PRECTOTCORR', humidity: 'RH2M', wind: 'WS2M' } as const;
type Field = keyof typeof PARAMETERS;

interface PowerDaily {
  properties?: { parameter?: Record<string, Record<string, number>> };
  header?: { api?: { version?: string }; sources?: string[] };
}

export function dailyUrl(lat: number, lon: number, today = new Date()): string {
  const end = today.toISOString().slice(0, 10).replaceAll('-', '');
  return (
    `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=${Object.values(PARAMETERS).join(',')}` +
    `&community=RE&longitude=${lon.toFixed(2)}&latitude=${lat.toFixed(2)}&start=${DAILY_FIRST_YEAR}0101&end=${end}&format=JSON`
  );
}

/** Regular daily series from a POWER answer. Trailing days not yet published are cut off. */
export function parseDaily(json: PowerDaily, lat: number, lon: number, downloadedAt: string): DailySeries {
  const parameter = json.properties?.parameter;
  if (!parameter?.[PARAMETERS.tmax]) throw new Error('NASA POWER returned no daily data');
  const days = Object.keys(parameter[PARAMETERS.tmax]).sort();
  const read = (field: Field) =>
    days.map((day) => {
      const value = parameter[PARAMETERS[field]]?.[day];
      return typeof value === 'number' && value > -900 ? value : NaN;
    });
  const series = Object.fromEntries((Object.keys(PARAMETERS) as Field[]).map((f) => [f, read(f)])) as Record<Field, number[]>;
  let length = days.length;
  while (length > 0 && !(isFinite(series.tmax[length - 1]) && isFinite(series.rain[length - 1]))) length--;
  if (length < 365) throw new Error('NASA POWER has less than a year of daily data here');
  const dates = days.slice(0, length).map((d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`);
  const span = (Date.parse(dates[length - 1]) - Date.parse(dates[0])) / 86_400_000 + 1;
  if (span !== length) throw new Error('NASA POWER left out some days');
  const cut = (field: Field) => series[field].slice(0, length);
  return {
    lat, lon, dates,
    tmax: cut('tmax'), tmin: cut('tmin'), tmean: cut('tmean'), rain: cut('rain'), humidity: cut('humidity'), wind: cut('wind'),
    source: 'NASA POWER daily (MERRA-2 reanalysis, 0.5° x 0.625° grid cell)',
    dataVersion: powerVersion(json),
    downloadedAt,
  };
}

interface Era5Daily {
  daily?: Record<string, (number | null)[] | string[]>;
  reason?: string;
}
const ERA5_FIELDS = {
  tmax: 'temperature_2m_max', tmin: 'temperature_2m_min', tmean: 'temperature_2m_mean',
  rain: 'precipitation_sum', humidity: 'relative_humidity_2m_mean', wind: 'wind_speed_10m_mean',
} as const;
/** From 10 m to 2 m over short grass (FAO-56, equation 47). */
const WIND_10M_TO_2M = 4.87 / Math.log(67.8 * 10 - 5.42);

export function era5Url(lat: number, lon: number, today = new Date()): string {
  const end = new Date(today.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  return (
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
    `&start_date=${DAILY_FIRST_YEAR}-01-01&end_date=${end}&daily=${Object.values(ERA5_FIELDS).join(',')}&models=era5&wind_speed_unit=ms&timezone=GMT`
  );
}

export function parseEra5(json: Era5Daily, lat: number, lon: number, downloadedAt: string): DailySeries {
  const days = json.daily?.time as string[] | undefined;
  if (!days) throw new Error(json.reason ?? 'The ERA5 archive returned no daily data');
  const read = (field: keyof typeof ERA5_FIELDS) => days.map((_, i) => (json.daily![ERA5_FIELDS[field]]?.[i] as number | null) ?? NaN);
  const s = { tmax: read('tmax'), tmin: read('tmin'), tmean: read('tmean'), rain: read('rain'), humidity: read('humidity'), wind: read('wind').map((v) => v * WIND_10M_TO_2M) };
  let length = days.length;
  while (length > 0 && !(isFinite(s.tmax[length - 1]) && isFinite(s.rain[length - 1]))) length--;
  if (length < 365) throw new Error('The ERA5 archive has less than a year of daily data here');
  if ((Date.parse(days[length - 1]) - Date.parse(days[0])) / 86_400_000 + 1 !== length) throw new Error('The ERA5 archive left out some days');
  const cut = (v: number[]) => v.slice(0, length);
  return {
    lat, lon, dates: days.slice(0, length),
    tmax: cut(s.tmax), tmin: cut(s.tmin), tmean: cut(s.tmean), rain: cut(s.rain), humidity: cut(s.humidity), wind: cut(s.wind),
    source: 'ECMWF ERA5 daily through the Open-Meteo archive (0.25° grid cell)',
    dataVersion: 'ERA5 (Copernicus Climate Change Service)',
    downloadedAt,
  };
}

export async function fetchDaily(lat: number, lon: number, signal?: AbortSignal, dataset: DailyDataset = 'merra2'): Promise<DailySeries> {
  if (dataset === 'era5') {
    const { data, downloadedAt } = await downloadJson<Era5Daily>(era5Url(lat, lon), { signal, timeoutMs: 90_000 });
    return parseEra5(data, lat, lon, downloadedAt);
  }
  // The end date is in the address, so a saved copy is at most a day behind.
  const { data, downloadedAt } = await downloadJson<PowerDaily>(dailyUrl(lat, lon), { signal, timeoutMs: 90_000 });
  return parseDaily(data, lat, lon, downloadedAt);
}

/** Sum or mean per calendar month. A month with a missing or unpublished day is NaN. */
export function toMonthly(dates: string[], values: number[], how: 'sum' | 'mean'): { months: string[]; values: number[] } {
  const months: string[] = [];
  const out: number[] = [];
  let i = 0;
  while (i < dates.length) {
    const month = dates[i].slice(0, 7);
    let sum = 0;
    let count = 0;
    for (; i < dates.length && dates[i].startsWith(month); i++) {
      sum += values[i];
      count++;
    }
    const [y, m] = month.split('-').map(Number);
    const complete = count === new Date(y, m, 0).getDate();
    months.push(month);
    out.push(complete ? (how === 'sum' ? sum : sum / count) : NaN);
  }
  return { months, values: out };
}
