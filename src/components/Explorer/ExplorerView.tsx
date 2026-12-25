import React, { useEffect, useRef } from 'react';
import { ArrowRight, BookOpen, Code2, Compass, Cpu, Database, Satellite, Sparkles } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';
import { hasGeeSupport } from '../../services/gee/datasetMap';
import { HOTSPOT_REGIONS } from '../../services/nasaData';
import { storeRecord } from '../../services/results';
import { trendRecord } from '../../services/trendRecord';
import { captureCharts } from '../ui/ResultCard';
import { AreaSelector } from '../AreaSelector';
import { EarthMap } from '../EarthMap';
import { PlainEnglishSummary } from '../PlainEnglishSummary';
import { StatsSummaryCard } from '../StatsSummaryCard';
import { TimeSeriesChart } from '../TimeSeriesChart';
import { VariableSelector } from '../VariableSelector';
import { DataStateBanner } from './DataStateBanner';

interface ExplorerViewProps {
  explorer: Explorer;
  /** Scroll targets, so other tabs can open the page at the right place. */
  variableSectionRef: React.RefObject<HTMLElement | null>;
  mapSectionRef: React.RefObject<HTMLElement | null>;
  onOpenEncyclopedia: () => void;
  onOpenGee: () => void;
  onAnalyzeInLab: () => void;
}

/** Trend explorer: choose a variable and a place, see its series and whether the change is real. */
export const ExplorerView: React.FC<ExplorerViewProps> = ({
  explorer,
  variableSectionRef: section2Ref,
  mapSectionRef: section1Ref,
  onOpenEncyclopedia,
  onOpenGee,
  onAnalyzeInLab,
}) => {
  const { region, variable, points, stats } = explorer;
  const section3Ref = useRef<HTMLElement | null>(null);
  // Adds the chart to the filed result, once it has drawn.
  useEffect(() => {
    const record = explorer.isLoading ? null : trendRecord(region, variable, points, stats);
    if (!record) return;
    const timer = setTimeout(() => section3Ref.current && storeRecord(record, captureCharts(section3Ref.current)), 1500);
    return () => clearTimeout(timer);
  }, [explorer.isLoading, points, stats]);
  return (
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
              MODIS • VIIRS • AIRS • OMI • GPM • MERRA-2 • GLDAS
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
                onClick={() => explorer.selectHotspot(r)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  region.id === r.id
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

      <DataStateBanner explorer={explorer} />

          {/* Section 2: Earth Science Variable Selector */}
      <section ref={section2Ref} data-tour="variable" className="space-y-3 scroll-mt-24">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
              <Satellite className="w-5 h-5 text-gold-400" aria-hidden />
              <span>1. Select Earth science variable & mission</span>
            </h2>
            <p className="text-xs text-silver-500">
              Choose from satellite-measured parameters and reanalysis models to identify directional trends.{' '}
              <button
                type="button"
                onClick={() => {
                  onOpenEncyclopedia();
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
          selectedVariableId={variable.id}
          onSelectVariable={(v) => {
            explorer.selectVariable(v);
            requestAnimationFrame(() => {
              section3Ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
          }}
          recommendedVariableId={region.primaryVariable}
        />
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
      <div className="lg:col-span-2">
      {/* Section 1: Global Interactive Map */}
        <section ref={section1Ref} data-tour="place" className="space-y-3 scroll-mt-24">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-silver-100 flex items-center space-x-2">
                <Compass className="w-5 h-5 text-gold-400" aria-hidden />
                <span>2. Select region of interest</span>
              </h2>
              <p className="text-xs text-silver-500">
                {explorer.areaMode === 'country'
                  ? 'Click an area on the map, or choose it from the list, to average the data over all of it'
                  : 'Click any marker on the globe or click ANY geographic coordinates to query NASA observations'}
              </p>
            </div>
          </div>

          <AreaSelector explorer={explorer} />

          <div className="max-h-[420px] lg:max-h-none overflow-hidden rounded-2xl">
            <EarthMap
              selectedRegion={region}
              onSelectRegion={explorer.selectHotspot}
              onSelectCustomCoordinates={explorer.selectCoordinates}
              countries={explorer.areaSet?.areas ?? null}
              countryMode={explorer.areaMode === 'country'}
              onSelectCountry={explorer.selectArea}
            />
          </div>
          {region.country && !explorer.isLoading && stats.statusMessage && (
            <p role="status" className="text-xs leading-relaxed text-silver-300">{stats.statusMessage}</p>
          )}
        </section>
      </div>

      {/* Section 3 & 4: Time series + stats */}
      <div className="lg:col-span-3 space-y-6">
        {/* Section 3: Time Series Visualization */}
        <section ref={section3Ref} data-tour="result" className="space-y-3 scroll-mt-24">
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
            stats={stats}
            variable={variable}
            region={region}
          />

          <TimeSeriesChart
            points={points}
            variable={variable}
            regionName={region.name}
            stats={stats}
            isLoading={explorer.isLoading}
            loadingMessage={explorer.loading?.message}
            loadingElapsedSeconds={explorer.loadingSeconds}
            loadingFraction={explorer.loading?.fraction ?? null}
            onCancelLoading={explorer.cancelLoading}
          />

          {hasGeeSupport(variable.id) && (
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => onOpenGee()}
                className="inline-flex items-center space-x-2 px-3.5 py-2 rounded-xl border border-ink-700 bg-ink-900 hover:bg-ink-800 text-xs font-semibold text-silver-100 transition-colors cursor-pointer"
              >
                <Code2 className="w-4 h-4 text-gold-400" aria-hidden />
                <span>Generate GEE script</span>
              </button>
              <span className="ml-2 self-center text-xs text-silver-500">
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
              type="button"
              onClick={onAnalyzeInLab}
              className="inline-flex items-center space-x-2 px-3.5 py-2 rounded-xl border border-ink-700 bg-ink-900 hover:bg-ink-800 text-xs font-semibold text-silver-100 transition-colors cursor-pointer self-start sm:self-auto"
            >
              <Cpu className="w-4 h-4 text-gold-400" aria-hidden />
              <span>Analyze in Earth Compute Lab (SARIMA / MCMC)</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </button>
          </div>

          <StatsSummaryCard stats={stats} />
        </section>
      </div>

      </div>

    </div>
  );
};

export default ExplorerView;
