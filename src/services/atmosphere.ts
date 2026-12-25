/**
 * Gases and upper-air temperature measured or analysed by NASA, for one place.
 *
 * NO2 comes from the grid bundled with the app (scripts/build_no2.py); methane, carbon monoxide and
 * the temperature at 250 hPa are read from the maps of NASA GIBS (gibsValues.ts). Where NASA offers
 * nothing that can carry a trend, the reason is shown and no numbers.
 */
import { loadBundled } from './areas';
import { TREND_REFERENCE, POWER_REFERENCE } from './references';
import { correctTogether, formatP, yearlyTrend, YearlyTrend } from './climate/trend';
import type { IndexRow } from './climate/extremes';
import { powerConnector } from './connectors/powerConnector';
import { savedOr } from './downloads';
import { GibsMonthly, MonthValue, readMonthly } from './gibsValues';
import { loadPacked } from './packed';
import type { AnalysisRecord } from './results';

export type GasId = 'NO2' | 'CH4' | 'CO' | 'SO2';

export const GASES: Record<GasId, { label: string; name: string; unit: string }> = {
  NO2: { label: 'NO₂, nitrogen dioxide (OMI)', name: 'Nitrogen dioxide (NO₂)', unit: '× 10¹⁵ molecules/cm²' },
  CH4: { label: 'CH₄, methane (AIRS)', name: 'Methane (CH₄) at 400 hPa', unit: 'ppb' },
  CO: { label: 'CO, carbon monoxide (AIRS)', name: 'Carbon monoxide (CO) at 500 hPa', unit: 'ppb' },
  SO2: { label: 'SO₂, sulfur dioxide', name: 'Sulfur dioxide (SO₂)', unit: '' },
};

/** Why there are no numbers for a gas. */
export const NO_GAS_DATA: Partial<Record<GasId, string>> = {
  SO2: 'NASA offers no sulfur dioxide record here that can carry a trend. Its daily satellite map starts at 0.5 Dobson units, and most places lie below that. The monthly record of the MERRA-2 reanalysis is calculated from lists of emissions, not measured. For a trend, download the OMI product OMSO2e with an Earthdata login and open the file in the NetCDF tab.',
};

type Source = Pick<AnalysisRecord, 'source' | 'dataVersion' | 'downloadedAt' | 'method' | 'limits' | 'references'>;
export interface Monthly extends Source {
  months: MonthValue[];
}
export type Progress = (done: number, total: number) => void;

const AIRS = 'AIRS on the Aqua satellite, monthly mean of daytime passes, 1° cells, read from NASA GIBS';
const AIRS_REFERENCE = 'AIRS/Aqua L3 Monthly Standard Physical Retrieval (AIRS-only) 1° x 1° V006 (AIRS3STM), NASA GES DISC.';
const AIRS_LIMIT = 'Aqua has been drifting to a later time of day since 2022, which can add a small false change.';
const airs = (layer: string, colours: string): GibsMonthly => ({ layer: `AIRS_L3_${layer}_Volume_Mixing_Ratio_Monthly_Day`, colours: `AIRS_${colours}_Volume_Mixing_Ratio`, first: '2002-09', convert: (v) => +v.toFixed(1) });

const AIRS_GASES: Record<'CH4' | 'CO', { map: GibsMonthly; step: string; limits: string[] }> = {
  CH4: {
    map: airs('Methane_400hPa', 'Methane'), step: '2 ppb',
    limits: ['This is methane about 7 km up, where AIRS sees it best. It is not the air at the ground and not the whole column, so a local source such as a landfill or rice field hardly shows.', AIRS_LIMIT],
  },
  CO: {
    map: airs('Carbon_Monoxide_500hPa', 'Carbon_Monoxide'), step: '1.4 ppb',
    limits: ['This is carbon monoxide about 5.5 km up, not the air at the ground. Smoke travels far, so it can come from fires in another country.', AIRS_LIMIT],
  },
};

interface No2Meta {
  first: string;
  months: number;
  south: number;
  step: number;
  tile: number;
  tiles: string[];
  version: string;
  downloadedAt: string;
}
const NO_DATA = 255;
const ABOVE_SCALE = 254;

async function readNo2(lat: number, lon: number): Promise<Monthly> {
  const meta = await loadBundled<No2Meta>('no2/meta.json');
  const { step, tile, south } = meta;
  const row = Math.floor((lat - south) / step);
  const column = Math.floor((lon + 180) / step) % Math.round(360 / step);
  const name = `${Math.floor(row / tile)}_${Math.floor(column / tile)}`;
  const data = meta.tiles.includes(name) ? new Uint8Array(await loadPacked(`no2/${name}.bin`, tile * tile * meta.months)) : null;
  const at = ((row % tile) * tile + (column % tile)) * meta.months;
  const [y, m] = meta.first.split('-').map(Number);
  const months = Array.from({ length: meta.months }, (_, i): MonthValue => {
    const month = y * 12 + m - 1 + i;
    const date = `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`;
    const code = data ? data[at + i] : NO_DATA;
    if (code === ABOVE_SCALE) return { date, value: null, beyond: 'above' };
    // Bytes hold 17.8 * sqrt(NO2 / 1e14).
    return { date, value: code === NO_DATA ? null : +((code / 17.8) ** 2 / 10).toFixed(3) };
  });
  return {
    months, dataVersion: meta.version, downloadedAt: meta.downloadedAt,
    source: 'OMI on the Aura satellite, daily tropospheric NO₂ without cloudy scenes (OMNO2d, 0.25°), read from NASA GIBS',
    method: 'Each month is the median of all daily pixels in a cell of 0.5°, and needs at least 10 of them. The daily map ends at 0 and at 20 x 10¹⁵ molecules/cm²; a median does not change with how far a value lies beyond the end, a mean would.',
    limits: [
      'This is all NO₂ between the ground and about 10 to 15 km, at about 1:45 in the afternoon on days without much cloud. It is not the concentration people breathe, and a street or a single plant is far smaller than a cell.',
      'Part of the view of OMI has been blocked since 2007. NASA leaves that part out, so later months rest on fewer pixels.',
    ],
    references: ['OMI/Aura NO₂ Cloud-Screened Total and Tropospheric Column L3 Global Gridded 0.25° x 0.25° V004 (OMNO2d), NASA GES DISC.'],
  };
}

export async function readGas(gas: Exclude<GasId, 'SO2'>, lat: number, lon: number, signal?: AbortSignal, onProgress?: Progress): Promise<Monthly> {
  if (gas === 'NO2') return readNo2(lat, lon);
  const { map, step, limits } = AIRS_GASES[gas];
  const { data, downloadedAt } = await savedOr(`gibs:${map.layer}:${lat.toFixed(2)}:${lon.toFixed(2)}`, 7, () => readMonthly(map, lat, lon, signal, onProgress));
  return {
    months: data, dataVersion: 'AIRS3STM v006', downloadedAt, source: AIRS, limits, references: [AIRS_REFERENCE],
    method: `NASA's map gives each value to within a step of ${step}.`,
  };
}

export interface Yearly {
  years: number[];
  /** Mean of each year, corrected for the months that are missing in it; NaN where too many are. */
  values: number[];
  trend: YearlyTrend | null;
  /** Calendar months (1 to 12) left out because the scale ended below or above some of their values. */
  leftOut: number[];
}

/**
 * Yearly means that do not depend on which months are missing: each month is compared with the usual
 * value of that calendar month. A calendar month that was ever beyond the scale is left out in every
 * year; dropping only those values would lower exactly the years with the most gas.
 */
export function yearly(months: MonthValue[]): Yearly {
  const calendar = (d: string) => Number(d.slice(5));
  const leftOut = [...new Set(months.filter((m) => m.beyond).map((m) => calendar(m.date)))].sort((a, b) => a - b);
  const used = months.flatMap((m) => (m.value !== null && !leftOut.includes(calendar(m.date)) ? [{ year: Number(m.date.slice(0, 4)), month: calendar(m.date), value: m.value }] : []));
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const usual = new Map([...new Set(used.map((u) => u.month))].map((k) => [k, mean(used.filter((u) => u.month === k).map((u) => u.value))]));
  if (usual.size < 6) return { years: [], values: [], trend: null, leftOut };
  const level = mean([...usual.values()]);
  const [first, last] = [Math.min(...used.map((u) => u.year)), Math.max(...used.map((u) => u.year))];
  let years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  let values = years.map((y) => {
    const own = used.filter((u) => u.year === y);
    return own.length >= 0.75 * usual.size ? level + mean(own.map((u) => u.value - usual.get(u.month)!)) : NaN;
  });
  const complete = years.filter((_, i) => isFinite(values[i]));
  const inside = (_: number, i: number) => first + i >= complete[0] && first + i <= complete[complete.length - 1];
  [years, values] = [years.filter(inside), values.filter(inside)];
  return { years, values, trend: yearlyTrend(values), leftOut };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const YEARLY_METHOD = 'Every month is compared with the usual value of the same calendar month, and a year needs three quarters of its months.';
const place = (lat: number, lon: number) => `${Math.abs(lat).toFixed(2)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(2)}° ${lon < 0 ? 'W' : 'E'}`;

export const clear = (t: YearlyTrend) => t.pAdjusted < 0.05 && t.range[0] * t.range[1] > 0;
const verdict = (name: string, t: YearlyTrend, unit: string, digits: number, years: number[]) => {
  const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
  const numbers = `${signed(t.perDecade)} ${unit} per decade (95% range ${signed(t.range[0])} to ${signed(t.range[1])}, p ${t.pAdjusted < 0.001 ? '' : '= '}${formatP(t.pAdjusted)})`;
  return `${name} ${clear(t) ? (t.perDecade > 0 ? 'rose' : 'fell') : 'shows no clear steady trend'} from ${years[0]} to ${years[years.length - 1]}: ${numbers}.`;
};

export interface Analysis {
  record: AnalysisRecord;
  months: MonthValue[];
  yearly: Yearly;
}

export function analyseGas(gas: Exclude<GasId, 'SO2'>, lat: number, lon: number, data: Monthly, fromYear = 0): Analysis {
  const { name, unit } = GASES[gas];
  const digits = gas === 'NO2' ? 2 : 1;
  const months = data.months.filter((m) => Number(m.date.slice(0, 4)) >= fromYear);
  const known = months.filter((m) => m.value !== null);
  if (known.length === 0 && !months.some((m) => m.beyond)) {
    throw new Error(gas === 'NO2' ? 'There is no NO₂ data here. The grid covers land and coasts between 60° south and 75° north.' : `NASA has no ${name} data here.`);
  }
  const y = yearly(months);
  const valid = y.values.filter(isFinite);
  const findings = y.trend ? [verdict(name, y.trend, unit, digits, y.years)] : ['There are too few complete years for a trend (it needs ten).'];
  if (y.trend) {
    const average = valid.reduce((a, b) => a + b, 0) / valid.length;
    findings.push(`The average is ${average.toFixed(digits)} ${unit}${clear(y.trend) ? `, so the change is ${((100 * y.trend.perDecade) / average).toFixed(1)}% per decade` : ''}.`);
    // A fast fall that levels off is real, yet a straight line with persistent errors cannot prove it.
    const [early, late] = [y.values.slice(0, 5), y.values.slice(-5)].map((v) => v.filter(isFinite)).map((v) => v.reduce((a, b) => a + b, 0) / v.length);
    const end = y.years.length - 1;
    findings.push(`The mean was ${early.toFixed(digits)} ${unit} in ${y.years[0]}-${y.years[4]} and ${late.toFixed(digits)} in ${y.years[end - 4]}-${y.years[end]}.${clear(y.trend) ? '' : ' The test looks for a steady change. A change that levels off or turns around can be real and still not pass it, so compare these two means and the chart.'}`);
  }
  if (y.leftOut.length) {
    findings.push(`In ${months.filter((m) => m.beyond).length} months the value lies beyond the scale of the map, and the chart has a gap there. ${y.trend ? 'The trend and the means leave out' : 'This affects'} ${y.leftOut.map((m) => MONTHS[m - 1]).join(', ')} in all years, because leaving out only those values would hide the most polluted ones.`);
  }
  const yearOf = new Map(y.years.map((v, i) => [v, y.values[i]]));
  return {
    months, yearly: y,
    record: {
      kind: `gas-${gas.toLowerCase()}`, title: `${name}, monthly record`, place: place(lat, lon), findings,
      method: `${data.method} ${YEARLY_METHOD}`, limits: data.limits, references: [...data.references, TREND_REFERENCE],
      table: {
        columns: ['month', `value (${unit})`, 'beyond the scale', `yearly mean (${unit})`],
        rows: months.map((m) => [m.date, m.value, m.beyond ?? '', m.date.endsWith('-01') || m === months[0] ? yearOf.get(Number(m.date.slice(0, 4))) ?? null : null]),
      },
      source: data.source, dataVersion: data.dataVersion, downloadedAt: data.downloadedAt,
    },
  };
}

/** The ends of the scale of this map, in °C (200 and 235 K). */
const UPPER_ENDS = { below: -73.15, above: -38.15 };
const UPPER: GibsMonthly = { layer: 'MERRA2_Air_Temperature_250hPa_Monthly', colours: 'MERRA2_Air_Temperature_250hPa_Monthly', first: '1981-01', convert: (kelvin) => +(kelvin - 273.15).toFixed(3) };

export interface Level extends IndexRow {
  years: number[];
}

/** Temperature at the ground and at about 10 km, the two heights NASA serves month by month without a login. */
export async function readHeights(lat: number, lon: number, signal?: AbortSignal, onProgress?: Progress): Promise<{ levels: Level[]; record: AnalysisRecord }> {
  const [ground, upper] = await Promise.all([
    powerConnector.fetchTimeSeries({ lat, lon, variableId: 'temp_air', startYear: 1981, signal }),
    savedOr(`gibs:${UPPER.layer}:${lat.toFixed(2)}:${lon.toFixed(2)}`, 7, () => readMonthly(UPPER, lat, lon, signal, onProgress)),
  ]);
  if (ground.points.length === 0) throw new Error(ground.statusMessage);
  const below = new Map(ground.points.map((p) => [p.date.slice(0, 7), p.raw]));
  // Only months known at both heights, so that both trends cover the same time.
  const both = upper.data.flatMap((m) => {
    const g = below.get(m.date);
    // The few values beyond the scale count as its end: leaving them out would remove just the warmest or coldest months.
    const u = m.beyond ? UPPER_ENDS[m.beyond] : m.value;
    return u !== null && g !== null && g !== undefined ? [{ date: m.date, ground: g, upper: u }] : [];
  });
  const level = (id: string, name: string, pick: (m: (typeof both)[number]) => number): Level => ({ id, name, unit: '°C', ...yearly(both.map((m) => ({ date: m.date, value: pick(m) }))) });
  const levels = correctTogether([
    level('upper', 'Temperature about 10 km up (250 hPa)', (m) => m.upper),
    level('ground', 'Temperature at the ground (2 m)', (m) => m.ground),
    level('difference', 'Difference, upper air minus ground', (m) => m.upper - m.ground),
  ]);
  const findings = levels.map((l) => (l.trend ? verdict(l.name, l.trend, '°C', 2, l.years) : `${l.name}: too few complete years for a trend.`));
  const beyond = upper.data.filter((m) => m.beyond).length;
  if (beyond) findings.push(`In ${beyond} of ${both.length} months the upper air was beyond the scale of the map (-73.15 to -38.15 °C). They count as the end of the scale, so the true change can be slightly larger.`);
  return {
    levels,
    record: {
      kind: 'heights', title: 'Temperature at the ground and 10 km up', place: place(lat, lon), findings,
      method: `Both heights come from the MERRA-2 reanalysis, and only months known at both are used. NASA's map gives the upper value to within a step of 0.25 °C. ${YEARLY_METHOD}`,
      limits: [
        'There is no data for the heights in between or above. NASA serves them only as files that need an Earthdata login. Download M2IMNPASM or AIRS3STM and open it in the NetCDF tab to see them.',
        'A reanalysis is a weather model corrected with measurements. New satellites, above all in 1998, can leave steps in the upper air that look like a trend.',
      ],
      references: ['MERRA-2 instM_3d_asm_Np V5.12.4 (M2IMNPASM), NASA GES DISC, through NASA GIBS.', POWER_REFERENCE, TREND_REFERENCE],
      table: { columns: ['month', 'ground (°C)', '250 hPa (°C)'], rows: both.map((m) => [m.date, m.ground, m.upper]) },
      source: `MERRA-2 through NASA GIBS (250 hPa) and NASA POWER (2 m${ground.dataVersion ? `, ${ground.dataVersion}` : ''})`,
      dataVersion: 'MERRA-2 V5.12.4', downloadedAt: upper.downloadedAt,
    },
  };
}
