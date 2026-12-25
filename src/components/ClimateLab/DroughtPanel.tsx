import React, { useMemo, useState } from 'react';
import { analyzeDrought, droughtClass, DroughtIndex, DroughtResult } from '../../services/climate/drought';
import type { DailySeries } from '../../services/climate/daily';
import { banglaDrought } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { DIVERGING } from '../../theme/chart';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { cellName, DAILY_LIMIT, PanelProps, dataReference, sourceOf, useDailyJob, useResetOnPlace, withDataCheck, Working } from './shared';

const NAMES = { spi: 'SPI (rain only)', spei: 'SPEI (rain minus evaporation)' };

function toRecord(data: DailySeries, r: DroughtResult, place: PanelProps['place']): AnalysisRecord {
  const worst = r.events.length ? r.events.reduce((a, b) => (b.severity > a.severity ? b : a)) : null;
  const name = r.index.toUpperCase();
  return {
    kind: 'drought',
    title: `Drought: ${name}-${r.scale}`,
    place: cellName(place),
    findings: [
      r.latest
        ? `${name}-${r.scale} in ${r.latest.month} is ${r.latest.value.toFixed(2)} (90% range ${r.latest.range[0].toFixed(2)} to ${r.latest.range[1].toFixed(2)}): ${droughtClass(r.latest.value).toLowerCase()} for the time of year.`
        : `${name}-${r.scale} could not be computed for recent months.`,
      `${r.events.length} droughts since ${r.months[0]} reached -1 or lower.`,
      ...(worst ? [`The most severe lasted ${worst.months} months, ${worst.start} to ${worst.end}${worst.ended ? '' : ' (not over yet)'}, and reached ${worst.peak.toFixed(2)}.`] : []),
    ],
    bangla: banglaDrought(r),
    method:
      (r.index === 'spi'
        ? 'Standardized Precipitation Index: rain summed over the chosen months, fitted with a gamma distribution for each calendar month, zeros included as in Stagge et al. (2015). '
        : 'Standardized Precipitation Evapotranspiration Index: rain minus Hargreaves-Samani evapotranspiration, summed over the chosen months and fitted with a generalized logistic distribution by L-moments for each calendar month. ') +
      `Reference years ${r.reference[0]}-${r.reference[1]}. The range resamples those years 500 times. A drought starts below zero, must reach -1, and ends above zero (McKee et al. 1993).`,
    limits: [
      DAILY_LIMIT,
      'Values are cut at ±3: beyond that, a few decades of data cannot say how rare a month is.',
      ...(r.index === 'spei' ? ['Hargreaves evapotranspiration uses only temperature, latitude and season. Wind and humidity are not included.'] : []),
    ],
    references: [
      'McKee, Doesken & Kleist (1993), 8th Conf. Applied Climatology, 179-184.',
      'Stagge et al. (2015), Int. J. Climatology 35, 4027-4040.',
      ...(r.index === 'spei' ? ['Vicente-Serrano, Beguería & López-Moreno (2010), J. Climate 23, 1696-1718.', 'Hargreaves & Samani (1985), Applied Eng. Agric. 1, 96-99.'] : []),
      dataReference(place),
    ],
    table: { columns: ['Month', `${name}_${r.scale}`, 'Class'], rows: r.months.map((m, i) => [m, isFinite(r.values[i]) ? +r.values[i].toFixed(3) : null, isFinite(r.values[i]) ? droughtClass(r.values[i]) : '']) },
    ...sourceOf(data),
  };
}

export const DroughtPanel: React.FC<PanelProps> = ({ place }) => {
  const [index, setIndex] = useState<DroughtIndex>('spei');
  const [scale, setScale] = useState(3);
  const [reference, setReference] = useState('all');
  const job = useDailyJob<DroughtResult>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const result = job.result;
  const record = useMemo(() => result && withDataCheck(toRecord(result.data, result.value, place), result.data), [result]);
  const shown = result ? result.value.months.length - 1 : 0;
  return (
    <div className="space-y-4">
      <Intro title="Drought">
        How dry or wet each month is compared with the same month in other years. Zero is normal; -1 is a moderate, -1.5 a severe and -2 an extreme drought.
      </Intro>
      <Controls>
        <Choice label="Index" value={index} onChange={setIndex} options={(['spei', 'spi'] as const).map((v) => ({ value: v, label: NAMES[v] }))} />
        <Choice label="Months added up" value={scale} onChange={setScale} options={[1, 3, 6, 12, 24].map((v) => ({ value: v, label: `${v} ${v === 1 ? 'month' : 'months'}` }))} help="3: farming. 12 and more: rivers and groundwater." />
        <Choice label="Compared with" value={reference} onChange={setReference} options={[{ value: 'all', label: 'The whole record' }, { value: '1991-2020', label: '1991-2020' }, { value: '1981-2010', label: '1981-2010' }]} />
        <RunButton
          disabled={job.running}
          onClick={() => void job.start(place, (d) => analyzeDrought(d, index, scale, reference === 'all' ? undefined : (reference.split('-').map(Number) as [number, number])))}
        >
          Find droughts
        </RunButton>
      </Controls>
      <Working job={job} />
      {result && record && (
        <ResultCard record={record}>
          <SeriesChart
            title={record.title}
            labels={result.value.months}
            yLabel={`${result.value.index.toUpperCase()}-${result.value.scale}`}
            series={[{ label: 'Index: below zero is dry', kind: 'bar', color: DIVERGING[0], data: result.value.values, colors: result.value.values.map((v) => (v < 0 ? DIVERGING[2] : DIVERGING[0])) }]}
            height={300}
          />
          {result.value.events.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-ink-700">
              <table className="w-full text-left text-xs tabular-nums text-silver-100">
                <thead className="bg-ink-800 text-silver-300"><tr>{['Worst droughts', 'Months', 'Lowest value', 'Severity'].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
                <tbody>
                  {[...result.value.events].sort((a, b) => b.severity - a.severity).slice(0, 8).map((e) => (
                    <tr key={e.start} className="border-t border-ink-700">
                      <td className="px-3 py-1.5">{e.start} to {e.ended ? e.end : `${result.value.months[shown]} (still going)`}</td>
                      <td className="px-3 py-1.5">{e.months}</td>
                      <td className="px-3 py-1.5">{e.peak.toFixed(2)}</td>
                      <td className="px-3 py-1.5">{e.severity.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ResultCard>
      )}
    </div>
  );
};
