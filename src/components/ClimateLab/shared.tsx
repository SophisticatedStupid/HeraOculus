import React, { useEffect } from 'react';
import type { HotspotRegion } from '../../types/earthScience';
import type { Country } from '../../services/countries';
import type { DailySeries } from '../../services/climate/daily';
import { DAILY_DATASETS, DailyDataset, fetchDaily } from '../../services/climate/daily';
import type { IndexRow } from '../../services/climate/extremes';
import { breakWarning } from '../../services/climate/dataBreaks';
import { formatP } from '../../services/climate/trend';
import { JobContext, useJob } from '../../hooks/useJob';
import type { AnalysisRecord } from '../../services/results';
import { JobStatus } from '../ui/JobStatus';

/** Where the analyses of this lab look. */
export interface Place {
  lat: number;
  lon: number;
  name: string;
  dataset: DailyDataset;
  /** Set when a whole area is selected; daily data then come from one cell inside it. */
  area?: Country;
}

export const placeOf = (region: HotspotRegion, dataset: DailyDataset): Place => ({
  dataset,
  lat: region.coordinates[0],
  lon: region.coordinates[1],
  name: region.name,
  area: region.country,
});

const position = (p: Place) => `${Math.abs(p.lat).toFixed(2)}°${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(2)}°${p.lon >= 0 ? 'E' : 'W'}`;
export const cellName = (p: Place) => (p.area ? `One grid cell in ${p.name} (${position(p)})` : /°[NS]/.test(p.name) ? p.name : `${p.name} (${position(p)})`);

export const DAILY_LIMIT =
  'Reanalysis is a weather model steered by observations, on cells of 25 to 60 km. It smooths local extremes, and its rain is less certain than its temperature. Compare with a station in "Data check" before drawing conclusions.';

/** Puts the warning about jumps in the data, if any, before everything else. */
export function withDataCheck(record: AnalysisRecord, data: DailySeries): AnalysisRecord {
  const warning = breakWarning(data);
  return warning ? { ...record, warning } : record;
}

export interface PanelProps {
  place: Place;
}

/** Downloads the daily record of the place, then works on it. */
export function useDailyJob<T>() {
  const job = useJob<{ data: DailySeries; value: T }>();
  const start = (place: Place, work: (data: DailySeries, job: JobContext) => T | Promise<T>) =>
    job.run(`Downloading daily data since 1981 (${DAILY_DATASETS[place.dataset]})...`, async (context) => {
      const data = await fetchDaily(place.lat, place.lon, context.signal, place.dataset);
      await context.progress(0, 0, 'Computing...');
      return { data, value: await work(data, context) };
    });
  return { ...job, start };
}

/** Clears a result that belongs to another place. */
export function useResetOnPlace(place: Place, reset: () => void) {
  useEffect(() => reset, [place.lat, place.lon, place.area?.id, place.dataset]);
}

export const Working = JobStatus;

export const sourceOf = (d: DailySeries): Pick<AnalysisRecord, 'source' | 'dataVersion' | 'downloadedAt'> => ({
  source: d.source,
  dataVersion: d.dataVersion,
  downloadedAt: d.downloadedAt,
});

export const signed = (v: number, digits = Math.abs(v) < 0.1 ? 3 : 2) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;

export const ERA5_REFERENCE = 'ERA5: Hersbach et al. (2020), Q. J. R. Meteorol. Soc. 146, 1999-2049, through the Open-Meteo archive (doi:10.5281/zenodo.7970649).';
export const dataReference = (place: Place) => (place.dataset === 'era5' ? ERA5_REFERENCE : POWER_REFERENCE);
export const POWER_REFERENCE = 'NASA POWER Project, NASA Langley Research Center, https://power.larc.nasa.gov (MERRA-2: Gelaro et al. 2017, J. Climate 30, 5419-5454).';
export const TREND_REFERENCE = 'Trends: Theil-Sen slope; Mann-Kendall test corrected for persistence (Hamed & Rao 1998); many tests corrected together (Benjamini & Hochberg 1995).';

/** Trends of several yearly indices, with ranges and the corrected p-value. */
export const TrendTable: React.FC<{ rows: IndexRow[]; selected: string; onSelect: (id: string) => void }> = ({ rows, selected, onSelect }) => (
  <div className="overflow-x-auto rounded-xl border border-ink-700">
    <table className="w-full min-w-[36rem] text-left text-xs tabular-nums">
      <thead className="bg-ink-800 text-silver-300">
        <tr>
          <th className="px-3 py-2">Index (choose one to see it)</th>
          <th className="px-3 py-2">Average</th>
          <th className="px-3 py-2">Change per decade (95% range)</th>
          <th className="px-3 py-2" title="Corrected for persistence and for testing every index in this table">p, corrected</th>
          <th className="px-3 py-2">Verdict</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const values = r.values.filter(isFinite);
          const t = r.trend;
          return (
            <tr key={r.id} className={`border-t border-ink-700 ${selected === r.id ? 'bg-ink-800' : ''}`}>
              <td className="px-3 py-1.5">
                <button type="button" aria-pressed={selected === r.id} onClick={() => onSelect(r.id)} className="text-left text-silver-100 underline decoration-ink-700 underline-offset-2 hover:decoration-gold-400">
                  {/^[A-Z]/.test(r.id) && <strong className="mr-1 text-gold-400">{r.id}</strong>}
                  {r.name}
                </button>
              </td>
              <td className="px-3 py-1.5 text-silver-100">{values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1) : ''} {r.unit}</td>
              <td className="px-3 py-1.5 text-silver-100">{t ? `${signed(t.perDecade)} (${signed(t.range[0])} to ${signed(t.range[1])})` : 'too few years'}</td>
              <td className="px-3 py-1.5 text-silver-100">{t ? formatP(t.pAdjusted) : ''}</td>
              <td className="px-3 py-1.5 text-silver-100">{!t ? '' : t.pAdjusted >= 0.05 ? 'No clear trend' : t.perDecade > 0 ? '▲ Rising' : t.perDecade < 0 ? '▼ Falling' : 'Changing'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);
