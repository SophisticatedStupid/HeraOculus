import React, { useMemo, useState } from 'react';
import type { Explorer } from '../../hooks/useExplorer';
import { useJob } from '../../hooks/useJob';
import { banglaAir } from '../../services/bangla';
import { airQuality, AirResult, FLAT_ABOVE, WHO_LEVELS } from '../../services/climate/air';
import { formatP } from '../../services/climate/trend';
import type { Country } from '../../services/countries';
import { AnalysisRecord } from '../../services/results';
import { sequential, SERIES } from '../../theme/chart';
import { signed, TREND_REFERENCE } from '../ClimateLab/shared';
import { Choice, Controls, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { GridMap } from './GridMap';

const UNIT = 'µg/m³';
/** The WHO levels, with finer steps where the air is worst. */
const CLASSES = [...WHO_LEVELS.slice(0, -1), { upTo: 50, label: '35 to 50 (above every WHO target)' }, { upTo: 75, label: '50 to 75' }, { upTo: Infinity, label: 'Over 75' }].map((l, i, all) => ({ ...l, color: sequential(i / (all.length - 1)) }));
const percent = (v: number) => (v > 0 && v < 0.01 ? 'under 1%' : `${Math.round(100 * v)}%`);
const count = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)} million` : v >= 1e4 ? `${Math.round(v / 1e3)} thousand` : Math.round(v).toLocaleString('en'));

export function airRecord(r: AirResult, place: string): AnalysisRecord {
  const last = r.years.length - 1;
  const year = r.years[last];
  const lived = r.people >= 1;
  const main = lived ? r.perPerson : r.areaMean;
  return {
    kind: 'air-quality',
    title: 'Air quality and health risk (PM2.5)',
    place,
    findings: [
      lived
        ? `In ${year} the average person here breathed ${main[last].toFixed(1)} ${UNIT} of fine particles, ${(main[last] / 5).toFixed(1)} times the WHO guideline of 5. The world average was ${r.worldMean}.`
        : `In ${year} the air here held ${main[last].toFixed(1)} ${UNIT} of fine particles on average; the WHO guideline is 5. Almost nobody lives here, so there is no health estimate.`,
      ...(lived
        ? [
            `${percent(1 - r.shares[last][0])} of ${count(r.people)} people live above the guideline, and ${percent(r.shares[last][5])} above every WHO target (35 ${UNIT}).`,
            `Between ${percent(r.deaths[0])} and ${percent(r.deaths[1])} of deaths of adults from natural causes are tied to the particles above the guideline. This is an estimate for the whole population, not the risk of one person.`,
          ]
        : []),
      ...(r.trend
        ? [`${r.trend.p < 0.05 ? (r.trend.perDecade > 0 ? 'The air got clearly worse' : 'The air got clearly cleaner') : 'There is no clear trend'}: ${signed(r.trend.perDecade)} ${UNIT} per decade (95% range ${signed(r.trend.range[0])} to ${signed(r.trend.range[1])}, p ${formatP(r.trend.p)}), ${r.years[0]}-${year}.`]
        : []),
    ],
    bangla: banglaAir(r),
    method: `Yearly PM2.5 from satellites, a chemistry model and ground monitors, averaged to 0.2° (about 22 km). Each cell counts by the people living in it (2020 population in every year, so the trend shows the air and not moving people). Deaths: population attributable fraction with a risk ratio of 1.06 to 1.09 per 10 ${UNIT} above 5. The low estimate lets the risk stop growing at ${FLAT_ABOVE} ${UNIT}, the high one lets it grow on. Trend: Theil-Sen slope with a persistence-corrected Mann-Kendall test; dots on the map are clear at a 5% false discovery rate.`,
    limits: [
      'Where a country has few ground monitors, as in much of Africa and South Asia before 2016, the values lean on satellites and the model and are less certain.',
      'A cell of 22 km smooths busy roads, brick kilns and city centres, where the air is worse. Smoke indoors is not included.',
      'Most health studies come from Europe and North America with cleaner air. In very polluted places the true share of deaths is uncertain, which is why a range is given. The range does not cover errors in the PM2.5 data.',
      `The data end in ${year}. This is no forecast and no warning for today.`,
    ],
    references: [
      'PM2.5: Shen et al. (2024), ACS ES&T Air, doi:10.1021/acsestair.3c00054 (SatPM2.5 V6.GL.02.02, CC BY 4.0).',
      'People: Wang, Meng & Long (2022), Scientific Data 9, 563 (CC BY 4.0).',
      'Risk: Chen & Hoek (2020), Environment International 143, 105974; WHO global air quality guidelines (2021).',
      TREND_REFERENCE,
    ],
    table: {
      columns: ['Year', ...(lived ? ['PM25_per_person_ug_m3'] : []), 'PM25_area_mean_ug_m3', ...(lived ? WHO_LEVELS.map((l, i) => `Share_of_people_${i === 0 ? 'up_to_5' : l.upTo === Infinity ? 'above_35' : `${WHO_LEVELS[i - 1].upTo}_to_${l.upTo}`}`) : [])],
      rows: r.years.map((y, i) => [y, ...(lived ? [+r.perPerson[i].toFixed(3)] : []), +r.areaMean[i].toFixed(3), ...(lived ? r.shares[i].map((s) => +s.toFixed(4)) : [])]),
    },
    checks: r.trend ? [{ column: lived ? 'PM25_per_person_ug_m3' : 'PM25_area_mean_ug_m3', method: 'yearly', perDecade: r.trend.perDecade, low: r.trend.range[0], high: r.trend.range[1], p: r.trend.p }] : [],
    source: `SatPM2.5 ${r.version}, Washington University in St. Louis; population: SSP2 2020 grid`,
    dataVersion: r.version,
  };
}

export const AirPanel: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const { region } = explorer;
  const area = region.country;
  const [view, setView] = useState<'level' | 'change'>('level');
  const [year, setYear] = useState<number | null>(null);
  const job = useJob<{ r: AirResult; name: string; area?: Country }>();
  const result = job.result;
  const record = useMemo(() => result && airRecord(result.r, result.name), [result]);
  const r = result?.r;
  const last = r ? r.years.length - 1 : 0;
  const at = r && year !== null ? r.years.indexOf(year) : last;
  const cells = useMemo(
    () => r?.map.map((c) => ({
      lat: c.lat, lon: c.lon, value: view === 'level' ? c.pm[at] : c.trend?.perDecade ?? NaN, marked: view === 'change' && Boolean(c.trend && c.trend.pAdjusted < 0.05),
      note: `${count(c.people)} people${view === 'change' && c.trend ? `. 95% range ${signed(c.trend.range[0])} to ${signed(c.trend.range[1])}` : ''}`,
    })) ?? [],
    [r, view, at]
  );
  const sizes = cells.map((c) => Math.abs(c.value)).filter(isFinite).sort((a, b) => a - b);
  const [lat, lon] = region.coordinates;
  const run = () => job.run('Loading PM2.5 and population...', async ({ signal }) => ({
    r: await airQuality(area ?? { lat, lon }, signal),
    name: region.name, area,
  }));
  return (
    <div className="space-y-4">
      <Controls>
        <RunButton disabled={job.running} onClick={() => void run()}>Check the air in {region.name}</RunButton>
        {result?.area && (
          <>
            <Choice label="Map" value={view} onChange={setView} options={[{ value: 'level', label: 'PM2.5 in one year' }, { value: 'change', label: 'Change per decade' }]} />
            {view === 'level' && <Choice label="Year of the map" value={r!.years[at]} onChange={setYear} options={r!.years.map((y) => ({ value: y, label: String(y) }))} />}
          </>
        )}
      </Controls>
      <JobStatus job={job} />
      {result && r && record && (
        <ResultCard record={record}>
          {result.area && (
            <GridMap
              area={result.area} cells={cells} latStep={r.mapStep} lonStep={r.mapStep}
              limit={sizes[Math.floor(0.98 * (sizes.length - 1))] || 1} decimals={1} classes={view === 'level' ? CLASSES : undefined}
              unit={view === 'level' ? UNIT : `${UNIT} per decade`} title={view === 'level' ? `PM2.5 (${UNIT}), ${result.name}` : `Change of PM2.5, ${result.name}, ${r.years[0]}-${r.years[last]}`}
              corner={view === 'level' ? String(r.years[at]) : undefined} caption={view === 'level' ? 'Classes: WHO guideline and targets for a yearly mean. SatPM2.5 V6.GL.02.02.' : 'Dots: clear trend at a 5% false discovery rate. SatPM2.5 V6.GL.02.02.'}
            />
          )}
          <SeriesChart
            title={`PM2.5 per year, ${result.name}`} labels={r.years} yLabel={UNIT} decimals={1}
            series={[
              { label: r.people >= 1 ? 'What the average person breathes' : 'Average of the area', data: r.people >= 1 ? r.perPerson : r.areaMean, color: SERIES[0] },
              { label: 'WHO guideline', data: r.years.map(() => 5), color: SERIES[1], dash: true },
            ]}
          />
        </ResultCard>
      )}
    </div>
  );
};
