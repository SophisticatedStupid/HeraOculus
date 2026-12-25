import React, { useState } from 'react';
import { ArrowRight, Info } from 'lucide-react';
import { useJob } from '../../hooks/useJob';
import { Analysis, GASES, GasId, Level, NO_GAS_DATA, analyseGas, readGas, readHeights } from '../../services/atmosphere';
import type { AnalysisRecord } from '../../services/results';
import type { Phase2SeriesHandoff } from '../../services/phase2Api';
import { SERIES } from '../../theme/chart';
import { TrendTable } from '../ClimateLab/shared';
import { Choice, Controls, Intro, NumberBox, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';

function position(lat: string, lon: string): [number, number] {
  const [a, b] = [lat, lon].map((v) => (v.trim() === '' ? NaN : Number(v)));
  if (!(Math.abs(a) <= 90) || !(Math.abs(b) <= 180)) throw new Error('Please enter a latitude from -90 to 90 and a longitude from -180 to 180.');
  return [a, b];
}

const FROM = [0, 2005, 2010, 2015].map((value) => ({ value, label: value ? String(value) : 'The start of the record' }));

export const TraceGasPanel: React.FC<{ onSendSeries: (series: Phase2SeriesHandoff) => void }> = ({ onSendSeries }) => {
  const [gas, setGas] = useState<GasId>('NO2');
  const [lat, setLat] = useState('31.2');
  const [lon, setLon] = useState('121.5');
  const [from, setFrom] = useState(0);
  const job = useJob<Analysis & { gas: GasId }>();
  const result = job.result;
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    job.cancel();
    job.setResult(null);
    set(v);
  };

  const run = () => job.run('Reading the record', async ({ signal, progress }) => {
    const [a, b] = position(lat, lon);
    const chosen = gas as Exclude<GasId, 'SO2'>;
    const data = await readGas(chosen, a, b, signal, (done, total) => void progress(done, total, 'Reading one map for each month').catch(() => undefined));
    return { ...analyseGas(chosen, a, b, data, from), gas };
  });

  const yearOf = result && new Map(result.yearly.years.map((y, i) => [y, result.yearly.values[i]]));
  return (
    <div className="space-y-4">
      <Intro title="Gases in the air">Monthly satellite records of one place, and whether they rise or fall. All values are measured; where NASA has none, the page says so.</Intro>
      <Controls>
        <Choice label="Gas" value={gas} options={(Object.keys(GASES) as GasId[]).map((value) => ({ value, label: GASES[value].label }))} onChange={change(setGas)} />
        <NumberBox label="Latitude" value={lat} onChange={change(setLat)} />
        <NumberBox label="Longitude" value={lon} onChange={change(setLon)} />
        <Choice label="From" value={from} options={FROM} onChange={change(setFrom)} />
        {!NO_GAS_DATA[gas] && <RunButton onClick={() => void run()} disabled={job.running}>Show the record</RunButton>}
      </Controls>
      {NO_GAS_DATA[gas] && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-ink-700 bg-ink-900 p-4 text-sm leading-relaxed text-silver-300">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" aria-hidden />
          <div><strong className="block text-silver-100">No data for this gas</strong>{NO_GAS_DATA[gas]}</div>
        </div>
      )}
      <JobStatus job={job} />
      {result && yearOf && (
        <ResultCard record={result.record}>
          <SeriesChart
            title={result.record.title}
            labels={result.months.map((m) => m.date)}
            yLabel={GASES[result.gas].unit}
            series={[
              { label: 'Month', data: result.months.map((m) => m.value), color: SERIES[1] },
              { label: 'Yearly mean', data: result.months.map((m) => (m.date.endsWith('-07') ? yearOf.get(Number(m.date.slice(0, 4))) ?? null : null)), color: SERIES[0], kind: 'points' },
            ]}
          />
          <button
            type="button"
            onClick={() => onSendSeries({
              title: GASES[result.gas].name, unit: GASES[result.gas].unit, regionName: result.record.place,
              dates: result.months.map((m) => m.date), values: result.months.map((m) => m.value), provenanceTier: 'satellite_observation',
            })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800"
          >
            Send to forecasting <ArrowRight className="h-3.5 w-3.5 text-gold-400" aria-hidden />
          </button>
        </ResultCard>
      )}
    </div>
  );
};

export const HeightsPanel: React.FC = () => {
  const [lat, setLat] = useState('0');
  const [lon, setLon] = useState('-60');
  const [selected, setSelected] = useState('upper');
  const job = useJob<{ levels: Level[]; record: AnalysisRecord }>();
  const change = (set: (v: string) => void) => (v: string) => {
    job.cancel();
    job.setResult(null);
    set(v);
  };
  const run = () => job.run('Reading the record', async ({ signal, progress }) => {
    const [a, b] = position(lat, lon);
    return readHeights(a, b, signal, (done, total) => void progress(done, total, 'Reading one map for each month since 1981').catch(() => undefined));
  });
  const shown = job.result?.levels.find((l) => l.id === selected);
  return (
    <div className="space-y-4">
      <Intro title="Temperature by height">
        How the air at the ground and about 10 km up have warmed or cooled since 1981. The first visit to a place reads some 550 small maps, which takes a minute or so.
      </Intro>
      <Controls>
        <NumberBox label="Latitude" value={lat} onChange={change(setLat)} />
        <NumberBox label="Longitude" value={lon} onChange={change(setLon)} />
        <RunButton onClick={() => void run()} disabled={job.running}>Compare the heights</RunButton>
      </Controls>
      <JobStatus job={job} />
      {job.result && shown && (
        <ResultCard record={job.result.record}>
          <TrendTable rows={job.result.levels} selected={selected} onSelect={setSelected} />
          <SeriesChart title={`${shown.name}, yearly mean temperature`} labels={shown.years} yLabel="°C" series={[{ label: shown.name, data: shown.values, color: SERIES[1] }]} />
        </ResultCard>
      )}
    </div>
  );
};
