import React, { Suspense, useEffect, useRef, useState } from 'react';
import { APP_MODES, AppMode, DataFeedSource, Navbar } from './components/Navbar';
import { AppFooter } from './components/AppFooter';
import { DataExportModal } from './components/DataExportModal';
import { ExplorerView } from './components/Explorer/ExplorerView';
import { GeeScriptModal } from './components/GeeScriptModal';
import { useExplorer } from './hooks/useExplorer';
import { EARTH_VARIABLES } from './services/nasaData';
import type { Phase2SeriesHandoff } from './services/phase2Api';
import { decodeView } from './services/viewLink';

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
    : feed.tier === 'satellite_observation'
      ? 'satellite'
      : feed.isLive || region.country // an area is never shown with synthetic data
        ? 'reanalysis'
        : 'calibrated';

  return (
    <div className="flex min-h-screen flex-col bg-ink-950 text-silver-100 selection:bg-gold-400/30 selection:text-ink-950">
      <Navbar
        currentMode={mode}
        onSelectMode={setMode}
        onOpenExport={() => setIsExportOpen(true)}
        dataFeedSource={feedSource}
        selectedRegionName={region.name}
        isLoadingFeed={explorer.isLoading}
      />

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-8 p-4 sm:p-6 lg:p-8">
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
      <AppFooter onExport={() => setIsExportOpen(true)} />
    </div>
  );
};
