import React, { useMemo, useState } from 'react';
import { CycleId, CycleResult, CYCLES, linkToCycles, loadCycles, MAX_LAG, SeasonId, SEASONS } from '../../services/climate/cycles';
import { CompoundResult, hotDryMonths } from '../../services/climate/compound';
import { DailySeries, toMonthly } from '../../services/climate/daily';
import { formatP } from '../../services/climate/trend';
import { banglaCompound, banglaCycles } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { DIVERGING, diverging, SERIES } from '../../theme/chart';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { cellName, DAILY_LIMIT, PanelProps, dataReference, signed, sourceOf, TREND_REFERENCE, useDailyJob, useResetOnPlace, withDataCheck, Working } from './shared';

type Target = 'rain' | 'tmean';
const TARGETS: Record<Target, { name: string; unit: string }> = {
  rain: { name: 'Rain', unit: 'mm per month' },
  tmean: { name: 'Mean temperature', unit: '°C' },
};

interface CycleValue { target: Target; result: CycleResult; cyclesFrom: string }

function cycleRecord(data: DailySeries, { target, result: r, cyclesFrom }: CycleValue, place: PanelProps['place']): AnalysisRecord {
  const best = r.strongest!;
  const { name, unit } = TARGETS[target];
  const clear = r.links.filter((l) => l.pAdjusted < 0.05);
  const season = SEASONS[r.season].name;
  return {
    kind: 'climate-cycles',
    title: `${name} in ${season} and climate cycles`,
    place: cellName(place),
    findings: clear.length
      ? [
          `Strongest link: ${CYCLES[best.cycle].name}${best.lag ? `, ${best.lag} months earlier` : ', in the same months'}: correlation ${signed(best.r)} (95% range ${signed(best.range[0])} to ${signed(best.range[1])}, corrected p ${best.pAdjusted < 0.001 ? '' : '= '}${formatP(best.pAdjusted)}).`,
          `When the cycle is in its upper third, ${name.toLowerCase()} averages ${r.phases[2].mean.toFixed(1)} ${unit}; in its lower third, ${r.phases[0].mean.toFixed(1)} ${unit}.`,
          `${clear.length} of ${r.links.length} combinations of cycle and lag remain clear after correcting for trying all of them.`,
        ]
      : [`No clear link was found among ${r.links.length} combinations of cycle and lag. The best one (${CYCLES[best.cycle].name}, ${best.lag} months) could easily be luck: corrected p = ${formatP(best.pAdjusted)}.`],
    bangla: banglaCycles(name, r, CYCLES[best.cycle].name),
    method:
      `Three-month mean for ${season} in each year against the three-month mean of each cycle 0 to ${MAX_LAG} months earlier. Both are detrended first, so shared warming does not count as a link. ` +
      'Pearson correlation; the p-value uses the number of independent years left after persistence (Bretherton et al. 1999); Benjamini-Hochberg correction over every cycle and lag.',
    limits: ['A correlation is not a cause. Cycles are related to each other, so several can show the same signal.', DAILY_LIMIT],
    references: ['Bretherton et al. (1999), J. Climate 12, 1990-2009.', 'Saji et al. (1999), Nature 401, 360-363 (Indian Ocean Dipole).', `Cycle indices computed by HeraOculus from ${cyclesFrom}.`, dataReference(place)],
    table: { columns: ['Cycle', 'Months_earlier', 'Correlation', 'Low_95', 'High_95', 'p', 'p_corrected', 'Years'], rows: r.links.map((l) => [CYCLES[l.cycle].name, l.lag, +l.r.toFixed(3), +l.range[0].toFixed(3), +l.range[1].toFixed(3), +l.p.toPrecision(3), +l.pAdjusted.toPrecision(3), l.n]) },
    ...sourceOf(data),
  };
}

export const CyclesPanel: React.FC<PanelProps> = ({ place }) => {
  const [target, setTarget] = useState<Target>('rain');
  const [season, setSeason] = useState<SeasonId>('JJA');
  const job = useDailyJob<CycleValue>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const result = job.result;
  const record = useMemo(() => result && withDataCheck(cycleRecord(result.data, result.value, place), result.data), [result]);
  const run = () =>
    job.start(place, async (d) => {
      const cycles = await loadCycles();
      const monthly = toMonthly(d.dates, d[target], 'mean');
      const values = target === 'rain' ? monthly.values.map((v) => v * 30.44) : monthly.values;
      return { target, result: linkToCycles(monthly.months, values, cycles, season), cyclesFrom: `${cycles.source}, downloaded ${cycles.downloadedAt.slice(0, 10)}` };
    });
  const r = result?.value.result;
  return (
    <div className="space-y-4">
      <Intro title="El Niño and other climate cycles">Tests whether the weather here follows large climate cycles, and how many months ahead they give a warning.</Intro>
      <Controls>
        <Choice label="Weather" value={target} onChange={setTarget} options={(Object.keys(TARGETS) as Target[]).map((v) => ({ value: v, label: TARGETS[v].name }))} />
        <Choice label="Season" value={season} onChange={setSeason} options={(Object.keys(SEASONS) as SeasonId[]).map((v) => ({ value: v, label: SEASONS[v].name }))} />
        <RunButton disabled={job.running} onClick={() => void run()}>Look for links</RunButton>
      </Controls>
      <Working job={job} />
      {r && record && (
        <ResultCard record={record}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-separate border-spacing-0.5 text-center text-xs tabular-nums" aria-label="Correlation by cycle and lag">
              <thead className="text-silver-300">
                <tr><th className="text-left font-medium">Months the cycle comes first</th>{Array.from({ length: MAX_LAG + 1 }, (_, i) => <th key={i} className="font-medium">{i}</th>)}</tr>
              </thead>
              <tbody>
                {(Object.keys(CYCLES) as CycleId[]).map((id) => (
                  <tr key={id}>
                    <th className="pr-2 text-left font-medium text-silver-300" title={CYCLES[id].about}>{CYCLES[id].name}</th>
                    {r.links.filter((l) => l.cycle === id).map((l) => (
                      <td key={l.lag} className="rounded px-1 py-2 text-silver-100" style={{ background: diverging(l.r / 0.8) }} title={`95% range ${signed(l.range[0])} to ${signed(l.range[1])}, corrected p ${formatP(l.pAdjusted)}`}>
                        {signed(l.r)}{l.pAdjusted < 0.05 ? '*' : ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-xs text-silver-500">* still clear after correcting for all {r.links.length} tests. Red: rises with the cycle. Blue: falls.</p>
          </div>
          <SeriesChart
            title="Mean by phase of the strongest cycle"
            labels={r.phases.map((p) => `${p.label} (${p.n} years)`)}
            yLabel={TARGETS[result!.value.target].unit}
            decimals={1}
            height={220}
            series={[{ label: 'Mean', kind: 'points', color: SERIES[0], data: r.phases.map((p) => p.mean), band: { label: '95% range', low: r.phases.map((p) => p.range[0]), high: r.phases.map((p) => p.range[1]) } }]}
          />
        </ResultCard>
      )}
    </div>
  );
};

function compoundRecord(data: DailySeries, r: CompoundResult, place: PanelProps['place']): AnalysisRecord {
  const { dependence: d, trend: t } = r;
  const together = d.range[0] > 1 ? 'more often than chance' : d.range[1] < 1 ? 'less often than chance' : 'about as often as chance would give';
  return {
    kind: 'compound-events',
    title: 'Hot and dry at the same time',
    place: cellName(place),
    findings: [
      `Hot and dry months coincide ${together}: ${d.ratio.toFixed(2)} times the expected number (95% range ${d.range[0].toFixed(2)} to ${d.range[1].toFixed(2)}), with trends removed.`,
      `Hot and dry months: ${r.first.count} in ${r.first.label}, ${r.second.count} in ${r.second.label}.`,
      t
        ? `Change: ${signed(t.perDecade)} months a year per decade (95% range ${signed(t.range[0])} to ${signed(t.range[1])}, p ${t.p < 0.001 ? '' : '= '}${formatP(t.p)}).`
        : 'Too few years for a trend.',
    ],
    bangla: banglaCompound(r),
    method:
      `A month is hot when its mean daily maximum is among the highest ${r.percent}% for that calendar month, and dry when its rain is among the lowest ${r.percent}%. ` +
      'The ratio compares months that are both with the number expected if heat and dryness were unrelated (Zscheischler & Seneviratne 2017); it uses detrended data and resamples whole years 1,000 times.',
    limits: ['Counts per year are small, so their trend is uncertain. Warming alone raises the count, because more months become hot.', DAILY_LIMIT],
    references: ['Zscheischler & Seneviratne (2017), Science Advances 3, e1700263.', TREND_REFERENCE, dataReference(place)],
    checks: t ? [{ column: 'Hot_and_dry_months', method: 'yearly', perDecade: t.perDecade, low: t.range[0], high: t.range[1], p: t.p }] : undefined,
    table: { columns: ['Year', 'Hot_and_dry_months'], rows: r.years.map((y, i) => [y, r.perYear[i]]) },
    ...sourceOf(data),
  };
}

export const CompoundPanel: React.FC<PanelProps> = ({ place }) => {
  const [percent, setPercent] = useState(20);
  const job = useDailyJob<CompoundResult>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const result = job.result;
  const record = useMemo(() => result && withDataCheck(compoundRecord(result.data, result.value, place), result.data), [result]);
  return (
    <div className="space-y-4">
      <Intro title="Hot and dry at once">Heat and drought together do far more harm than either alone. This checks how often they coincide and whether that is changing.</Intro>
      <Controls>
        <Choice label="How unusual a month must be" value={percent} onChange={setPercent} options={[{ value: 10, label: 'Most extreme 10%' }, { value: 20, label: 'Most extreme 20%' }, { value: 30, label: 'Most extreme 30%' }]} help="Applied to heat and to dryness." />
        <RunButton disabled={job.running} onClick={() => void job.start(place, (d) => hotDryMonths(d, percent))}>Find hot and dry months</RunButton>
      </Controls>
      <Working job={job} />
      {result && record && (
        <ResultCard record={record}>
          <SeriesChart title="Hot and dry months per year" labels={result.value.years} yLabel="months" decimals={0} series={[{ label: 'Hot and dry months', kind: 'bar', color: DIVERGING[2], data: result.value.perYear }]} height={240} />
          <p className="text-xs text-silver-300">Latest hot and dry months: {result.value.events.slice(-12).reverse().join(', ') || 'none'}</p>
        </ResultCard>
      )}
    </div>
  );
};
