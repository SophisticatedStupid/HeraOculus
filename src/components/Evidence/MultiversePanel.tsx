import React, { useState } from 'react';
import { useJob } from '../../hooks/useJob';
import { DatasetSeries, fetchDatasets } from '../../services/climate/datasets';
import { FACTORS, LevelSummary, MethodId, METHODS, Multiverse, MultiverseVerdict, runMultiverse, SeasonId, SEASONS } from '../../services/climate/multiverse';
import { Element, ELEMENTS } from '../../services/climate/stations';
import { formatP } from '../../services/climate/trend';
import { banglaMultiverse } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { ERA5_REFERENCE, Place, POWER_REFERENCE, signed, TREND_REFERENCE, useResetOnPlace } from '../ClimateLab/shared';
import { Choice, Controls, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { ELEMENT_CHOICES, GHCN_REFERENCE, IMERG_REFERENCE, PanelProps, StationChoice } from './parts';
import { SpecificationChart } from './SpecificationChart';

const percent = (v: number) => `${Math.round(v * 100)}%`;
const VERDICTS: Record<MultiverseVerdict, (direction: string) => string> = {
  robust: (d) => `The ${d} holds: almost every analysis finds it, and most find it clearly.`,
  mostly: (d) => `The direction holds, but the strength does not: almost every analysis finds a ${d}, and only some find it clearly.`,
  depends: () => 'The answer depends on the choices. Reporting a single analysis here would be misleading.',
  none: () => 'All analyses together show no convincing trend, even if some of them do on their own.',
};

export function multiverseRecord(m: Multiverse, element: Element, place: Pick<Place, 'name' | 'area'>, failed: string[], used: Pick<DatasetSeries, 'name' | 'version' | 'downloadedAt' | 'caution'>[]): AnalysisRecord {
  const { name, unit } = ELEMENTS[element];
  const season = m.options.season === 'all' ? '' : `, ${SEASONS[m.options.season].name}`;
  const datasets = m.levels.filter((l) => l.factor === 'dataset');
  const top = m.influence[0];
  return {
    kind: 'multiverse',
    title: `Multiverse analysis: ${name.toLowerCase()}${season}`,
    place: place.name,
    warning: [
      ...(failed.length ? [`Not included, because the download failed: ${failed.join('; ')}.`] : []),
      ...used.flatMap((s) => (s.caution ? [`${s.name}: ${s.caution}`] : [])),
    ].join(' ') || undefined,
    findings: [
      VERDICTS[m.verdict](m.median > 0 ? 'rise' : 'fall'),
      `Middle estimate of ${m.specs.length} analyses: ${signed(m.median)} ${unit} per decade. The middle 95% of them lie between ${signed(m.spread[0])} and ${signed(m.spread[1])}.`,
      `${percent(m.rising)} of the analyses show a clear rise, ${percent(m.falling)} a clear fall, and ${percent(1 - m.rising - m.falling)} nothing clear.`,
      `All analyses tested together: p ${formatP(m.joint)}. This is how often a middle estimate at least this far from zero would appear without any trend.`,
      ...(top ? [`The choice that changes the answer most: ${FACTORS[top.factor].toLowerCase()} (${percent(top.share)} of the differences between the analyses).`] : []),
      ...(datasets.length > 1 ? [`Middle estimate by dataset: ${datasets.map((d) => `${d.level} ${signed(d.median)}`).join('; ')}.`] : []),
      ...(m.excluded.length ? [`Left out: ${m.excluded.join('; ')}.`] : []),
    ],
    bangla: banglaMultiverse(m, unit),
    method:
      `Every combination of dataset, first year (every third), last year (the latest, two and four years earlier) and method, for periods of at least ${m.options.leastYears} years. ` +
      `Methods: ${m.options.methods.map((id) => METHODS[id].about).join('; ')}. Each dataset has the same total weight in all shares and in the middle estimate. ` +
      `The joint test compares the middle estimate with ${m.draws} sets of simulated records without a trend, which keep the persistence of each dataset and the likeness between datasets (residual bootstrap of whole years). ` +
      'The influence of each choice is its Shapley share of the variance between the analyses. "Clear" means p < 0.05 in that analysis alone. ' +
      'The trend "holds" if the joint test is clear, at least 95% of the analyses share the direction and at least 80% are clear.',
    limits: [
      'The analyses share most of their data, so they are not independent. The percentages describe how much the answer depends on choices; they are not the probability that the trend is real.',
      'Methods with monthly values see persistence from month to month but not all of it from year to year, so they call a trend clear more easily. The joint test allows for this.',
      'If every dataset has the same fault, all analyses share it. Check the station comparison as well.',
      ...(datasets.length === 1 ? ['Only one dataset could be used, so this says nothing about differences between datasets.'] : ['Datasets that start later cannot cover the early periods, so part of the influence of the dataset is influence of the period.']),
      ...(place.area ? ['The data come from one point of the area.'] : []),
    ],
    references: [
      'Multiverse analysis: Steegen et al. (2016), Perspect. Psychol. Sci. 11, 702-712, doi:10.1177/1745691616658637.',
      'Specification curve: Simonsohn, Simmons and Nelson (2020), Nat. Hum. Behav. 4, 1208-1214, doi:10.1038/s41562-020-0912-z.',
      'Range of monthly least-squares trends: Santer et al. (2008), Int. J. Climatol. 28, 1703-1722, doi:10.1002/joc.1756.',
      'Seasonal Kendall test: Hirsch and Slack (1984), Water Resour. Res. 20, 727-732, doi:10.1029/WR020i006p00727.',
      TREND_REFERENCE, POWER_REFERENCE, ERA5_REFERENCE, ...(element === 'rain' ? [IMERG_REFERENCE] : []), GHCN_REFERENCE,
    ],
    table: {
      columns: ['Dataset', 'First year', 'Last year', 'Method', `Change per decade (${unit})`, 'Low 95%', 'High 95%', 'p', 'Weight'],
      rows: m.specs.map((s) => [s.dataset, s.from, s.to, METHODS[s.method].name, ...[s.perDecade, s.low, s.high, s.p, s.weight].map((v) => +v.toPrecision(5))]),
    },
    source: datasets.map((d) => d.level).join(', '),
    dataVersion: used.map((v) => v.version).join('; '),
    downloadedAt: used.map((v) => v.downloadedAt).sort()[0],
  };
}

const LevelTable: React.FC<{ levels: LevelSummary[]; unit: string }> = ({ levels, unit }) => (
  <div className="overflow-x-auto rounded-xl border border-ink-700">
    <table className="w-full min-w-[32rem] text-left text-xs tabular-nums">
      <caption className="bg-ink-800 px-3 pt-2 text-left text-sm font-semibold text-silver-100">The answer for each choice</caption>
      <thead className="bg-ink-800 text-silver-300">
        <tr>{['Choice', 'Analyses', `Middle estimate, ${unit} per decade`, 'Clear rise', 'Clear fall'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr>
      </thead>
      <tbody>
        {levels.map((l, i) => (
          <tr key={`${l.factor}_${l.level}`} className={levels[i - 1]?.factor === l.factor ? '' : 'border-t border-ink-700'}>
            <td className="px-3 py-1 text-silver-100"><span className="text-silver-500">{FACTORS[l.factor]}:</span> {l.level}</td>
            <td className="px-3 py-1 text-silver-300">{l.count}</td>
            <td className="px-3 py-1 text-silver-100">{signed(l.median)}</td>
            <td className="px-3 py-1 text-silver-100">{percent(l.rising)}</td>
            <td className="px-3 py-1 text-silver-100">{percent(l.falling)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const ALL_METHODS = Object.keys(METHODS) as MethodId[];

export const MultiversePanel: React.FC<PanelProps> = ({ place, stations, stationError }) => {
  const [element, setElement] = useState<Element>('tmean');
  const [season, setSeason] = useState<SeasonId>('all');
  const [leastYears, setLeastYears] = useState(20);
  const [methods, setMethods] = useState<MethodId[]>(ALL_METHODS);
  const [chosen, setChosen] = useState('');
  const station = chosen === 'none' ? null : stations?.find((s) => s.id === chosen) ?? stations?.[0] ?? null;
  const job = useJob<{ m: Multiverse; element: Element; record: AnalysisRecord }>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const run = () => job.run('Downloading the datasets...', async ({ signal, progress }) => {
    const { series, failed } = await fetchDatasets(place.lat, place.lon, element, station, signal);
    if (series.length === 0) throw new Error(`No dataset could be downloaded. ${failed.join('; ')}`);
    const m = await runMultiverse(series, { season, leastYears, methods }, undefined, progress);
    const used = series.filter((s) => m.specs.some((x) => x.dataset === s.name));
    return { m, element, record: multiverseRecord(m, element, place, failed, used) };
  });
  const r = job.result;
  const unit = r ? ELEMENTS[r.element].unit : '';
  return (
    <div className="space-y-4">
      <Controls>
        <Choice label="Measurement" value={element} onChange={setElement} options={ELEMENT_CHOICES} />
        <Choice label="Months" value={season} onChange={setSeason} options={(Object.keys(SEASONS) as SeasonId[]).map((id) => ({ value: id, label: SEASONS[id].name.replace(/^w/, 'W') }))} />
        <Choice label="Shortest period" value={leastYears} onChange={setLeastYears} options={[15, 20, 25, 30].map((v) => ({ value: v, label: `${v} years` }))} />
        <StationChoice stations={stations} error={stationError} value={chosen === 'none' ? 'none' : station?.id ?? ''} onChange={setChosen} optional />
        <fieldset className="space-y-1 text-xs text-silver-300 sm:col-span-2 lg:col-span-3">
          <legend className="mb-1 font-medium">Methods</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {ALL_METHODS.map((id) => (
              <label key={id} className="inline-flex items-center gap-2" title={METHODS[id].about}>
                <input type="checkbox" className="h-4 w-4 accent-gold-400" checked={methods.includes(id)} onChange={(e) => setMethods(ALL_METHODS.filter((m) => (m === id ? e.target.checked : methods.includes(m))))} />
                {METHODS[id].name}
              </label>
            ))}
          </div>
        </fieldset>
        <RunButton disabled={job.running || methods.length === 0} onClick={() => void run()}>Run every analysis</RunButton>
      </Controls>
      <JobStatus job={job} />
      {r && (
        <ResultCard record={r.record}>
          <SpecificationChart result={r.m} title={`${ELEMENTS[r.element].name}: every analysis`} yLabel={`Change per decade, ${unit}`} unit={unit} />
          <LevelTable levels={r.m.levels} unit={unit} />
        </ResultCard>
      )}
    </div>
  );
};
