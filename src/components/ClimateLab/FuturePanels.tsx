import React, { useMemo, useState } from 'react';
import { ASSESSED_SSP585, ProjectionResult, projectPlace, Scenario, SCENARIOS } from '../../services/climate/projections';
import { attribute, AttributionResult, ExtremeKind, EXTREMES, Global } from '../../services/climate/attribution';
import { DailySeries, fetchDaily } from '../../services/climate/daily';
import { completeYears } from '../../services/climate/extremes';
import { loadBundled } from '../../services/areas';
import { useJob } from '../../hooks/useJob';
import { banglaAttribution, banglaProjections } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { SERIES } from '../../theme/chart';
import { Choice, Controls, Intro, NumberBox, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { cellName, DAILY_LIMIT, PanelProps, dataReference, signed, sourceOf, useResetOnPlace, withDataCheck, Working } from './shared';

const SEASON_NAMES: Record<string, string> = { annual: 'Whole year', DJF: 'December to February', MAM: 'March to May', JJA: 'June to August', SON: 'September to November' };
const period = (p: [number, number]) => `${p[0]}-${p[1]}`;

function projectionRecord(r: ProjectionResult, place: PanelProps['place'], season: string): AnalysisRecord {
  const last = r.meta.periods[r.meta.periods.length - 1];
  const find = (list: ProjectionResult['rain'], s: Scenario) => list.find((c) => c && c.scenario === s && c.season === season && c.period[0] === last[0]);
  const all = [...r.temperature.map((c) => ['Temperature_change_C', c] as const), ...r.rain.flatMap((c) => (c ? [['Rain_change_percent', c] as const] : []))];
  return {
    kind: 'projections',
    title: `Future climate: ${SEASON_NAMES[season].toLowerCase()}`,
    place: place.area ? `${place.name} (whole area)` : cellName(place),
    findings: r.meta.scenarios.map((s) => {
      const t = find(r.temperature, s)!;
      const p = find(r.rain, s);
      return `${SCENARIOS[s].name}, ${period(last)}: ${signed(t.median, 1)} °C (likely ${signed(t.likely[0], 1)} to ${signed(t.likely[1], 1)})${
        p ? `; rain ${signed(p.median, 0)}% (likely ${signed(p.likely[0], 0)}% to ${signed(p.likely[1], 0)}%; ${Math.round(p.agreement * 100)}% of models agree on the direction)` : '; rain is too little in this season for percentages'
      }.`;
    }),
    bangla: banglaProjections(r, season),
    method:
      `Change of 20-year means from the ${period(r.meta.baseline)} mean, model by model, so a model's own bias cancels. ${r.usedModels.length} CMIP6 models, one per research centre, one run each, averaged to 2.5° cells (${r.cellCount} used here). ` +
      `"Likely" is the 17% to 83% range of the models. Models: ${r.usedModels.join(', ')}.` +
      (r.usedModels.length < r.meta.models.length ? ` Models that warm more or less than the IPCC AR6 assessed range (${ASSESSED_SSP585[0]} to ${ASSESSED_SSP585[1]} °C by 2081-2100 under SSP5-8.5) are left out.` : ''),
    limits: [
      'The spread of the models is not a full probability: models share code and can be wrong together.',
      'Cells are about 250 km wide. Mountains, coasts and cities differ from their cell. Do not use these numbers for the design of a single structure.',
      'A direction of rain change on which fewer than 80% of models agree should be treated as unknown.',
    ],
    references: ['Eyring et al. (2016), Geosci. Model Dev. 9, 1937-1958 (CMIP6).', 'IPCC (2021), AR6 Working Group I, Summary for Policymakers, Table SPM.1.', 'Hausfather et al. (2022), Nature 605, 26-29 (models that run too hot).'],
    table: { columns: ['Quantity', 'Scenario', 'Period', 'Season', 'Median', 'Likely_low', 'Likely_high', 'Models_agreeing'], rows: all.map(([q, c]) => [q, c.scenario, period(c.period), c.season, +c.median.toFixed(2), +c.likely[0].toFixed(2), +c.likely[1].toFixed(2), +c.agreement.toFixed(2)]) },
    source: r.meta.source,
    dataVersion: `Runs ${[...new Set(Object.values(r.meta.members))].join(' and ')}, processed by scripts/build_cmip6.py`,
  };
}

export const ProjectionsPanel: React.FC<PanelProps> = ({ place }) => {
  const [season, setSeason] = useState('annual');
  const [screen, setScreen] = useState('assessed');
  const job = useJob<ProjectionResult>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const r = job.result;
  const record = useMemo(() => r && projectionRecord(r, place, season), [r, season]);
  const chart = (list: ProjectionResult['rain'], yLabel: string, decimals: number) => (
    <SeriesChart
      title={yLabel}
      labels={[period(r!.meta.baseline), ...r!.meta.periods.map(period)]}
      yLabel={yLabel}
      decimals={decimals}
      height={260}
      series={r!.meta.scenarios.map((s, i) => {
        const c = list.filter((x) => x && x.scenario === s && x.season === season);
        return {
          label: SCENARIOS[s].name,
          color: [SERIES[1], SERIES[0], SERIES[2]][i],
          data: [0, ...c.map((x) => x!.median)],
          // Three overlapping ranges cannot be read; the middle scenario shows its own, the table has all.
          band: s === 'ssp245' ? { label: 'Likely range, middle emissions', low: [0, ...c.map((x) => x!.likely[0])], high: [0, ...c.map((x) => x!.likely[1])] } : undefined,
        };
      })}
    />
  );
  return (
    <div className="space-y-4">
      <Intro title="Future climate">What the latest generation of climate models (CMIP6, used by the IPCC) expects here under three futures.</Intro>
      <Controls>
        <Choice label="Season" value={season} onChange={setSeason} options={Object.entries(SEASON_NAMES).map(([value, label]) => ({ value, label }))} />
        <Choice label="Models" value={screen} onChange={setScreen} options={[{ value: 'assessed', label: 'Within the range IPCC judges likely' }, { value: 'all', label: 'All 16' }]} help="Some CMIP6 models are known to run too hot." />
        <RunButton disabled={job.running} onClick={() => void job.run('Reading the climate models...', () => projectPlace(place.area ?? place, screen === 'assessed'))}>Show projections</RunButton>
      </Controls>
      <Working job={job} />
      {r && record && (
        <ResultCard record={record}>
          <div className="grid gap-4 lg:grid-cols-2">
            {chart(r.temperature, 'Warming, °C', 1)}
            {r.rain.some((c) => c && c.season === season) && chart(r.rain, 'Change in rain, %', 0)}
          </div>
        </ResultCard>
      )}
    </div>
  );
};

const years = (v: number) => (!isFinite(v) ? 'no upper limit' : v >= 10_000 ? 'over 10,000' : v >= 10 ? Math.round(v).toLocaleString('en') : v.toFixed(1));
const times = (v: number) => (!isFinite(v) ? 'no upper limit' : v >= 100 ? Math.round(v).toLocaleString('en') : v.toFixed(v < 1 ? 2 : 1));

interface AttributionValue { data: DailySeries; global: Global; result: AttributionResult }

function yearlyExtremes(d: DailySeries, kind: ExtremeKind): { years: number[]; values: number[] } {
  const list = completeYears(d.dates);
  const current = Number(d.dates[d.dates.length - 1].slice(0, 4));
  if (!list.includes(current)) list.push(current); // the running year may already hold the event; it is flagged in the menu
  return {
    years: list,
    values: list.map((y) => {
      const first = d.dates.indexOf(`${y}-01-01`);
      const end = d.dates.indexOf(`${y}-12-31`);
      const cut = (v: number[]) => v.slice(first, end < 0 ? undefined : end + 1);
      if (kind === 'hot-day') return Math.max(...cut(d.tmax));
      if (kind === 'cold-night') return Math.min(...cut(d.tmin));
      const rain = cut(d.rain);
      if (kind === 'wet-day') return Math.max(...rain);
      return Math.max(...rain.slice(4).map((v, i) => v + rain[i] + rain[i + 1] + rain[i + 2] + rain[i + 3]));
    }),
  };
}

function attributionRecord({ data, global, result: r }: AttributionValue, place: PanelProps['place']): AnalysisRecord {
  const { name, unit, model } = EXTREMES[r.kind];
  const clear = r.ratio.range[0] > 1 ? 'more likely' : r.ratio.range[1] < 1 ? 'less likely' : null;
  const change = model === 'shift' ? '°C' : '%';
  const lastGlobal = global.years[global.years.length - 1];
  return {
    kind: 'attribution',
    title: `${name}, ${r.event.year}: ${r.event.value.toFixed(1)} ${unit}`,
    place: cellName(place),
    findings: [
      `In today's climate, a value like this is expected once in ${years(r.returnPeriodNow.value)} years (95% range ${years(r.returnPeriodNow.range[0])} to ${years(r.returnPeriodNow.range[1])}).`,
      clear
        ? `It is now ${times(r.ratio.value)} times (95% range ${times(r.ratio.range[0])} to ${times(r.ratio.range[1])}) as likely as in a world ${r.difference.toFixed(1)} °C cooler, so ${clear}.`
        : `No clear change in likelihood compared with a world ${r.difference.toFixed(1)} °C cooler: ${times(r.ratio.value)} times (95% range ${times(r.ratio.range[0])} to ${times(r.ratio.range[1])}), a range that includes 1 (no change).`,
      `An equally rare event is now ${signed(r.intensity.value, 1)} ${change} different (95% range ${signed(r.intensity.range[0], 1)} to ${signed(r.intensity.range[1], 1)} ${change}).`,
    ],
    bangla: banglaAttribution(r),
    method:
      `Yearly values follow a generalized extreme value distribution whose ${model === 'shift' ? 'location shifts' : 'location and scale grow together'} with the 4-year mean of global temperature, fitted by maximum likelihood with a weak prior on the shape (SD 0.2). ` +
      `The range comes from ${400} bootstrap samples of years. ${r.years.length} years, ${r.years[0]}-${r.years[r.years.length - 1]}.`,
    limits: [
      'This is the observation half of a World Weather Attribution study. It shows how the odds moved together with global warming. Without climate-model runs with and without greenhouse gases it does not prove that people caused the change.',
      `The comparison climate is ${r.difference.toFixed(1)} °C cooler, much of it before this record starts: that part is extrapolated.`,
      ...(r.years[r.years.length - 1] > lastGlobal ? [`The bundled global temperature ends in ${lastGlobal}; later years use its last 4-year mean, which slightly understates current warming.`] : []),
      'The event is one of the years in the fit. Choosing a place because something extreme just happened there makes the event look a little less rare than it is.',
      DAILY_LIMIT,
    ],
    references: ['Philip et al. (2020), Adv. Stat. Clim. Meteorol. Oceanogr. 6, 177-203.', 'van Oldenborgh et al. (2021), Climatic Change 166, 13.', `Global temperature: ${global.source}.`, dataReference(place)],
    table: { columns: ['Year', `${name.replace(/ /g, '_')}_${unit}`, 'Global_temperature_4yr_mean_C'], rows: r.years.map((y, i) => [y, +r.extremes[i].toFixed(2), +r.warming[i].toFixed(3)]) },
    ...sourceOf(data),
  };
}

export const AttributionPanel: React.FC<PanelProps> = ({ place }) => {
  const [kind, setKind] = useState<ExtremeKind>('hot-day');
  const [year, setYear] = useState('');
  const [cooler, setCooler] = useState('1.0');
  const job = useJob<AttributionValue>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const record = useMemo(() => job.result && withDataCheck(attributionRecord(job.result, place), job.result.data), [job.result]);
  const run = () =>
    job.run('Downloading daily data since 1981...', async ({ signal, progress }) => {
      const [data, global] = await Promise.all([fetchDaily(place.lat, place.lon, signal, place.dataset), loadBundled<Global>('global_temperature.json')]);
      await progress(0, 0, 'Fitting 400 bootstrap samples...');
      const x = yearlyExtremes(data, kind);
      const wanted = year ? x.years.indexOf(Number(year)) : x.values.reduce((best, v, i) => ((kind === 'cold-night' ? v < x.values[best] : v > x.values[best]) ? i : best), 0);
      if (wanted < 0) throw new Error(`There is no complete data for ${year}. Choose a year from ${x.years[0]} to ${x.years[x.years.length - 1]}.`);
      const difference = Number(cooler);
      if (!(difference >= 0.3 && difference <= 1.5)) throw new Error('Choose a cooler world of 0.3 to 1.5 °C. Beyond that, this record says nothing.');
      const event = { year: x.years[wanted], value: x.values[wanted] };
      const now = attribute(kind, x.years, x.values, global, event, { compareWith: 0, draws: 1 }).warmingNow;
      return { data, global, result: attribute(kind, x.years, x.values, global, event, { compareWith: now - difference }) };
    });
  const r = job.result?.result;
  return (
    <div className="space-y-4">
      <Intro title="Has warming changed the odds of this event?">Pick an extreme event. The app estimates how rare it is now, and how rare it would have been in a cooler world.</Intro>
      <Controls>
        <Choice label="Kind of event" value={kind} onChange={setKind} options={(Object.keys(EXTREMES) as ExtremeKind[]).map((v) => ({ value: v, label: EXTREMES[v].name }))} />
        <NumberBox label="Year" value={year} onChange={setYear} step="1" help="Empty: the most extreme year on record." />
        <NumberBox label="Cooler world, °C below now" value={cooler} onChange={setCooler} step="0.1" help="Global mean. 1.0 is about the climate of the early 1900s to 1970s." />
        <RunButton disabled={job.running} onClick={() => void run()}>Compare the odds</RunButton>
      </Controls>
      <Working job={job} />
      {r && record && (
        <ResultCard record={record}>
          <div className="grid gap-4 lg:grid-cols-2">
            <SeriesChart title={EXTREMES[r.kind].name} labels={r.years} yLabel={EXTREMES[r.kind].unit} decimals={1} series={[{ label: EXTREMES[r.kind].name, kind: 'points', color: SERIES[0], data: r.extremes, colors: r.years.map((y) => (y === r.event.year ? '#F2F2F2' : SERIES[0])) }]} height={260} />
            <SeriesChart
              title="How extreme an event of each rarity is"
              labels={r.curves.map((c) => `1 in ${Math.round(1 / c.probability)}`)}
              xLabel="Chance per year"
              yLabel={EXTREMES[r.kind].unit}
              decimals={1}
              height={260}
              series={[
                { label: "Today's climate", color: SERIES[0], data: r.curves.map((c) => c.now), band: { label: '95% range', low: r.curves.map((c) => c.nowRange[0]), high: r.curves.map((c) => c.nowRange[1]) } },
                { label: `${r.difference.toFixed(1)} °C cooler`, color: SERIES[1], data: r.curves.map((c) => c.then), dash: true },
              ]}
            />
          </div>
        </ResultCard>
      )}
    </div>
  );
};
