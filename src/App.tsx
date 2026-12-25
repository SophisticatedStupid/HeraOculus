import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  EarthVariable, 
  HotspotRegion, 
  TimeSeriesPoint, 
  TrendAnalysisResult, 
  TrendAnalysisResponse, 
  TrendAnalysisState,
  VariableId,
  ProvenanceTier
} from './types/earthScience';
import { 
  EARTH_VARIABLES, 
  HOTSPOT_REGIONS, 
  NASA_POWER_PARAM_MAP,
  generateCuratedTimeSeries, 
  fetchLiveNasaPowerData,
  parseCustomCsv
} from './services/nasaData';
import { connectorRegistry } from './services/connectors';
import { 
  analyzeTrendSafe, 
  processTimeSeries 
} from './services/statistics';
import { Navbar, AppMode, DataFeedSource } from './components/Navbar';
import { EarthMap } from './components/EarthMap';
import { VariableSelector } from './components/VariableSelector';
import { TimeSeriesChart } from './components/TimeSeriesChart';
import { StatsSummaryCard } from './components/StatsSummaryCard';
import { PlainEnglishSummary } from './components/PlainEnglishSummary';
import { DataExportModal } from './components/DataExportModal';
import { AreaMode, AreaSelector } from './components/AreaSelector';
import { Country, findCountryAt, loadCountries } from './services/countries';
import { fetchCountryMean } from './services/connectors/powerCountry';
import { GeeScriptModal } from './components/GeeScriptModal';

const DetectiveMode = React.lazy(() =>
  import('./components/DetectiveMode').then((m) => ({ default: m.DetectiveMode }))
);
const RegionalContrastView = React.lazy(() =>
  import('./components/RegionalContrastView').then((m) => ({ default: m.RegionalContrastView }))
);
const VariableEncyclopedia = React.lazy(() =>
  import('./components/VariableEncyclopedia').then((m) => ({ default: m.VariableEncyclopedia }))
);
const CustomDataUploader = React.lazy(() =>
  import('./components/CustomDataUploader').then((m) => ({ default: m.CustomDataUploader }))
);
import type { Phase2SeriesHandoff } from './services/phase2Api';
import { hasGeeSupport } from './services/gee/datasetMap';

const StatisticalLab = React.lazy(() => import('./components/StatisticalLab/StatisticalLab'));
const Phase2Lab = React.lazy(() =>
  import('./components/Phase2Lab/Phase2Lab').then((m) => ({ default: m.Phase2Lab }))
);
const InterpolationLab = React.lazy(() =>
  import('./components/InterpolationLab').then((m) => ({ default: m.InterpolationLab }))
);
const ImagerySearchPanel = React.lazy(() =>
  import('./components/ImagerySearchPanel').then((m) => ({ default: m.ImagerySearchPanel }))
);
import { 
  Sparkles, 
  Globe2, 
  Compass, 
  ArrowRight, 
  Satellite, 
  Database,
  ExternalLink,
  BookOpen,
  Cpu,
  AlertCircle,
  Code2
} from 'lucide-react';

export const App: React.FC = () => {
  // Navigation & view modes
  const [currentMode, setCurrentMode] = useState<AppMode>('explorer');

  // Selected Region & Variable
  const [selectedRegion, setSelectedRegion] = useState<HotspotRegion>(HOTSPOT_REGIONS[0]); // Svalbard Arctic by default
  const [selectedVariable, setSelectedVariable] = useState<EarthVariable>(EARTH_VARIABLES[0]); // Surface Air Temp by default

  // One pixel, or the mean over a whole country
  const [areaMode, setAreaMode] = useState<AreaMode>('pixel');
  const [countries, setCountries] = useState<Country[] | null>(null);
  const [countriesError, setCountriesError] = useState<string | null>(null);
  const areaModeRef = useRef<AreaMode>('pixel');
  const lastPixelRegionRef = useRef<HotspotRegion>(HOTSPOT_REGIONS[0]);

  // Custom data overrides (from live API or CSV upload)
  const [customPoints, setCustomPoints] = useState<TimeSeriesPoint[] | null>(null);
  const [uploadedCsvText, setUploadedCsvText] = useState<string | null>(null);
  const [isLiveNasa, setIsLiveNasa] = useState<boolean>(false);
  const [provenanceTier, setProvenanceTier] = useState<ProvenanceTier>('reanalysis_model');
  const [provenanceSource, setProvenanceSource] = useState<string>('NASA POWER MERRA-2');
  const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined);
  // Time-range metadata for the currently displayed series
  const [requestedRange, setRequestedRange] = useState<string | undefined>(undefined);
  const [actualRange, setActualRange] = useState<string | undefined>(undefined);
  const [latestValidObservation, setLatestValidObservation] = useState<string | undefined>(undefined);
  // GEE script modal state
  const [isGeeModalOpen, setIsGeeModalOpen] = useState<boolean>(false);
  const [geeStartDate, setGeeStartDate] = useState<string>('');
  const [geeEndDate, setGeeEndDate] = useState<string>('');

  // Seed GEE modal dates from the loaded series range when available.
  React.useEffect(() => {
    if (!actualRange) return;
    const m = /^(\d{4})-(\d{4})$/.exec(actualRange);
    if (!m) return;
    setGeeStartDate(`${m[1]}-01-01`);
    setGeeEndDate(`${m[2]}-12-31`);
  }, [actualRange]);

  const [phase2Handoff, setPhase2Handoff] = useState<Phase2SeriesHandoff | null>(null);
  
  // Race-condition guards for async requests
  const liveQueryIdRef = useRef<number>(0);
  const section1Ref = useRef<HTMLElement | null>(null);
  const section2Ref = useRef<HTMLElement | null>(null);
  const section3Ref = useRef<HTMLElement | null>(null);
  const scrollTargetRef = useRef<'section1' | 'section2' | null>(null);

  // Live feed loading telemetry
  const [isLoadingFeed, setIsLoadingFeed] = useState<boolean>(false);
  const [loadingMessage, setLoadingMessage] = useState<string | null>(null);
  const [loadingElapsed, setLoadingElapsed] = useState<number>(0);
  const loadingTimerRef = useRef<number | null>(null);

  const startLoadingFeed = (msg: string) => {
    if (loadingTimerRef.current) clearInterval(loadingTimerRef.current);
    setIsLoadingFeed(true);
    setLoadingMessage(msg);
    setLoadingElapsed(0);
    const start = Date.now();
    loadingTimerRef.current = window.setInterval(() => {
      setLoadingElapsed(Math.floor((Date.now() - start) / 1000));
    }, 1000);
  };

  const stopLoadingFeed = () => {
    if (loadingTimerRef.current) {
      clearInterval(loadingTimerRef.current);
      loadingTimerRef.current = null;
    }
    setIsLoadingFeed(false);
    setLoadingMessage(null);
    setLoadingElapsed(0);
  };

  useEffect(() => {
    return () => {
      if (loadingTimerRef.current) clearInterval(loadingTimerRef.current);
    };
  }, []);

  // Export Modal state
  const [isExportOpen, setIsExportOpen] = useState<boolean>(false);

  // Time series generation
  const activePoints = useMemo(() => {
    // Missing months stay in the series so gaps are drawn, counted and exported.
    if (customPoints) return customPoints;
    // Never stand in synthetic values for a country mean.
    if (selectedRegion.country) return [];
    return generateCuratedTimeSeries(selectedRegion, selectedVariable);
  }, [selectedRegion, selectedVariable, customPoints]);

  // Statistical trend analysis (safe, non-throwing)
  const analysis = useMemo<TrendAnalysisResponse>(() => {
    return analyzeTrendSafe(
      activePoints,
      selectedVariable.id,
      selectedVariable.name,
      selectedVariable.unit,
      selectedRegion.name,
      selectedRegion.coordinates,
      true // use anomaly for trend
    );
  }, [activePoints, selectedVariable, selectedRegion]);

  // Reflect the derived data state so consumers see explicit states:
  // 'loading' while a live feed is in flight with no series yet; otherwise
  // analysis.state which is one of ready / unavailable / empty / error.
  const effectiveDataState: TrendAnalysisState =
    isLoadingFeed && activePoints.length === 0 ? 'loading' : analysis.state;

  const trendStats = useMemo<TrendAnalysisResult>(() => {
    if (analysis.state === 'ready' && analysis.result) {
      return {
        ...analysis.result,
        provenance: provenanceTier,
        provenanceSource,
        statusMessage,
      };
    }

    // Placeholder for non-ready states so downstream cards render safely.
    const validPoints = activePoints.filter(p => p.raw !== null && isFinite(p.raw));
    return {
      variableId: selectedVariable.id,
      variableName: selectedVariable.name,
      unit: selectedVariable.unit,
      regionName: selectedRegion.name,
      coordinates: selectedRegion.coordinates,
      startDate: activePoints[0]?.date ?? '',
      endDate: activePoints[activePoints.length - 1]?.date ?? '',
      sampleCount: validPoints.length,
      missingCount: activePoints.length - validPoints.length,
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
      provenance: provenanceTier,
      provenanceSource,
      statusMessage: analysis.explanation ?? statusMessage,
    };
  }, [analysis, selectedVariable, selectedRegion, provenanceTier, provenanceSource, statusMessage, activePoints]);

  // Fetch live connector data (or calibrated fallback) for coordinates with race guard
  const loadCoordinateData = async (
    lat: number,
    lon: number,
    variableId: VariableId,
    options?: { startYear?: number; endYear?: number }
  ) => {
    const queryId = ++liveQueryIdRef.current;

    const selection = connectorRegistry.getBestConnector(variableId, lat, lon);
    const connector = selection.connector;
    const targetVar = EARTH_VARIABLES.find(v => v.id === variableId);
    const initialMsg = connector
      ? `Querying ${connector.name} for ${targetVar?.shortName || variableId}...`
      : `Querying NASA POWER data feed for ${targetVar?.shortName || variableId}...`;
    startLoadingFeed(initialMsg);

    try {
      // Check connector registry (supports POWER, ORNL MODIS, NOAA Tides, USGS Water)
      if (connector?.capabilities.timeSeries) {
        try {
          const res = await connector.fetchTimeSeries({ lat, lon, variableId, ...options });
          if (queryId !== liveQueryIdRef.current) return;
          if (res.unavailable) {
            // No geographically appropriate station exists — surface the clear
            // unavailable status instead of silently substituting distant data.
            setCustomPoints([]);
            setIsLiveNasa(false);
            setProvenanceTier(res.provenance);
            setProvenanceSource(res.sourceLabel || connector.name);
            setStatusMessage(res.statusMessage);
            if (res.requestedRange) setRequestedRange(res.requestedRange);
            if (res.actualRange) setActualRange(res.actualRange);
            if (res.latestValidObservation) setLatestValidObservation(res.latestValidObservation);
            return;
          }
          if (res.points.length >= 24) {
            setCustomPoints(res.points);
            setIsLiveNasa(true);
            setProvenanceTier(res.provenance);
            setProvenanceSource(res.sourceLabel || connector.name);
            setStatusMessage(res.statusMessage);
            if (res.requestedRange) setRequestedRange(res.requestedRange);
            if (res.actualRange) setActualRange(res.actualRange);
            if (res.latestValidObservation) setLatestValidObservation(res.latestValidObservation);
            return;
          }
        } catch (err) {
          console.warn(`Connector ${connector.id} query failed, attempting NASA POWER fallback:`, err);
        }
      }

      // Direct NASA POWER API / calibrated fallback
      const res = await fetchLiveNasaPowerData(lat, lon, variableId, options);
      if (queryId !== liveQueryIdRef.current) return;
      setCustomPoints(res.points);
      setIsLiveNasa(res.isLiveNasa);
      setProvenanceTier(res.isLiveNasa ? 'reanalysis_model' : 'synthetic_demo');
      setProvenanceSource(
        res.isLiveNasa ? 'NASA POWER MERRA-2 Reanalysis' : 'Synthetic demonstration series'
      );
      setStatusMessage(res.statusMessage);
      if (res.requestedRange) setRequestedRange(res.requestedRange);
      if (res.actualRange) setActualRange(res.actualRange);
      if (res.latestValidObservation) setLatestValidObservation(res.latestValidObservation);
    } finally {
      if (queryId === liveQueryIdRef.current) {
        stopLoadingFeed();
      }
    }
  };

  /** Whole-country mean. A failure is reported as missing data, never replaced by synthetic values. */
  const loadCountryData = async (country: Country, variableId: VariableId) => {
    const queryId = ++liveQueryIdRef.current;
    const variable = EARTH_VARIABLES.find((v) => v.id === variableId);
    startLoadingFeed(`Averaging ${variable?.shortName ?? variableId} over ${country.name}...`);
    const res = await fetchCountryMean(country, variableId, {
      isCancelled: () => queryId !== liveQueryIdRef.current,
      onProgress: (done, total) => {
        if (queryId === liveQueryIdRef.current) {
          setLoadingMessage(`Averaging ${variable?.shortName ?? variableId} over ${country.name}: ${done} of ${total} requests...`);
        }
      },
    });
    if (queryId !== liveQueryIdRef.current) return;
    setCustomPoints(res.points);
    setIsLiveNasa(res.points.length > 0);
    setProvenanceTier(res.provenance);
    setProvenanceSource(res.sourceLabel);
    setStatusMessage(res.statusMessage);
    setRequestedRange(res.requestedRange);
    setActualRange(res.actualRange);
    setLatestValidObservation(res.latestValidObservation);
    stopLoadingFeed();
  };

  /** Shows a region and loads its data, dropping everything that belonged to the previous one. */
  const showRegion = (region: HotspotRegion, variableId: VariableId) => {
    liveQueryIdRef.current++;
    stopLoadingFeed();
    setSelectedRegion(region);
    setCustomPoints(null);
    setUploadedCsvText(null);
    setIsLiveNasa(false);
    setProvenanceTier(region.country ? 'reanalysis_model' : 'synthetic_demo');
    setProvenanceSource(region.country ? 'NASA POWER' : 'Synthetic demonstration series');
    setStatusMessage(undefined);
    setRequestedRange(undefined);
    setActualRange(undefined);
    setLatestValidObservation(undefined);

    if (region.country) {
      void loadCountryData(region.country, variableId);
      return;
    }
    const [lat, lon] = region.coordinates;
    const { connector } = connectorRegistry.getBestConnector(variableId, lat, lon);
    if (connector?.capabilities.timeSeries || NASA_POWER_PARAM_MAP[variableId]) {
      void loadCoordinateData(lat, lon, variableId);
    }
  };

  const changeAreaMode = (mode: AreaMode) => {
    areaModeRef.current = mode;
    setAreaMode(mode);
  };

  const handleSelectCountry = (country: Country) => {
    showRegion(
      {
        id: `country_${country.id}`,
        name: country.name,
        countryOrOcean: country.name,
        coordinates: country.label,
        category: 'Country',
        description: `Area-weighted mean over ${country.name}`,
        keyPhenomenon: 'Mean over the whole country; regional differences average out',
        primaryVariable: selectedVariable.id,
        country,
      },
      selectedVariable.id
    );
  };

  const handleAreaModeChange = async (mode: AreaMode) => {
    changeAreaMode(mode);
    if (mode === 'pixel') {
      if (selectedRegion.country) showRegion(lastPixelRegionRef.current, selectedVariable.id);
      return;
    }
    setCountriesError(null);
    try {
      const list = await loadCountries();
      setCountries(list);
      // Start with the country the current pixel lies in, unless the user has moved on.
      const [lat, lon] = selectedRegion.coordinates;
      const here = selectedRegion.hasCoordinates === false ? undefined : findCountryAt(list, lat, lon);
      if (here && areaModeRef.current === 'country') handleSelectCountry(here);
    } catch (err) {
      setCountriesError(err instanceof Error ? err.message : String(err));
    }
  };

  // Uploaded series are not kept, so only pixels that can be loaded again are remembered.
  useEffect(() => {
    if (!selectedRegion.country && !selectedRegion.id.startsWith('csv_')) lastPixelRegionRef.current = selectedRegion;
  }, [selectedRegion]);

  // Fetch live connector data on initial load for the default hotspot if supported
  useEffect(() => {
    const selection = connectorRegistry.getBestConnector(
      selectedVariable.id,
      selectedRegion.coordinates[0],
      selectedRegion.coordinates[1]
    );
    const connector = selection.connector;
    if (connector?.capabilities.timeSeries || NASA_POWER_PARAM_MAP[selectedVariable.id]) {
      loadCoordinateData(
        selectedRegion.coordinates[0],
        selectedRegion.coordinates[1],
        selectedVariable.id
      );
    }
  }, []);

  // Handle region selection from map or list
  const handleSelectRegion = (region: HotspotRegion) => {
    changeAreaMode('pixel');
    // Auto-select the region's primary variable if available
    const primary = EARTH_VARIABLES.find(v => v.id === region.primaryVariable);
    if (primary) setSelectedVariable(primary);
    showRegion(region, (primary ?? selectedVariable).id);
  };

  // Handle map click anywhere on Earth
  const handleSelectCustomCoordinates = async (lat: number, lon: number) => {
    setUploadedCsvText(null);
    const customRegion: HotspotRegion = {
      id: `coord_${lat.toFixed(2)}_${lon.toFixed(2)}`,
      name: `Earth Point (${lat >= 0 ? lat.toFixed(2) + '°N' : Math.abs(lat).toFixed(2) + '°S'}, ${lon >= 0 ? lon.toFixed(2) + '°E' : Math.abs(lon).toFixed(2) + '°W'})`,
      countryOrOcean: 'Custom Query',
      coordinates: [lat, lon],
      category: 'Polar',
      description: `User-selected coordinate query at latitude ${lat}°, longitude ${lon}°`,
      keyPhenomenon: 'Geographic Trend Exploration',
      primaryVariable: selectedVariable.id,
    };

    setSelectedRegion(customRegion);
    setRequestedRange(undefined);
    setActualRange(undefined);
    setLatestValidObservation(undefined);
    await loadCoordinateData(lat, lon, selectedVariable.id);
  };

  // Handle Custom Data Studio analysis callback
  const handleAnalyzeCustomData = (
    region: HotspotRegion,
    variable: EarthVariable,
    points: TimeSeriesPoint[],
    isLive: boolean,
    rawCsvText?: string,
    provenanceMeta?: { tier: ProvenanceTier; sourceLabel?: string; statusMessage?: string }
  ) => {
    liveQueryIdRef.current++;
    stopLoadingFeed();
    changeAreaMode('pixel');
    scrollTargetRef.current = region.hasCoordinates === false ? 'section2' : 'section1';
    setSelectedRegion(region);
    setSelectedVariable(variable);
    setCustomPoints(points);
    setUploadedCsvText(rawCsvText ?? null);
    setIsLiveNasa(isLive);
    setProvenanceTier(provenanceMeta?.tier ?? 'user_upload');
    setProvenanceSource(provenanceMeta?.sourceLabel ?? (isLive ? 'Live Satellite / Reanalysis Feed' : 'User Uploaded Series'));
    setStatusMessage(provenanceMeta?.statusMessage);
    setCurrentMode('explorer'); // Navigate back to explorer to inspect
  };

  useEffect(() => {
    if (currentMode !== 'explorer' || !scrollTargetRef.current) return;
    const target = scrollTargetRef.current;
    scrollTargetRef.current = null;

    requestAnimationFrame(() => {
      const targetEl = target === 'section2' ? section2Ref.current : section1Ref.current;
      targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [currentMode, selectedRegion]);

  const dataFeedSource: DataFeedSource = selectedRegion.id.startsWith('csv_')
    ? 'csv'
    : provenanceTier === 'satellite_observation'
      ? 'satellite'
      : isLiveNasa || selectedRegion.country // a country is never shown with synthetic data
        ? 'reanalysis'
        : 'calibrated';

  return (
    <div className="min-h-screen bg-ink-950 text-silver-100 flex flex-col selection:bg-gold-400/30 selection:text-ink-950">
      
      {/* Top Navigation */}
      <Navbar
        currentMode={currentMode}
        onSelectMode={setCurrentMode}
        onOpenExport={() => setIsExportOpen(true)}
        dataFeedSource={dataFeedSource}
        selectedRegionName={selectedRegion.name}
        isLoadingFeed={isLoadingFeed}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-8">
        
        {/* MODE 1: TREND EXPLORER (Default) */}
        {currentMode === 'explorer' && (
          <div className="space-y-8">
            
            {/* Mission Hero Banner */}
            <div className="relative overflow-hidden rounded-3xl bg-ink-900 border border-ink-700 p-6 sm:p-8">
              <div className="relative z-10 max-w-3xl space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-3 py-1 rounded-full text-xs font-semibold bg-gold-400/15 text-gold-400 border border-gold-400/30 flex items-center space-x-1.5">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden />
                    <span>HeraOculus</span>
                  </span>
                  <span className="text-xs text-silver-500">
                    MODIS • AIRS • OMI • GPM • MERRA-2 • GLDAS
                  </span>
                </div>

                <h1 className="text-2xl sm:text-4xl font-bold text-silver-100 tracking-tight leading-tight">
                  Detect, visualize & test significance in Earth's changing climate
                </h1>

                <p className="text-xs sm:text-sm text-silver-300 leading-relaxed">
                  Select planetary variables measured by Earth science satellite missions, explore trends across global biomes, eliminate seasonal cycles, and compute mathematical significance using Mann-Kendall and Sen’s slope statistics.
                </p>

                {/* Hotspot Quick Select Carousel */}
                <div className="pt-2 flex items-center space-x-2 overflow-x-auto pb-1 max-w-full">
                  <span className="text-xs font-medium text-ice shrink-0">
                    Iconic hotspots
                  </span>
                  {HOTSPOT_REGIONS.slice(0, 7).map(r => (
                    <button
                      key={r.id}
                      onClick={() => handleSelectRegion(r)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                        selectedRegion.id === r.id
                          ? 'bg-gold-400 text-ink-950 font-semibold'
                          : 'bg-ink-950 hover:bg-ink-800 text-silver-300 border border-ink-700'
                      }`}
                    >
                      {r.name.split(',')[0]}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Data availability state banner */}
                {effectiveDataState !== 'ready' && (
                  <div className={`rounded-2xl border p-5 sm:p-6 ${
                    effectiveDataState === 'error'
                      ? 'bg-ink-900 border-red-900/40'
                      : effectiveDataState === 'unavailable'
                        ? 'bg-ink-900 border-gold-400/30'
                        : 'bg-ink-900 border-ink-700'
                  }`}>
                    <div className="flex items-start gap-3">
                      <div className={`flex-shrink-0 rounded-lg p-2 ${
                        effectiveDataState === 'error' ? 'bg-red-500/10' :
                        effectiveDataState === 'unavailable' ? 'bg-gold-400/10' :
                        'bg-ink-950'
                      }`}>
                        <AlertCircle className={`h-5 w-5 ${
                          effectiveDataState === 'error' ? 'text-red-400' :
                          effectiveDataState === 'unavailable' ? 'text-gold-300' :
                          'text-silver-500'
                        }`} />
                      </div>
                      <div className="flex-1 space-y-1">
                        <h3 className={`font-semibold ${
                          effectiveDataState === 'error' ? 'text-red-200' : 'text-silver-100'
                        }`}>
                          {effectiveDataState === 'loading' && 'Loading data feed...'}
                          {effectiveDataState === 'empty' && 'No data available'}
                          {effectiveDataState === 'unavailable' && 'Insufficient data for trend analysis'}
                          {effectiveDataState === 'error' && 'Data unavailable'}
                        </h3>
                        <p className="text-xs sm:text-sm text-silver-400 leading-relaxed">
                          {effectiveDataState === 'loading' && (
                            'Retrieving satellite observations from NASA POWER, MERRA-2, and other feeds. This may take several seconds.'
                          )}
                          {effectiveDataState === 'empty' && selectedRegion.country && statusMessage}
                          {effectiveDataState === 'empty' && !(selectedRegion.country && statusMessage) && (
                            <>
                              No observations were returned for <strong className="text-silver-200">{selectedVariable.name}</strong> at <strong className="text-silver-200">{selectedRegion.name}</strong>.
                              Try selecting a different region or variable from the sections below.
                            </>
                          )}
                          {effectiveDataState === 'unavailable' && (
                            <>
                              Only <strong className="text-silver-200">{analysis.validation?.validCount ?? trendStats.sampleCount}</strong> valid observations were found for {selectedVariable.name} at {selectedRegion.name},
                              but a minimum of <strong className="text-gold-300">{analysis.validation?.minRequired ?? 2}</strong> is required to compute a statistically meaningful trend.
                              Try selecting a different region or variable, or choose a longer time window.
                            </>
                          )}
                          {effectiveDataState === 'error' && (
                            analysis.explanation ?? 'Unable to retrieve or validate the requested data. The error has been logged; try a different selection.'
                          )}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Section 2: Earth Science Variable Selector */}
            <section ref={section2Ref} className="space-y-3 scroll-mt-24">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
                    <Satellite className="w-5 h-5 text-gold-400" aria-hidden />
                    <span>2. Select Earth science variable & mission</span>
                  </h2>
                  <p className="text-xs text-silver-500">
                    Choose from satellite-measured parameters and reanalysis models to identify directional trends.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentMode('encyclopedia');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="inline-flex items-center space-x-1 text-gold-400 hover:text-silver-300 underline underline-offset-2 font-medium"
                    >
                      <BookOpen className="w-3 h-3" aria-hidden />
                      <span>Visit the encyclopedia tab</span>
                    </button>{' '}
                    to learn more about the variables, the missions and the models.
                  </p>
                </div>
              </div>

              <VariableSelector
                selectedVariableId={selectedVariable.id}
                onSelectVariable={(v) => {
                  setSelectedVariable(v);
                  if (selectedRegion.id.startsWith('csv_') && uploadedCsvText) {
                    try {
                      const rawPoints = parseCustomCsv(uploadedCsvText, v.id);
                      setCustomPoints(processTimeSeries(rawPoints));
                    } catch {
                      // Keep existing points if re-parsing fails
                    }
                  } else if (!selectedRegion.id.startsWith('csv_')) {
                    showRegion(selectedRegion, v.id);
                  }
                  requestAnimationFrame(() => {
                    section3Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  });
                }}
                recommendedVariableId={selectedRegion.primaryVariable}
              />
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            <div className="lg:col-span-2">
            {/* Section 1: Global Interactive Map */}
              <section ref={section1Ref} className="space-y-3 scroll-mt-24">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
                      <Compass className="w-5 h-5 text-gold-400" aria-hidden />
                      <span>1. Select region of interest</span>
                    </h2>
                    <p className="text-xs text-silver-500">
                      {areaMode === 'country'
                        ? 'Click a country on the map, or choose it from the list, to average the data over its whole area'
                        : 'Click any marker on the globe or click ANY geographic coordinates to query NASA observations'}
                    </p>
                  </div>
                </div>

                <AreaSelector
                  mode={areaMode}
                  onModeChange={(mode) => void handleAreaModeChange(mode)}
                  countries={countries}
                  countriesError={countriesError}
                  selectedCountryId={selectedRegion.country?.id}
                  onSelectCountry={handleSelectCountry}
                />

                <div className="max-h-[420px] lg:max-h-none overflow-hidden rounded-2xl">
                  <EarthMap
                    selectedRegion={selectedRegion}
                    onSelectRegion={handleSelectRegion}
                    onSelectCustomCoordinates={handleSelectCustomCoordinates}
                    countries={countries}
                    countryMode={areaMode === 'country'}
                    onSelectCountry={handleSelectCountry}
                  />
                </div>
                {selectedRegion.country && !isLoadingFeed && statusMessage && (
                  <p role="status" className="text-xs leading-relaxed text-silver-300">{statusMessage}</p>
                )}
              </section>
            </div>

            {/* Section 3 & 4: Time series + stats */}
            <div className="lg:col-span-3 space-y-6">
              {/* Section 3: Time Series Visualization */}
              <section ref={section3Ref} className="space-y-3 scroll-mt-24">
                <div>
                  <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
                    <Database className="w-5 h-5 text-gold-400" aria-hidden />
                    <span>3. Multi-decade time series & deseasonalization</span>
                  </h2>
                  <p className="text-xs text-silver-500">
                    Toggle between raw seasonal cycles, 12-month moving averages, baseline anomalies, and 95% confidence intervals
                  </p>
                </div>

                <PlainEnglishSummary
                  stats={trendStats}
                  variable={selectedVariable}
                  region={selectedRegion}
                />

                <TimeSeriesChart
                  points={activePoints}
                  variable={selectedVariable}
                  regionName={selectedRegion.name}
                  stats={trendStats}
                  isLoading={isLoadingFeed}
                  loadingMessage={loadingMessage}
                  loadingElapsedSeconds={loadingElapsed}
                />

                {hasGeeSupport(selectedVariable.id as VariableId) && (
                  <div className="mt-4 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setIsGeeModalOpen(true)}
                      className="inline-flex items-center space-x-2 px-3.5 py-2 rounded-xl border border-ink-700 bg-ink-900 hover:bg-ink-800 text-xs font-semibold text-silver-100 transition-colors cursor-pointer"
                    >
                      <Code2 className="w-4 h-4 text-gold-400" aria-hidden />
                      <span>Generate GEE script</span>
                    </button>
                    <span className="ml-2 self-center text-[10px] text-silver-500">
                      Code Editor (JS) • earthengine-api (Python)
                    </span>
                  </div>
                )}
              </section>

              {/* Section 4: Statistical Significance Analysis */}
              <section className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
                      <Sparkles className="w-5 h-5 text-gold-400" aria-hidden />
                      <span>4. Statistical significance & rate of change</span>
                    </h2>
                    <p className="text-xs text-silver-500">
                      Seasonal Kendall trend test, Theil-Sen slope and regression, all corrected for month-to-month persistence
                    </p>
                  </div>

                  <button
                    onClick={() => {
                      setPhase2Handoff({
                        title: `${selectedVariable.name} (${selectedVariable.shortName})`,
                        variableId: selectedVariable.id,
                        unit: selectedVariable.unit,
                        regionName: selectedRegion.name,
                        dates: activePoints.map((p) => p.date),
                        values: activePoints.map((p) => p.raw),
                        provenanceTier,
                      });
                      setCurrentMode('phase2');
                    }}
                    className="inline-flex items-center space-x-2 px-3.5 py-2 rounded-xl border border-ink-700 bg-ink-900 hover:bg-ink-800 text-xs font-semibold text-silver-100 transition-colors cursor-pointer self-start sm:self-auto"
                  >
                    <Cpu className="w-4 h-4 text-gold-400" aria-hidden />
                    <span>Analyze in Earth Compute Lab (SARIMA / MCMC)</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden />
                  </button>
                </div>

                <StatsSummaryCard stats={trendStats} />
              </section>
            </div>

            </div>

          </div>
        )}

        {/* MODE 2: DATA DETECTIVE (Guided Student Missions) */}
        {currentMode === 'detective' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading detective mode...
              </div>
            }>
              <DetectiveMode />
            </React.Suspense>
          </div>
        )}

        {/* MODE 3: OPPOSITE TRENDS LAB */}
        {currentMode === 'contrast' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading contrast lab...
              </div>
            }>
              <RegionalContrastView />
            </React.Suspense>
          </div>
        )}

        {/* MODE 4: ENCYCLOPEDIA & MISSIONS DIRECTORY */}
        {currentMode === 'encyclopedia' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading encyclopedia...
              </div>
            }>
              <VariableEncyclopedia />
            </React.Suspense>
          </div>
        )}

        {/* MODE 5: CUSTOM DATA STUDIO & API */}
        {currentMode === 'upload' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading custom data studio...
              </div>
            }>
              <CustomDataUploader
                initialCoordinates={selectedRegion.coordinates}
                onAnalyzeCustomData={handleAnalyzeCustomData}
              />
            </React.Suspense>
          </div>
        )}

        {/* MODE 6: STATISTICAL ANALYSIS LAB */}
        {currentMode === 'lab' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading statistical analysis lab...
              </div>
            }>
              <StatisticalLab
                onSendToPhase2={(payload) => {
                  setPhase2Handoff({
                    title: payload.name,
                    dates: payload.dates,
                    values: payload.values,
                    provenanceTier: 'user_upload',
                  });
                  setCurrentMode('phase2');
                }}
              />
            </React.Suspense>
          </div>
        )}

        {/* MODE 7: EARTH COMPUTE LAB */}
        {currentMode === 'phase2' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading Earth Compute Lab...
              </div>
            }>
              <Phase2Lab
                initialHandoff={phase2Handoff}
                onClearHandoff={() => setPhase2Handoff(null)}
              />
            </React.Suspense>
          </div>
        )}

        {/* MODE 8: RASTER INTERPOLATION LAB */}
        {currentMode === 'interpolation' && (
          <div>
            <InterpolationLab onClose={() => setCurrentMode('explorer')} />
          </div>
        )}

        {/* MODE 9: IMAGERY SEARCH (STAC CATALOG) */}
        {currentMode === 'imagery' && (
          <div>
            <React.Suspense fallback={
              <div className="flex items-center justify-center p-16 text-silver-500 text-xs">
                Loading imagery search...
              </div>
            }>
              <ImagerySearchPanel
                onItemSelect={(item) => {
                  const coG = Object.values(item.assets)[0] ?? item.thumbnail;
                  setStatusMessage(
                    coG
                      ? `STAC scene selected: ${item.id} (${item.collection}) — COG asset: ${coG}`
                      : `STAC scene selected: ${item.id} (${item.collection}) — no COG asset available`
                  );
                  setCurrentMode('explorer');
                }}
              />
            </React.Suspense>
          </div>
        )}

      </main>

      {/* Export Report Modal */}
      <DataExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        region={selectedRegion}
        variable={selectedVariable}
        points={activePoints}
        stats={trendStats}
      />

      {/* GEE Script Generator Modal */}
      <GeeScriptModal
        isOpen={isGeeModalOpen}
        onClose={() => setIsGeeModalOpen(false)}
        region={selectedRegion}
        variable={selectedVariable}
        startDate={geeStartDate}
        endDate={geeEndDate}
      />

      {/* Footer */}
      <footer className="mt-12 bg-ink-900 border-t border-ink-700 py-8 px-4 text-xs text-silver-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <div className="flex items-center space-x-1.5 font-semibold">
              <Globe2 className="w-4 h-4 text-gold-400" aria-hidden />
              <span>
                <span className="text-silver-100">HERA</span><span className="text-gold-400">OCULUS</span>
              </span>
            </div>
            <span aria-hidden>•</span>
            <span>HeraOculus</span>
            <span aria-hidden>•</span>
            <span className="text-silver-300">Advanced Earth Science & Software</span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <span>Data: NASA POWER, MODIS, AIRS, GPM, MERRA-2, GLDAS</span>
            <span aria-hidden>•</span>
            <button
              onClick={() => setIsExportOpen(true)}
              className="text-gold-400 hover:text-silver-300 underline underline-offset-2"
            >
              Export dossier
            </button>
          </div>
        </div>
      </footer>

    </div>
  );
};
