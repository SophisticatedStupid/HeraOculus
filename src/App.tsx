import React, { Suspense, useEffect, useRef, useState } from 'react';
import { APP_MODES, AppMode, DataFeedSource, Navbar } from './components/Navbar';
import { AppFooter } from './components/AppFooter';
import { DataExportModal } from './components/DataExportModal';
import { ExplorerView } from './components/Explorer/ExplorerView';
import { GeeScriptModal } from './components/GeeScriptModal';
import { useExplorer } from './hooks/useExplorer';
import { EARTH_VARIABLES } from './services/nasaData';
import type { Phase2SeriesHandoff } from './services/phase2Api';
import { storeRecord } from './services/results';
import { trendRecord } from './services/trendRecord';
import { decodeView, ViewState } from './services/viewLink';
import { hasSeenTour, markTourSeen, Tour } from './components/Tour';

const DetectiveMode = React.lazy(() => import('./components/DetectiveMode').then((m) => ({ default: m.DetectiveMode })));
const RegionalContrastView = React.lazy(() => import('./components/RegionalContrastView').then((m) => ({ default: m.RegionalContrastView })));
const VariableEncyclopedia = React.lazy(() => import('./components/VariableEncyclopedia').then((m) => ({ default: m.VariableEncyclopedia })));
const CustomDataUploader = React.lazy(() => import('./components/CustomDataUploader').then((m) => ({ default: m.CustomDataUploader })));
const StatisticalLab = React.lazy(() => import('./components/StatisticalLab/StatisticalLab'));
const Phase2Lab = React.lazy(() => import('./components/Phase2Lab/Phase2Lab').then((m) => ({ default: m.Phase2Lab })));
const InterpolationLab = React.lazy(() => import('./components/InterpolationLab').then((m) => ({ default: m.InterpolationLab })));
const ImagerySearchPanel = React.lazy(() => import('./components/ImagerySearchPanel').then((m) => ({ default: m.ImagerySearchPanel })));

const ClimateLab = React.lazy(() => import('./components/ClimateLab/ClimateLab'));
const MapLab = React.lazy(() => import('./components/Maps/MapLab'));
const AskPanel = React.lazy(() => import('./components/Share/AskPanel'));
const FiguresPage = React.lazy(() => import('./components/Figures/FiguresPage'));
const SharePanel = React.lazy(() => import('./components/Share/SharePanel'));
const DataCheck = React.lazy(() => import('./components/Evidence/DataCheck'));

const linkedView = () => decodeView(window.location.hash, APP_MODES, EARTH_VARIABLES.map((v) => v.id));

export const App: React.FC = () => {
  const [initial] = useState(linkedView);
  const explorer = useExplorer(initial);
  const { region, variable, points, stats, feed } = explorer;
  const [mode, setMode] = useState<AppMode>(initial?.mode ?? 'explorer');
  const [tab, setTab] = useState<string | undefined>(initial?.tab);
  const [handoff, setHandoff] = useState<Phase2SeriesHandoff | null>(null);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isGeeOpen, setIsGeeOpen] = useState(false);
  const [isTouring, setIsTouring] = useState(false);
  const [offerTour, setOfferTour] = useState(() => !initial && !hasSeenTour());
  const endTourOffer = () => {
    markTourSeen();
    setOfferTour(false);
  };
  const startTour = () => {
    endTourOffer();
    setIsTouring(true);
  };

  // The trend on screen is a result like any other: reports, projects and questions use it.
  useEffect(() => {
    const record = explorer.isLoading ? null : trendRecord(region, variable, points, stats);
    if (record) storeRecord(record);
  }, [explorer.isLoading, points, stats]);

  // What a link or a saved project brings back. From Ask and Share that is the explorer behind them.
  const view: ViewState = {
    mode: mode === 'ask' || mode === 'share' ? 'explorer' : mode,
    variable: variable.id,
    place: region.country ? { kind: 'area', id: region.country.id, name: region.name } : { kind: 'pixel', lat: region.coordinates[0], lon: region.coordinates[1], name: region.name },
    tab: mode === 'climate' || mode === 'maps' || mode === 'evidence' ? tab : undefined,
  };
  const goTo = (next: { mode: AppMode; tab?: string }) => {
    setTab(next.tab);
    setMode(next.mode);
    window.scrollTo({ top: 0 });
  };

  // After an upload, open the explorer at the first thing worth looking at.
  const variableSectionRef = useRef<HTMLElement | null>(null);
  const mapSectionRef = useRef<HTMLElement | null>(null);
  const scrollTarget = useRef<React.RefObject<HTMLElement | null> | null>(null);
  useEffect(() => {
    const target = scrollTarget.current;
    if (mode !== 'explorer' || !target) return;
    scrollTarget.current = null;
    requestAnimationFrame(() => target.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [mode, region]);

  const openLab = (next: Phase2SeriesHandoff) => {
    setHandoff(next);
    setMode('phase2');
  };

  const years = /^(\d{4})-(\d{4})$/.exec(feed.actualRange ?? '');
  const feedSource: DataFeedSource = region.id.startsWith('csv_')
    ? 'csv'
    : feed.points.length === 0 && !explorer.isLoading
      ? 'none'
      : feed.tier === 'satellite_observation'
        ? 'satellite'
        : 'reanalysis';

  return (
    <div className="flex min-h-screen flex-col bg-ink-950 text-silver-100 selection:bg-gold-400/30 selection:text-ink-950">
      <Navbar
        currentMode={mode}
        onSelectMode={setMode}
        onOpenExport={() => setIsExportOpen(true)}
        dataFeedSource={feedSource}
        selectedRegionName={region.name}
        isLoadingFeed={explorer.isLoading}
        onStartTour={startTour}
      />

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-8 p-4 sm:p-6 lg:p-8">
        {offerTour && (
          <p className="flex flex-wrap items-center gap-3 rounded-2xl border border-gold-400/40 bg-ink-900 p-4 text-sm text-silver-100">
            <span className="flex-1 basis-60">New here? A short tour shows the way from a place on the map to a finished report.</span>
            <button type="button" onClick={startTour} className="rounded-lg bg-gold-400 px-3 py-1.5 font-semibold text-ink-950">Start the tour</button>
            <button type="button" onClick={endTourOffer} className="rounded-lg px-2 py-1.5 text-silver-300 hover:text-silver-100">No, thanks</button>
          </p>
        )}
        <Suspense fallback={<div className="flex items-center justify-center p-16 text-sm text-silver-500">Loading...</div>}>
          {mode === 'explorer' && (
            <ExplorerView
              explorer={explorer}
              variableSectionRef={variableSectionRef}
              mapSectionRef={mapSectionRef}
              onOpenEncyclopedia={() => {
                setMode('encyclopedia');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onOpenGee={() => setIsGeeOpen(true)}
              onAnalyzeInLab={() =>
                openLab({
                  title: `${variable.name} (${variable.shortName})`,
                  variableId: variable.id,
                  unit: variable.unit,
                  regionName: region.name,
                  dates: points.map((p) => p.date),
                  values: points.map((p) => p.raw),
                  provenanceTier: feed.tier,
                })
              }
            />
          )}
          {mode === 'climate' && <ClimateLab explorer={explorer} tab={tab} onTab={setTab} />}
          {mode === 'maps' && <MapLab explorer={explorer} tab={tab} onTab={setTab} />}
          {mode === 'evidence' && <DataCheck explorer={explorer} tab={tab} onTab={setTab} />}
          {mode === 'ask' && <AskPanel onOpen={goTo} />}
          {mode === 'figures' && <FiguresPage explorer={explorer} onOpenExplorer={() => goTo({ mode: 'explorer' })} />}
          {mode === 'share' && (
            <SharePanel
              explorer={explorer}
              view={view}
              onOpenView={(v) => {
                void explorer.openView(v);
                goTo(v);
              }}
              tab={tab}
              onTab={setTab}
            />
          )}
          {mode === 'detective' && <DetectiveMode />}
          {mode === 'contrast' && <RegionalContrastView />}
          {mode === 'encyclopedia' && <VariableEncyclopedia />}
          {mode === 'upload' && (
            <CustomDataUploader
              initialCoordinates={region.coordinates}
              onAnalyzeCustomData={(next, ...rest) => {
                scrollTarget.current = next.hasCoordinates === false ? variableSectionRef : mapSectionRef;
                explorer.showCustomData(next, ...rest);
                setMode('explorer');
              }}
            />
          )}
          {mode === 'lab' && (
            <StatisticalLab
              onSendToPhase2={({ name, dates, values }) => openLab({ title: name, dates, values, provenanceTier: 'user_upload' })}
            />
          )}
          {mode === 'phase2' && <Phase2Lab initialHandoff={handoff} onClearHandoff={() => setHandoff(null)} />}
          {mode === 'interpolation' && <InterpolationLab onClose={() => setMode('explorer')} />}
          {mode === 'imagery' && (
            <ImagerySearchPanel
              onItemSelect={(item) => {
                const asset = Object.values(item.assets)[0] ?? item.thumbnail;
                explorer.setStatusMessage(
                  `STAC scene selected: ${item.id} (${item.collection}), ${asset ? `COG asset: ${asset}` : 'no COG asset available'}`
                );
                setMode('explorer');
              }}
            />
          )}
        </Suspense>
      </main>

      <DataExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        onOpenFigures={() => { setIsExportOpen(false); goTo({ mode: 'figures' }); }}
        region={region}
        variable={variable}
        points={points}
        stats={stats}
      />
      <GeeScriptModal
        // New dates whenever a series with another range is loaded.
        key={feed.actualRange}
        isOpen={isGeeOpen}
        onClose={() => setIsGeeOpen(false)}
        region={region}
        variable={variable}
        startDate={years ? `${years[1]}-01-01` : ''}
        endDate={years ? `${years[2]}-12-31` : ''}
      />
      {isTouring && <Tour onMode={setMode} onClose={() => setIsTouring(false)} />}
      <AppFooter onExport={() => setIsExportOpen(true)} />
    </div>
  );
};
