/** Units NASA POWER uses for the RE community, converted to the units HeraOculus shows. */

const MM_PER_DAY = new Set(['PRECTOTCORR', 'IMERG_PRECTOT', 'EVLAND', 'PRECSNO']);
const KWH_PER_M2_PER_DAY = new Set(['ALLSKY_SFC_SW_DWN', 'ALLSKY_SFC_LW_DWN']);

/** IMERG is served only in universal time and only from 1998. */
export const isImerg = (parameter: string) => parameter === 'IMERG_PRECTOT';
export const powerFirstYear = (parameter: string, wanted: number) => (isImerg(parameter) ? Math.max(1998, wanted) : wanted);
export const powerTimeStandard = (parameter: string) => (isImerg(parameter) ? '&time-standard=UTC' : '');

/** mm/day becomes mm/month, and kWh/m²/day becomes mean W/m². Other parameters already match. */
export function fromPowerUnits(parameter: string, value: number, year: number, month: number): number {
  if (MM_PER_DAY.has(parameter)) return value * new Date(year, month, 0).getDate();
  if (KWH_PER_M2_PER_DAY.has(parameter)) return (value * 1000) / 24;
  return value;
}
