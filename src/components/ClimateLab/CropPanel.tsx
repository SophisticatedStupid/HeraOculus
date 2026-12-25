import React, { useMemo, useState } from 'react';
import { useJob } from '../../hooks/useJob';
import { banglaCrops } from '../../services/bangla';
import { cerealYieldUrl, cropModel, CropResult, parseWorldBank, parseYields, seasonWeather, YearValue } from '../../services/climate/crops';
import { powerConnector } from '../../services/connectors';
import { fetchCountryCells, meanOfCells } from '../../services/connectors/powerCountry';
import { downloadJson } from '../../services/downloads';
import type { AnalysisRecord } from '../../services/results';
import { SERIES } from '../../theme/chart';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { cellName, PanelProps, POWER_REFERENCE, signed, useResetOnPlace, Working } from './shared';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((label, i) => ({ value: i + 1, label }));
const percent = (v: number) => `${Math.round(100 * v)}%`;

interface Run {
  r: CropResult;
  crop: string;
  place: string;
  season: string;
  source: string;
  dataVersion?: string;
  downloadedAt?: string;
}

export function cropRecord({ r, crop, place, season, source, dataVersion, downloadedAt }: Run): AnalysisRecord {
  const effect = (e: CropResult['warming']) => `${signed(e.percent, 1)}% (95% range ${signed(e.range[0], 1)}% to ${signed(e.range[1], 1)}%${e.range[0] <= 0 && e.range[1] >= 0 ? ', so not clear' : ''})`;
  return {
    kind: 'crop-yield',
    title: `Crop yield: ${crop}`,
    place,
    findings: [
      r.verdict === 'helps'
        ? `Knowing the weather of the season makes the prediction better: the typical error falls by ${percent(r.gain)} (95% range ${percent(r.gainRange[0])} to ${percent(r.gainRange[1])}), from ${r.simpleError.toFixed(2)} to ${r.error.toFixed(2)} t/ha, over ${r.tested} years it had not seen.`
        : r.verdict === 'worse'
          ? `Weather makes the prediction worse than the simple guess (typical error ${r.error.toFixed(2)} against ${r.simpleError.toFixed(2)} t/ha over ${r.tested} unseen years). Do not use this model here.`
          : `Weather does not clearly improve the prediction: typical error ${r.error.toFixed(2)} t/ha with weather, ${r.simpleError.toFixed(2)} with the simple guess, over ${r.tested} unseen years.`,
      `A season 1 °C warmer goes with a yield change of ${effect(r.warming)}; 10% more rain with ${effect(r.wetter)}.`,
      ...(r.next ? [`Prediction for ${r.next.year}: ${r.next.value.toFixed(2)} t/ha (90% range ${r.next.low.toFixed(2)} to ${r.next.high.toFixed(2)})${r.verdict === 'helps' ? '' : ', from the simple guess, because the weather model did not prove itself'}.`] : []),
    ],
    bangla: banglaCrops(r),
    method:
      `Least squares on changes from one year to the next (Lobell & Field 2007): change in yield against change in the mean temperature and total rain of the season (${season}). Each tested year is predicted from earlier years only, starting with 15. ` +
      'The simple guess is last year\'s yield plus the usual yearly change. Ranges come from redrawing blocks of three years 2,000 times.',
    limits: [
      'The link is statistical. Irrigation, fertilizer, pests, floods, prices and policy also move yields and are not in the model.',
      'It covers the usual range of weather. A season far outside it can hurt a crop much more than the model says.',
      'One season for a whole country or for all cereals together hides differences between crops and regions. A table for one crop and one district usually says more.',
    ],
    references: ['Lobell & Field (2007), Environ. Res. Lett. 2, 014002 (method).', 'World Bank, World Development Indicators, AG.YLD.CREL.KG, from FAO (CC BY 4.0), where that source is chosen.', POWER_REFERENCE],
    table: {
      columns: ['Year', 'Yield_t_per_ha', 'Season_temperature_C', 'Season_rain_mm', 'Predicted_with_weather', 'Simple_guess'],
      rows: r.rows.map((v) => [v.year, +v.yield.toFixed(4), ...[v.temperature, v.rain, v.predicted, v.simple].map((x) => (x === null ? null : +x.toFixed(3)))]),
    },
    source, dataVersion, downloadedAt,
  };
}

export const CropPanel: React.FC<PanelProps> = ({ place }) => {
  const isCountry = Boolean(place.area && !place.area.id.includes('.') && !place.area.boundarySource);
  const [origin, setOrigin] = useState<'bank' | 'own'>(isCountry ? 'bank' : 'own');
  const [text, setText] = useState('');
  const [crop, setCrop] = useState('');
  const [from, setFrom] = useState(place.lat >= 0 ? 5 : 11);
  const [to, setTo] = useState(place.lat >= 0 ? 10 : 4);
  const job = useJob<Run>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); if (!isCountry) setOrigin('own'); });
  const record = useMemo(() => job.result && cropRecord(job.result), [job.result]);
  const useBank = origin === 'bank' && isCountry;

  const run = () => job.run('Reading the yields...', async ({ signal, progress }) => {
    let yields: YearValue[];
    let source: string;
    let dataVersion: string | undefined;
    if (useBank) {
      const answer = await downloadJson<unknown>(cerealYieldUrl(place.area!.id), { signal, maxAgeDays: 30 });
      const parsed = parseWorldBank(answer.data);
      yields = parsed.yields;
      source = 'World Bank cereal yield (AG.YLD.CREL.KG, from FAO); weather: NASA POWER';
      dataVersion = `World Bank update ${parsed.updated}`;
    } else {
      yields = parseYields(text);
      source = 'Yields supplied by the user; weather: NASA POWER';
    }
    const months = async (variable: 'temp_air' | 'precip') => {
      if (place.area) {
        const grid = await fetchCountryCells(place.area, variable, { startYear: 1981, signal, onProgress: (d, t) => void progress(d, t, `Downloading ${variable === 'precip' ? 'rain' : 'temperature'}...`).catch(() => {}) });
        return { rows: meanOfCells(grid), version: grid.dataVersion, at: grid.downloadedAt };
      }
      const point = await powerConnector.fetchTimeSeries({ lat: place.lat, lon: place.lon, variableId: variable, startYear: 1981, signal });
      if (point.points.length === 0) throw new Error(point.statusMessage || 'NASA POWER gave no data for this place.');
      return { rows: point.points.map((p) => ({ date: p.date, value: p.raw })), version: point.dataVersion, at: point.downloadedAt };
    };
    const temperature = await months('temp_air');
    const rain = await months('precip');
    await progress(0, 0, 'Testing the model...');
    return {
      r: cropModel(yields, seasonWeather(temperature.rows, rain.rows, from, to)),
      crop: useBank ? 'all cereals together' : crop.trim() || 'your table',
      place: place.area ? place.name : cellName(place),
      season: `${MONTHS[from - 1].label} to ${MONTHS[to - 1].label}`,
      source, dataVersion: [dataVersion, temperature.version].filter(Boolean).join('; ') || undefined, downloadedAt: temperature.at,
    };
  });

  const r = job.result?.r;
  const shown = r?.rows.filter((v) => v.year >= 1981) ?? [];
  const next = r?.next;
  return (
    <div className="space-y-4">
      <Intro title="Crop yield and weather">Tests how much the weather of the growing season tells about the harvest, and predicts the next one only as well as the test allows.</Intro>
      <Controls>
        <Choice label="Yields" value={useBank ? 'bank' : 'own'} onChange={setOrigin} options={[...(isCountry ? [{ value: 'bank' as const, label: 'World Bank: all cereals' }] : []), { value: 'own', label: 'My own table' }]} help={isCountry ? undefined : 'For World Bank yields choose a whole country on the map.'} />
        <Choice label="Season starts" value={from} onChange={setFrom} options={MONTHS} help="Use the crop calendar of your place." />
        <Choice label="Season ends" value={to} onChange={setTo} options={MONTHS} />
        <RunButton disabled={job.running || (!useBank && !text.trim())} onClick={() => void run()}>Test and predict</RunButton>
      </Controls>
      {!useBank && (
        <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
          <label className="space-y-1 text-xs font-medium text-silver-300">
            <span>Name of the crop</span>
            <input value={crop} onChange={(e) => setCrop(e.target.value)} maxLength={60} placeholder="Aman rice" className="w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-silver-100" />
          </label>
          <label className="space-y-1 text-xs font-medium text-silver-300">
            <span>Year and yield in tonnes per hectare, one year per line (at least 24 years since 1981)</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} spellCheck={false} placeholder={'1990, 2.52\n1991, 2.61'} className="w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-sm text-silver-100" />
          </label>
        </div>
      )}
      <Working job={job} />
      {r && record && (
        <ResultCard record={record}>
          <SeriesChart
            title={record.title}
            labels={[...shown.map((v) => v.year), ...(next ? [next.year] : [])]}
            yLabel="Yield (t/ha)"
            series={[
              { label: 'Harvested', data: [...shown.map((v) => v.yield), ...(next ? [null] : [])], color: SERIES[0] },
              { label: 'Predicted from earlier years and the weather', data: [...shown.map((v) => v.predicted), ...(next ? [r.verdict === 'helps' ? next.value : null] : [])], color: SERIES[1], dash: true },
            ]}
          />
        </ResultCard>
      )}
    </div>
  );
};
