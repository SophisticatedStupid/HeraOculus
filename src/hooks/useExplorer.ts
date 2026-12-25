import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EarthVariable,
  HotspotRegion,
  ProvenanceTier,
  TimeSeriesPoint,
  TrendAnalysisResponse,
  TrendAnalysisResult,
  TrendAnalysisState,
  VariableId,
} from '../types/earthScience';
import {
  EARTH_VARIABLES,
  HOTSPOT_REGIONS,
  NASA_POWER_PARAM_MAP,
  fetchLiveNasaPowerData,
  generateCuratedTimeSeries,
  parseCustomCsv,
} from '../services/nasaData';
import { connectorRegistry } from '../services/connectors';
import type { ConnectorFetchResult } from '../services/connectors/types';
import { fetchAreaMean } from '../services/connectors/areaMean';
import { analyzeTrendSafe, processTimeSeries } from '../services/statistics';
import { Country, findCountryAt } from '../services/countries';
import { AreaLayer, AreaSet, findArea, loadAreas } from '../services/areas';
import type { ViewState } from '../services/viewLink';

export type AreaMode = 'pixel' | 'country';

/** Everything known about the series on screen besides the values. */
interface Feed {
  points: TimeSeriesPoint[] | null;
  isLive: boolean;
  tier: ProvenanceTier;
  source: string;
  statusMessage?: string;
  requestedRange?: string;
  actualRange?: string;
  latestValidObservation?: string;
  dataVersion?: string;
  downloadedAt?: string;
}

const DEMO_FEED: Feed = { points: null, isLive: false, tier: 'synthetic_demo', source: 'Synthetic demonstration series' };
const AREA_FEED: Feed = { points: null, isLive: false, tier: 'reanalysis_model', source: 'NASA POWER' };

const fromConnector = (res: ConnectorFetchResult, fallbackName: string): Feed => ({
  points: res.unavailable ? [] : res.points,
  isLive: !res.unavailable && res.points.length > 0,
  tier: res.provenance,
  source: res.sourceLabel || fallbackName,
  statusMessage: res.statusMessage,
  requestedRange: res.requestedRange,
  actualRange: res.actualRange,
  latestValidObservation: res.latestValidObservation,
  dataVersion: res.dataVersion,
  // Sources that do not report it were asked just now.
  downloadedAt: res.downloadedAt ?? (res.points.length > 0 ? new Date().toISOString() : undefined),
});

export function pixelRegion(lat: number, lon: number, variable: VariableId, name?: string): HotspotRegion {
  const text = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  return {
    id: `coord_${lat.toFixed(2)}_${lon.toFixed(2)}`,
    name: name ?? `Earth Point (${text})`,
    countryOrOcean: 'Custom Query',
    coordinates: [lat, lon],
    category: 'Polar',
    description: `User-selected coordinate query at latitude ${lat}°, longitude ${lon}°`,
    keyPhenomenon: 'Geographic Trend Exploration',
    primaryVariable: variable,
  };
}

export function areaRegion(area: Country, variable: VariableId): HotspotRegion {
  return {
    id: `country_${area.id}`,
    name: area.name,
    countryOrOcean: area.name,
    coordinates: area.label,
    category: 'Country',
    description: `Area-weighted mean over ${area.name}`,
    keyPhenomenon: 'Mean over the whole area; regional differences average out',
    primaryVariable: variable,
    country: area,
  };
}

const variableById = (id: VariableId) => EARTH_VARIABLES.find((v) => v.id === id);

/** The place, the variable, the series behind them and its trend: the state shared by the whole app. */
export function useExplorer(initial: ViewState | null) {
  const [region, setRegion] = useState<HotspotRegion>(() =>
    initial?.place.kind === 'pixel'
      ? pixelRegion(initial.place.lat, initial.place.lon, initial.variable, initial.place.name)
      : HOTSPOT_REGIONS[0]
  );
  const [variable, setVariable] = useState<EarthVariable>(() => (initial && variableById(initial.variable)) || EARTH_VARIABLES[0]);

  const [areaMode, setAreaMode] = useState<AreaMode>('pixel');
  const [areaLayer, setAreaLayer] = useState<AreaLayer>('country');
  const [areaWithin, setAreaWithin] = useState<string | undefined>(undefined);
  const [areaSet, setAreaSet] = useState<AreaSet | null>(null);
  const [areaError, setAreaError] = useState<string | null>(null);
  const areaRequest = useRef(0);
  const lastPixelRegion = useRef<HotspotRegion>(region);

  const [feed, setFeed] = useState<Feed>(DEMO_FEED);
  const [uploadedCsvText, setUploadedCsvText] = useState<string | null>(null);

  const [loading, setLoading] = useState<{ message: string; fraction: number | null } | null>(null);
  const [loadingSeconds, setLoadingSeconds] = useState(0);
  const query = useRef<AbortController | null>(null);

  const isLoading = loading !== null;
  useEffect(() => {
    if (!isLoading) return;
    setLoadingSeconds(0);
    const start = Date.now();
    const timer = setInterval(() => setLoadingSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [isLoading]);

  /** Stops any running download and starts a new one. */
  const beginQuery = (message: string): AbortSignal => {
    query.current?.abort();
    query.current = new AbortController();
    setLoading({ message, fraction: null });
    return query.current.signal;
  };
  const stopQuery = useCallback(() => {
    query.current?.abort();
    query.current = null;
    setLoading(null);
  }, []);
  const cancelLoading = useCallback(() => {
    stopQuery();
    // Not the synthetic series: the user asked for real data and stopped it.
    setFeed({ ...AREA_FEED, points: [], source: 'Download cancelled', statusMessage: 'Download cancelled. Choose the place or the variable again to restart it.' });
  }, [stopQuery]);

  const points = useMemo(() => {
    // Missing months stay in the series so gaps are drawn, counted and exported.
    if (feed.points) return feed.points;
    // Never stand in synthetic values for the mean of an area.
    if (region.country) return [];
    return generateCuratedTimeSeries(region, variable);
  }, [region, variable, feed.points]);

  const analysis = useMemo<TrendAnalysisResponse>(
    () => analyzeTrendSafe(points, variable.id, variable.name, variable.unit, region.name, region.coordinates, true),
    [points, variable, region]
  );
  const dataState: TrendAnalysisState = isLoading && points.length === 0 ? 'loading' : analysis.state;

  const stats = useMemo<TrendAnalysisResult>(() => {
    const provenance = {
      provenance: feed.tier,
      provenanceSource: feed.source,
      requestedRange: feed.requestedRange,
      actualRange: feed.actualRange,
      latestValidObservation: feed.latestValidObservation,
      dataVersion: feed.dataVersion,
      downloadedAt: feed.downloadedAt,
    };
    if (analysis.state === 'ready' && analysis.result) {
      return { ...analysis.result, ...provenance, statusMessage: feed.statusMessage };
    }
    // Placeholder for non-ready states so downstream cards render safely.
    const valid = points.filter((p) => p.raw !== null && isFinite(p.raw));
    return {
      variableId: variable.id,
      variableName: variable.name,
      unit: variable.unit,
      regionName: region.name,
      coordinates: region.coordinates,
      startDate: points[0]?.date ?? '',
      endDate: points[points.length - 1]?.date ?? '',
      sampleCount: valid.length,
      missingCount: points.length - valid.length,
      slopePerYear: 0,
      slopePerDecade: 0,
      sensSlopePerDecade: 0,
      totalChange: 0,
      percentChange: 0,
      direction: 'Stable' as const,
      rSquared: 0,
      olsSlope: 0,
      olsIntercept: 0,
      standardError: 0,
      tStatistic: 0,
      tPValue: 1,
      mkS: 0,
      mkVarS: 0,
      mkZ: 0,
      mkTau: 0,
      mkPValue: 1,
      significanceLevel: 'Not Significant' as const,
      significanceStars: 'n.s.' as const,
      significanceColor: '#94A3B8',
      plainEnglishVerdict: analysis.explanation ?? 'Insufficient data for trend analysis.',
      scientificImplication: analysis.explanation ?? 'Data unavailable for analysis.',
      ...provenance,
      statusMessage: analysis.explanation ?? feed.statusMessage,
    };
  }, [analysis, variable, region, feed, points]);

  const loadPixel = async (lat: number, lon: number, id: VariableId) => {
    const { connector } = connectorRegistry.getBestConnector(id, lat, lon);
    const signal = beginQuery(`Downloading ${variableById(id)?.shortName ?? id} from ${connector?.name ?? 'NASA POWER'}...`);
    try {
      if (connector?.capabilities.timeSeries) {
        try {
          const res = await connector.fetchTimeSeries({ lat, lon, variableId: id, signal });
          if (signal.aborted) return;
          // An unavailable answer means no suitable station exists; it is shown, not replaced by distant data.
          if (res.unavailable || res.points.length >= 24) return setFeed(fromConnector(res, connector.name));
        } catch (err) {
          if (signal.aborted) return;
          console.warn(`Connector ${connector.id} query failed, attempting NASA POWER fallback:`, err);
        }
      }
      const res = await fetchLiveNasaPowerData(lat, lon, id);
      if (signal.aborted) return;
      setFeed({
        points: res.points,
        isLive: res.isLiveNasa,
        tier: res.isLiveNasa ? 'reanalysis_model' : 'synthetic_demo',
        source: res.isLiveNasa ? 'NASA POWER MERRA-2 Reanalysis' : 'Synthetic demonstration series',
        statusMessage: res.statusMessage,
        requestedRange: res.requestedRange,
        actualRange: res.actualRange,
        latestValidObservation: res.latestValidObservation,
        downloadedAt: res.isLiveNasa ? new Date().toISOString() : undefined,
      });
    } finally {
      if (!signal.aborted) setLoading(null);
    }
  };

  /** Mean over an area. A failure is reported as missing data, never replaced by synthetic values. */
  const loadArea = async (area: Country, id: VariableId) => {
    const label = `Averaging ${variableById(id)?.shortName ?? id} over ${area.name}`;
    const signal = beginQuery(`${label}...`);
    try {
      const res = await fetchAreaMean(area, id, {
        signal,
        onProgress: (done, total) => {
          if (!signal.aborted) setLoading({ message: `${label}: ${done} of ${total} requests`, fraction: total ? done / total : null });
        },
      });
      if (!signal.aborted) setFeed(fromConnector(res, 'NASA POWER'));
    } catch (err) {
      if (!signal.aborted) setFeed({ ...AREA_FEED, points: [], statusMessage: err instanceof Error ? err.message : String(err) });
    } finally {
      if (!signal.aborted) setLoading(null);
    }
  };

  /** Shows a region and loads its data, dropping everything that belonged to the previous one. */
  const showRegion = (next: HotspotRegion, id: VariableId) => {
    stopQuery();
    setRegion(next);
    setFeed(next.country ? AREA_FEED : DEMO_FEED);
    setUploadedCsvText(null);
    if (next.country) return void loadArea(next.country, id);
    const [lat, lon] = next.coordinates;
    const { connector } = connectorRegistry.getBestConnector(id, lat, lon);
    if (connector?.capabilities.timeSeries || NASA_POWER_PARAM_MAP[id]) void loadPixel(lat, lon, id);
  };

  const selectArea = (area: Country) => showRegion(areaRegion(area, variable.id), variable.id);

  /** Lists the areas of a layer on the map and in the menu. */
  const openLayer = async (layer: AreaLayer, within?: string): Promise<AreaSet | null> => {
    const request = ++areaRequest.current;
    setAreaLayer(layer);
    setAreaWithin(within);
    setAreaSet(null);
    setAreaError(null);
    if (layer === 'upload' || (layer !== 'country' && !within)) return null;
    try {
      const set = await loadAreas(layer, within);
      if (request !== areaRequest.current) return null;
      setAreaSet(set);
      return set;
    } catch (err) {
      if (request === areaRequest.current) setAreaError(err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  const showUploadedAreas = (areas: Country[], fileName: string) => {
    areaRequest.current++;
    setAreaLayer('upload');
    setAreaError(null);
    setAreaSet({ areas, source: `User file ${fileName}`, licence: 'As stated by its owner' });
    selectArea(areas[0]);
  };

  const changeAreaMode = async (mode: AreaMode) => {
    setAreaMode(mode);
    if (mode === 'pixel') {
      areaRequest.current++;
      if (region.country) showRegion(lastPixelRegion.current, variable.id);
      return;
    }
    const set = await openLayer('country');
    if (!set || region.hasCoordinates === false) return;
    // Start with the country the current pixel lies in.
    const here = findCountryAt(set.areas, ...region.coordinates);
    if (here) selectArea(here);
  };

  // Uploaded series are not kept, so only pixels that can be loaded again are remembered.
  useEffect(() => {
    if (!region.country && !region.id.startsWith('csv_')) lastPixelRegion.current = region;
  }, [region]);

  /** Opens the place and variable of a link or a saved project. */
  const openView = async (view: ViewState) => {
    const next = variableById(view.variable) ?? variable;
    setVariable(next);
    if (view.place.kind === 'pixel') {
      setAreaMode('pixel');
      const { lat, lon, name } = view.place;
      const known = HOTSPOT_REGIONS.find((r) => r.coordinates[0] === lat && r.coordinates[1] === lon);
      showRegion(known ?? pixelRegion(lat, lon, next.id, name), next.id);
      return;
    }
    setAreaMode('country');
    const found = await findArea(view.place.id).catch(() => null);
    if (!found) {
      setAreaError(`The area "${view.place.name ?? view.place.id}" is not among the bundled boundaries. If it came from an uploaded file, upload that file again.`);
      void openLayer('country');
      return;
    }
    void openLayer(found.layer, found.within);
    showRegion(areaRegion(found.area, next.id), next.id);
  };

  // First load, once: the linked view, or the default hotspot.
  useEffect(() => {
    if (initial) void openView(initial);
    else showRegion(region, variable.id);
    return () => query.current?.abort();
  }, []);

  const selectHotspot = (next: HotspotRegion) => {
    setAreaMode('pixel');
    const primary = variableById(next.primaryVariable) ?? variable;
    setVariable(primary);
    showRegion(next, primary.id);
  };

  const selectCoordinates = (lat: number, lon: number, name?: string) => {
    setAreaMode('pixel');
    showRegion(pixelRegion(lat, lon, variable.id, name), variable.id);
  };

  const selectVariable = (next: EarthVariable) => {
    setVariable(next);
    if (!region.id.startsWith('csv_')) return showRegion(region, next.id);
    if (!uploadedCsvText) return;
    try {
      const parsed = processTimeSeries(parseCustomCsv(uploadedCsvText, next.id));
      setFeed((f) => ({ ...f, points: parsed }));
    } catch {
      // The file has no such column: keep the series that is shown.
    }
  };

  const showCustomData = (
    next: HotspotRegion,
    nextVariable: EarthVariable,
    nextPoints: TimeSeriesPoint[],
    isLive: boolean,
    rawCsvText?: string,
    meta?: { tier: ProvenanceTier; sourceLabel?: string; statusMessage?: string }
  ) => {
    stopQuery();
    setAreaMode('pixel');
    setRegion(next);
    setVariable(nextVariable);
    setUploadedCsvText(rawCsvText ?? null);
    setFeed({
      points: nextPoints,
      isLive,
      tier: meta?.tier ?? 'user_upload',
      source: meta?.sourceLabel ?? (isLive ? 'Live Satellite / Reanalysis Feed' : 'User Uploaded Series'),
      statusMessage: meta?.statusMessage,
      downloadedAt: isLive ? new Date().toISOString() : undefined,
    });
  };

  return {
    region, variable, points, analysis, dataState, stats, feed,
    areaMode, areaLayer, areaWithin, areaSet, areaError,
    isLoading, loading, loadingSeconds, cancelLoading,
    changeAreaMode, openLayer, showUploadedAreas, setAreaError,
    selectArea, selectHotspot, selectCoordinates, selectVariable, showCustomData, openView,
    setStatusMessage: (statusMessage: string) => setFeed((f) => ({ ...f, statusMessage })),
  };
}

export type Explorer = ReturnType<typeof useExplorer>;
