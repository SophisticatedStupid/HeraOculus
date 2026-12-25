import React, { useMemo, useState } from 'react';
import { etccdi, EtccdiResult, findSpells, IndexRow, SpellOptions, SpellResult } from '../../services/climate/extremes';
import { formatP } from '../../services/climate/trend';
import type { DailySeries } from '../../services/climate/daily';
import { banglaExtremes, banglaSpells } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { DIVERGING, SERIES } from '../../theme/chart';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { cellName, DAILY_LIMIT, PanelProps, dataReference, signed, sourceOf, TREND_REFERENCE, TrendTable, useDailyJob, useResetOnPlace, withDataCheck, Working } from './shared';

const BASES = [{ value: '1991-2020', label: '1991-2020 (current normal)' }, { value: '1981-2010', label: '1981-2010' }];
const parseBase = (v: string) => v.split('-').map(Number) as [number, number];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const sentence = (r: IndexRow) =>
  `${r.name}: ${signed(r.trend!.perDecade)} ${r.unit} per decade (95% range ${signed(r.trend!.range[0])} to ${signed(r.trend!.range[1])}, corrected p ${r.trend!.pAdjusted < 0.001 ? '' : '= '}${formatP(r.trend!.pAdjusted)}).`;

const columnOf = (r: IndexRow) => `${r.id} (${r.unit})`;

const yearlyTable = (years: number[], rows: IndexRow[]): AnalysisRecord['table'] => ({
  columns: ['Year', ...rows.map(columnOf)],
  // Enough digits for the exported notebook to find the same ties and slopes.
  rows: years.map((y, i) => [y, ...rows.map((r) => (isFinite(r.values[i]) ? +r.values[i].toPrecision(9) : null))]),
});

const yearlyChecks = (rows: IndexRow[]): AnalysisRecord['checks'] =>
  rows.flatMap((r) => (r.trend ? [{ column: columnOf(r), method: 'yearly' as const, perDecade: r.trend.perDecade, low: r.trend.range[0], high: r.trend.range[1], p: r.trend.p }] : []));

function spellRecord(data: DailySeries, r: SpellResult, place: PanelProps['place']): AnalysisRecord {
  const { kind, base, percentile, minDays, seasonOnly } = r.options;
  const name = kind === 'heat' ? 'heatwave' : 'cold spell';
  const worst = r.spells.length ? r.spells.reduce((a, b) => (b.days * b.excess > a.days * a.excess ? b : a)) : null;
  const clear = r.rows.filter((x) => x.trend && x.trend.pAdjusted < 0.05);
  return {
    kind: kind === 'heat' ? 'heatwaves' : 'cold-spells',
    title: kind === 'heat' ? 'Heatwaves' : 'Cold spells',
    place: cellName(place),
    findings: [
      `${r.spells.length} ${name}s since ${data.dates[0].slice(0, 4)}.`,
      ...(worst ? [`The strongest ran from ${worst.start} to ${worst.end} (${worst.days} days), with a ${kind === 'heat' ? 'highest maximum' : 'lowest minimum'} of ${worst.peak.toFixed(1)} °C.`] : []),
      ...(clear.length ? clear.map(sentence) : ['None of the four yearly measures has a clear trend after correction.']),
    ],
    bangla: banglaSpells(r, data.dates[0].slice(0, 4)),
    method:
      `A ${name} is ${minDays} or more days in a row with the daily ${kind === 'heat' ? 'maximum above' : 'minimum below'} the ${kind === 'heat' ? percentile : 100 - percentile}th percentile of that time of year ` +
      `(15-day window, ${base[0]}-${base[1]})${seasonOnly ? `, counted from ${MONTHS[r.months[0] - 1]} to ${MONTHS[r.months[4] - 1]}, the ${kind === 'heat' ? 'warmest' : 'coldest'} five months here` : ', counted all year'}. ` +
      'A spell belongs to the year in which it starts.',
    limits: [DAILY_LIMIT, 'This is a definition by rarity, not by danger to health: humidity and warm nights matter too. National weather services use their own thresholds.'],
    references: ['Perkins & Alexander (2013), J. Climate 26, 4500-4517.', TREND_REFERENCE, dataReference(place)],
    checks: yearlyChecks(r.rows),
    table: yearlyTable(r.years, r.rows),
    ...sourceOf(data),
  };
}

const YearChart: React.FC<{ years: number[]; row: IndexRow; color: string }> = ({ years, row, color }) => {
  const line = row.trend && (() => {
    const at = row.values.flatMap((v, i) => (isFinite(v) ? [i] : []));
    const residuals = at.map((i) => row.values[i] - (row.trend!.perDecade / 10) * i).sort((a, b) => a - b);
    const start = residuals[Math.floor(residuals.length / 2)];
    return years.map((_, i) => start + (row.trend!.perDecade / 10) * i);
  })();
  return (
    <SeriesChart
      title={row.name}
      labels={years}
      yLabel={row.unit}
      series={[
        { label: row.name, kind: 'bar', color, data: row.values },
        ...(line ? [{ label: 'Trend', color: '#F2F2F2', data: line, dash: row.trend!.pAdjusted >= 0.05 }] : []),
      ]}
    />
  );
};

export const SpellsPanel: React.FC<PanelProps> = ({ place }) => {
  const [kind, setKind] = useState<'heat' | 'cold'>('heat');
  const [percentile, setPercentile] = useState(90);
  const [minDays, setMinDays] = useState(3);
  const [season, setSeason] = useState('season');
  const [base, setBase] = useState(BASES[0].value);
  const [shown, setShown] = useState('days');
  const job = useDailyJob<SpellResult>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const result = job.result;
  const record = useMemo(() => result && withDataCheck(spellRecord(result.data, result.value, place), result.data), [result]);
  const row = result?.value.rows.find((r) => r.id === shown);
  const options: SpellOptions = { kind, base: parseBase(base), percentile, minDays, seasonOnly: season === 'season' };
  return (
    <div className="space-y-4">
      <Intro title="Heatwaves and cold spells">Finds every run of unusually hot or cold days since 1981, and tests whether they are becoming more common, longer or stronger.</Intro>
      <Controls>
        <Choice label="Look for" value={kind} onChange={setKind} options={[{ value: 'heat', label: 'Heatwaves' }, { value: 'cold', label: 'Cold spells' }]} />
        <Choice label="How unusual a day must be" value={percentile} onChange={setPercentile} options={[{ value: 90, label: 'Most extreme 10%' }, { value: 95, label: 'Most extreme 5%' }, { value: 98, label: 'Most extreme 2%' }]} />
        <Choice label="Days in a row" value={minDays} onChange={setMinDays} options={[2, 3, 5, 6].map((v) => ({ value: v, label: `${v} or more` }))} />
        <Choice label="Time of year" value={season} onChange={setSeason} options={[{ value: 'season', label: kind === 'heat' ? 'Five warmest months' : 'Five coldest months' }, { value: 'year', label: 'All year' }]} />
        <Choice label="Compared with" value={base} onChange={setBase} options={BASES} />
        <RunButton disabled={job.running} onClick={() => void job.start(place, (d) => findSpells(d, options))}>Find {kind === 'heat' ? 'heatwaves' : 'cold spells'}</RunButton>
      </Controls>
      <Working job={job} />
      {result && record && (
        <ResultCard record={record}>
          {row && <YearChart years={result.value.years} row={row} color={result.value.options.kind === 'heat' ? DIVERGING[2] : DIVERGING[0]} />}
          <TrendTable rows={result.value.rows} selected={shown} onSelect={setShown} />
          <div className="overflow-x-auto rounded-xl border border-ink-700">
            <table className="w-full text-left text-xs tabular-nums text-silver-100">
              <thead className="bg-ink-800 text-silver-300"><tr>{['Strongest events', 'Days', 'Peak', 'Mean distance beyond the threshold'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
              <tbody>
                {[...result.value.spells].sort((a, b) => b.days * b.excess - a.days * a.excess).slice(0, 8).map((s) => (
                  <tr key={s.start} className="border-t border-ink-700">
                    <td className="px-3 py-1.5">{s.start} to {s.end}</td><td className="px-3 py-1.5">{s.days}</td><td className="px-3 py-1.5">{s.peak.toFixed(1)} °C</td><td className="px-3 py-1.5">{s.excess.toFixed(1)} °C</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ResultCard>
      )}
    </div>
  );
};

function etccdiRecord(data: DailySeries, r: EtccdiResult, place: PanelProps['place']): AnalysisRecord {
  const clear = r.rows.filter((x) => x.trend && x.trend.pAdjusted < 0.05);
  return {
    kind: 'climate-extremes',
    title: 'Climate extremes indices (ETCCDI)',
    place: cellName(place),
    findings: [
      `${clear.length} of ${r.rows.filter((x) => x.trend).length} indices have a clear trend over ${r.years[0]}-${r.years[r.years.length - 1]}, after correcting for testing all of them.`,
      ...clear.slice(0, 8).map(sentence),
    ],
    bangla: banglaExtremes(r.rows, r.years[0], r.years[r.years.length - 1]),
    method:
      `The 27 indices of the Expert Team on Climate Change Detection and Indices, per calendar year, reference period ${r.base[0]}-${r.base[1]}. ` +
      'Percentile thresholds use a 5-day window; inside the reference period each year is compared with the other years only (Zhang et al. 2005), so no false jump appears where the period ends.',
    limits: [DAILY_LIMIT, 'Counts such as frost days stay at zero in warm places and then have no trend.'],
    references: ['Zhang et al. (2011), WIREs Climate Change 2, 851-870.', 'Zhang et al. (2005), J. Climate 18, 1641-1651.', TREND_REFERENCE, dataReference(place)],
    checks: yearlyChecks(r.rows),
    table: yearlyTable(r.years, r.rows),
    ...sourceOf(data),
  };
}

export const EtccdiPanel: React.FC<PanelProps> = ({ place }) => {
  const [base, setBase] = useState(BASES[0].value);
  const [shown, setShown] = useState('TX90p');
  const job = useDailyJob<EtccdiResult>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const result = job.result;
  const record = useMemo(() => result && withDataCheck(etccdiRecord(result.data, result.value, place), result.data), [result]);
  const row = result?.value.rows.find((r) => r.id === shown);
  return (
    <div className="space-y-4">
      <Intro title="Climate extremes indices">The 27 internationally agreed indices of hot, cold, wet and dry extremes, used in IPCC reports, with a trend for each.</Intro>
      <Controls>
        <Choice label="Reference period" value={base} onChange={setBase} options={BASES} />
        <RunButton disabled={job.running} onClick={() => void job.start(place, (d, c) => etccdi(d, parseBase(base), c.progress))}>Compute all 27</RunButton>
      </Controls>
      <Working job={job} />
      {result && record && (
        <ResultCard record={record}>
          {row && <YearChart years={result.value.years} row={row} color={SERIES[1]} />}
          <TrendTable rows={result.value.rows} selected={shown} onSelect={setShown} />
        </ResultCard>
      )}
    </div>
  );
};
