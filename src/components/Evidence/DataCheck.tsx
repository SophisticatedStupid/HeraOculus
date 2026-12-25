import React, { useEffect, useMemo, useState } from 'react';
import type { Explorer } from '../../hooks/useExplorer';
import { useJob } from '../../hooks/useJob';
import { DAILY_DATASETS, DailyDataset, DailySeries, fetchDaily } from '../../services/climate/daily';
import { Agreement, compareDatasets, fetchDatasets, Verdict } from '../../services/climate/datasets';
import { compareWithGrid, Comparison, Element, ELEMENTS, fetchStation, nearestStations, Station } from '../../services/climate/stations';
import { formatP, YearlyTrend } from '../../services/climate/trend';
import { banglaAgreement, banglaStation } from '../../services/bangla';
import type { AnalysisRecord } from '../../services/results';
import { SERIES } from '../../theme/chart';
import { ERA5_REFERENCE, Place, placeOf, POWER_REFERENCE, signed, TREND_REFERENCE, useResetOnPlace } from '../ClimateLab/shared';
import { PlaceBar } from '../ClimateLab/ClimateLab';
import { Choice, Controls, Intro, RunButton } from '../ui/controls';
import { JobStatus } from '../ui/JobStatus';
import { ResultCard } from '../ui/ResultCard';
import { SeriesChart } from '../ui/SeriesChart';
import { Tabs } from '../ui/Tabs';

const GHCN_REFERENCE = 'GHCN-Daily: Menne et al. (2012), J. Atmos. Oceanic Technol. 29, 897-910, doi:10.1175/JTECH-D-11-00103.1.';
const stationLabel = (s: Station) => `${s.name}, ${Math.round(s.distance)} km away${s.elevation === null ? '' : `, ${s.elevation} m high`}`;
const trendText = (t: YearlyTrend | null, unit: string) => (t ? `${signed(t.perDecade)} ${unit} per decade (95% range ${signed(t.range[0])} to ${signed(t.range[1])})` : 'too few complete years for a trend');
const ELEMENT_CHOICES = (Object.keys(ELEMENTS) as Element[]).map((v) => ({ value: v, label: ELEMENTS[v].name }));

interface PanelProps { place: Place; stations: Station[] | null; stationError: string | null }

const StationChoice: React.FC<{ stations: Station[] | null; error: string | null; value: string; onChange: (id: string) => void; optional?: boolean }> = ({ stations, error, value, onChange, optional }) => (
  <Choice
    label="Weather station"
    value={value}
    onChange={onChange}
    options={[
      ...(stations?.length ? [] : [{ value: '', label: error ? 'Not available' : stations ? 'No long record within 300 km' : 'Looking for stations...' }]),
      ...(optional && stations?.length ? [{ value: 'none', label: 'No station' }] : []),
      ...(stations ?? []).map((s) => ({ value: s.id, label: stationLabel(s) })),
    ]}
    help={error ?? 'With 25 years or more of data, nearest first.'}
  />
);

function comparisonRecord(c: Comparison, data: DailySeries, station: Station, dataset: DailyDataset, stationDate: string): AnalysisRecord {
  const { name, unit } = ELEMENTS[c.element];
  const grid = DAILY_DATASETS[dataset];
  const drift = c.differenceTrend;
  return {
    kind: 'station-check',
    title: `Station check: ${name.toLowerCase()}`,
    place: `${station.name} (${station.id}), ${Math.round(station.distance)} km away`,
    warning: c.differenceJump
      ? `The two records separate suddenly around ${c.differenceJump.year}, by ${signed(c.differenceJump.size)} ${unit} (p ${formatP(c.differenceJump.p)}). One of them changed its input, instrument or position. Do not use trends across that year from ${grid} or from this station until you know which one.`
      : undefined,
    findings: [
      c.verdict === 'disagree'
        ? 'The gridded data and the station do not agree about long-term change here.'
        : c.verdict === 'agree'
          ? `The gridded data and the station agree about long-term change here: any drift between them is within ${c.tolerance.toFixed(2)} ${unit} per decade.`
          : `The records cannot settle whether they agree about long-term change here${drift ? `: the drift between them could be anywhere from ${signed(drift.range[0])} to ${signed(drift.range[1])} ${unit} per decade` : ''}. Try another station or a longer record before trusting a trend.`,
      `Trend at the station: ${trendText(c.stationTrend, unit)}. Trend in the gridded data on the same days: ${trendText(c.gridTrend, unit)}.`,
      ...(drift ? [`The difference between them changes by ${trendText(drift, unit)}, p ${formatP(drift.p)}.`] : []),
      `The gridded data are ${Math.abs(c.bias.value).toFixed(2)} ${unit} ${c.bias.value >= 0 ? 'higher' : 'lower'} on average (95% range of the difference ${signed(c.bias.range[0])} to ${signed(c.bias.range[1])}). Typical monthly error: ${c.meanAbsoluteError.toFixed(2)} ${unit}.`,
      `Month-to-month changes: correlation ${c.correlation.toFixed(2)} after removing the seasons, over ${c.months.length} months.`,
    ],
    bangla: banglaStation(c),
    method:
      'Monthly means over the days that both records have. Yearly values are means of at least 8 monthly anomalies. The trend and jump of the difference cancel out the weather that both share, so they are the most sensitive test for a fault in either record.',
    limits: [
      'A station is one point; the grid is the mean of a wide cell. A steady difference is normal, above all in mountains, on coasts and in cities.',
      'Stations move, change instruments and see cities grow around them. Agreement supports both records; disagreement does not say which one is wrong.',
      ...(c.element === 'rain' ? ['Stations and grids may count a day from different hours, which matters little for monthly means.'] : []),
    ],
    references: [GHCN_REFERENCE, dataset === 'era5' ? ERA5_REFERENCE : POWER_REFERENCE, TREND_REFERENCE],
    table: { columns: ['Month', `Station_${unit}`, `Grid_${unit}`], rows: c.months.map((m, i) => [m, +c.station[i].toFixed(3), +c.grid[i].toFixed(3)]) },
    source: `${grid} and NOAA GHCN-Daily`,
    dataVersion: `${data.dataVersion}; GHCN-Daily station ${station.id}, downloaded ${stationDate.slice(0, 10)}`,
    downloadedAt: data.downloadedAt,
  };
}

const StationPanel: React.FC<PanelProps> = ({ place, stations, stationError }) => {
  const [element, setElement] = useState<Element>('tmax');
  const [dataset, setDataset] = useState<DailyDataset>('merra2');
  const [chosen, setChosen] = useState('');
  const station = stations?.find((s) => s.id === chosen) ?? stations?.[0];
  const job = useJob<{ c: Comparison; record: AnalysisRecord }>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const run = () => station && job.run('Downloading the station record and the gridded data...', async ({ signal }) => {
    // The grid cell of the station, not of the place: this checks the dataset.
    const [data, record] = await Promise.all([fetchDaily(station.lat, station.lon, signal, dataset), fetchStation(station.id, signal)]);
    const c = compareWithGrid(record.days[element], data.dates, data[element], element);
    return { c, record: comparisonRecord(c, data, station, dataset, record.downloadedAt) };
  });
  const c = job.result?.c;
  return (
    <div className="space-y-4">
      <Controls>
        <StationChoice stations={stations} error={stationError} value={station?.id ?? ''} onChange={setChosen} />
        <Choice label="Measurement" value={element} onChange={setElement} options={ELEMENT_CHOICES} />
        <Choice label="Gridded data to check" value={dataset} onChange={setDataset} options={(Object.keys(DAILY_DATASETS) as DailyDataset[]).map((v) => ({ value: v, label: DAILY_DATASETS[v] }))} />
        <RunButton disabled={job.running || !station} onClick={() => void run()}>Compare</RunButton>
      </Controls>
      <JobStatus job={job} />
      {c && job.result && (
        <ResultCard record={job.result.record}>
          <SeriesChart
            title="Yearly difference from normal"
            labels={c.years}
            yLabel={`Difference from normal, ${ELEMENTS[c.element].unit}`}
            series={[
              { label: 'Station', color: SERIES[0], data: c.yearlyStation },
              { label: 'Gridded data, same days', color: SERIES[1], data: c.yearlyGrid },
            ]}
          />
          <SeriesChart
            title="Gridded data minus station"
            labels={c.years}
            yLabel={`Grid minus station, ${ELEMENTS[c.element].unit}`}
            height={200}
            series={[{ label: 'Difference: a flat line means agreement', color: SERIES[2], data: c.yearlyGrid.map((v, i) => v - c.yearlyStation[i]) }]}
          />
        </ResultCard>
      )}
    </div>
  );
};

const VERDICTS: Record<Verdict, string> = {
  agree: 'All datasets show a clear trend in the same direction, and their ranges overlap. This is strong support.',
  direction: 'All datasets point the same way and their ranges overlap, but the trend is not clear in every one of them. This is moderate support.',
  unclear: 'The datasets do not contradict each other, but together they show no convincing trend.',
  disagree: 'The datasets disagree about the trend. Do not report a trend from any single one of them.',
};

function agreementRecord(a: Agreement, failed: string[], element: Element, place: Place): AnalysisRecord {
  const { name, unit } = ELEMENTS[element];
  return {
    kind: 'dataset-agreement',
    title: `Do the datasets agree? ${name}`,
    place: place.name,
    warning: failed.length ? `Not included, because the download failed: ${failed.join('; ')}.` : undefined,
    findings: [
      VERDICTS[a.verdict],
      ...a.rows.map((r) => `${r.name}: ${trendText(r.trend, unit)}${r.trend ? `, p ${formatP(r.trend.p)}` : ''}.`),
      ...(a.weakest ? [`Weakest link: ${a.weakest.pair.join(' and ')} have a correlation of ${a.weakest.r.toFixed(2)} between their yearly values.`] : []),
      ...(a.excluded.length ? [`Left out: ${a.excluded.join('; ')}.`] : []),
    ],
    bangla: banglaAgreement(a, unit),
    method: `Yearly means of monthly anomalies over the years that all datasets cover (${a.years[0]}-${a.years[a.years.length - 1]}), with the same trend test for each. "Overlap" means that one value lies inside every 95% range.`,
    limits: [
      'The datasets are not fully independent: reanalyses use many of the same satellites and stations, and satellite rain is adjusted to rain gauges.',
      ...(place.area ? ['This compares the data at one point of the area.'] : []),
    ],
    references: [POWER_REFERENCE, ERA5_REFERENCE, ...(element === 'rain' ? ['GPM IMERG: Huffman et al. (2023), NASA GES DISC, doi:10.5067/GPM/IMERG/3B-MONTH/07.'] : []), GHCN_REFERENCE, TREND_REFERENCE],
    checks: a.rows.flatMap((r) => (r.trend ? [{ column: r.name, method: 'yearly' as const, perDecade: r.trend.perDecade, low: r.trend.range[0], high: r.trend.range[1], p: r.trend.p }] : [])),
    table: { columns: ['Year', ...a.rows.map((r) => r.name)], rows: a.years.map((y, i) => [y, ...a.rows.map((r) => (isFinite(r.values[i]) ? +r.values[i].toPrecision(9) : null))]) },
    source: a.rows.map((r) => r.name).join(', '),
    dataVersion: a.rows.map((r) => r.version).join('; '),
    downloadedAt: a.rows.map((r) => r.downloadedAt).sort()[0],
  };
}

const DatasetPanel: React.FC<PanelProps> = ({ place, stations, stationError }) => {
  const [element, setElement] = useState<Element>('tmax');
  const [chosen, setChosen] = useState('');
  const station = chosen === 'none' ? null : stations?.find((s) => s.id === chosen) ?? stations?.[0] ?? null;
  const job = useJob<{ a: Agreement; failed: string[]; element: Element }>();
  useResetOnPlace(place, () => { job.cancel(); job.setResult(null); });
  const r = job.result;
  const record = useMemo(() => r && agreementRecord(r.a, r.failed, r.element, place), [r]);
  const run = () => job.run('Downloading the datasets...', async ({ signal }) => {
    const { series, failed } = await fetchDatasets(place.lat, place.lon, element, station, signal);
    if (series.length < 2) throw new Error(`Fewer than two datasets could be downloaded. ${failed.join('; ')}`);
    return { a: compareDatasets(series), failed, element };
  });
  return (
    <div className="space-y-4">
      <Controls>
        <Choice label="Measurement" value={element} onChange={setElement} options={ELEMENT_CHOICES} />
        <StationChoice stations={stations} error={stationError} value={chosen === 'none' ? 'none' : station?.id ?? ''} onChange={setChosen} optional />
        <RunButton disabled={job.running} onClick={() => void run()}>Compare the datasets</RunButton>
      </Controls>
      <JobStatus job={job} />
      {r && record && (
        <ResultCard record={record}>
          <SeriesChart title="Yearly difference from normal in every dataset" labels={r.a.years} yLabel={`Difference from normal, ${ELEMENTS[r.element].unit}`} series={r.a.rows.map((x, i) => ({ label: x.name, color: SERIES[i], data: x.values }))} />
        </ResultCard>
      )}
    </div>
  );
};

const TABS = [
  { id: 'stations', label: 'Real stations', Panel: StationPanel, about: 'Checks gridded data against thermometers and rain gauges on the ground, and finds places where one of them suddenly changed.' },
  { id: 'datasets', label: 'Do the datasets agree?', Panel: DatasetPanel, about: 'A trend that shows up in several datasets is far safer to publish than one from a single source.' },
];

export const DataCheck: React.FC<{ explorer: Explorer; tab?: string; onTab: (tab: string) => void }> = ({ explorer, tab, onTab }) => {
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];
  const place = useMemo(() => placeOf(explorer.region, 'merra2'), [explorer.region]);
  const [stations, setStations] = useState<Station[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    setStations(null);
    setError(null);
    nearestStations(place.lat, place.lon).then((s) => !stale && setStations(s), (e) => !stale && setError(e instanceof Error ? e.message : String(e)));
    return () => { stale = true; };
  }, [place.lat, place.lon]);
  if (explorer.region.hasCoordinates === false) {
    return <p className="rounded-2xl border border-ink-700 bg-ink-900 p-5 text-sm text-silver-300">Your uploaded series has no coordinates. Choose a place in the Trend explorer first.</p>;
  }
  return (
    <div className="space-y-5">
      <Intro title={active.label}>{active.about}</Intro>
      <PlaceBar explorer={explorer} note={explorer.region.country ? 'Stations are searched around the middle of this area.' : undefined} />
      <Tabs tabs={TABS} active={active.id} onChange={onTab} />
      <active.Panel key={`${active.id}_${place.lat}_${place.lon}`} place={place} stations={stations} stationError={error} />
    </div>
  );
};

export default DataCheck;
