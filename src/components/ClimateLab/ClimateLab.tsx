import React, { useState } from 'react';
import { MapPin } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';
import { Tabs } from '../ui/Tabs';
import { DAILY_DATASETS, DailyDataset } from '../../services/climate/daily';
import { Choice, NumberBox, RunButton } from '../ui/controls';
import { CropPanel } from './CropPanel';
import { DroughtPanel } from './DroughtPanel';
import { EtccdiPanel, SpellsPanel } from './ExtremesPanels';
import { CompoundPanel, CyclesPanel } from './LinkPanels';
import { AttributionPanel, ProjectionsPanel } from './FuturePanels';
import { CausalPanel } from './CausalPanel';
import { PanelProps, placeOf } from './shared';

export const CLIMATE_TABS: { id: string; label: string; Panel: React.FC<PanelProps> }[] = [
  { id: 'drought', label: 'Drought', Panel: DroughtPanel },
  { id: 'spells', label: 'Heatwaves', Panel: SpellsPanel },
  { id: 'extremes', label: 'Extremes indices', Panel: EtccdiPanel },
  { id: 'cycles', label: 'El Niño and cycles', Panel: CyclesPanel },
  { id: 'causes', label: 'Cause and effect', Panel: CausalPanel },
  { id: 'compound', label: 'Hot and dry', Panel: CompoundPanel },
  { id: 'future', label: 'Future climate', Panel: ProjectionsPanel },
  { id: 'attribution', label: 'Warming and odds', Panel: AttributionPanel },
  { id: 'crops', label: 'Crops', Panel: CropPanel },
];

/** The place every analysis uses, with a quick way to move it. */
export const PlaceBar: React.FC<{ explorer: Explorer; note?: string }> = ({ explorer, note }) => {
  const { region } = explorer;
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const isValid = lat !== '' && lon !== '' && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <MapPin className="mt-1 h-5 w-5 shrink-0 text-gold-400" aria-hidden />
        <div className="min-w-0">
          <p className="text-base font-semibold text-silver-100">{region.name}</p>
          <p className="text-xs text-silver-500">{note ?? 'Choose another place on the map in the Trend explorer, or enter coordinates here.'}</p>
        </div>
      </div>
      <div className="w-28"><NumberBox label="Latitude" value={lat} onChange={setLat} /></div>
      <div className="w-28"><NumberBox label="Longitude" value={lon} onChange={setLon} /></div>
      <RunButton disabled={!isValid} onClick={() => { explorer.selectCoordinates(Number(lat), Number(lon)); setLat(''); setLon(''); }}>Go</RunButton>
    </div>
  );
};

export const ClimateLab: React.FC<{ explorer: Explorer; tab?: string; onTab: (tab: string) => void }> = ({ explorer, tab, onTab }) => {
  const active = CLIMATE_TABS.find((t) => t.id === tab) ?? CLIMATE_TABS[0];
  const [dataset, setDataset] = useState<DailyDataset>('merra2');
  const { region } = explorer;
  if (region.hasCoordinates === false) {
    return <p className="rounded-2xl border border-ink-700 bg-ink-900 p-5 text-sm text-silver-300">Your uploaded series has no coordinates. Choose a place in the Trend explorer first.</p>;
  }
  return (
    <div className="space-y-5">
      <PlaceBar
        explorer={explorer}
        note={region.country ? 'Daily data are read for one grid cell inside this area; only "Future climate" and "Crops" use all of it.' : undefined}
      />
      {active.id !== 'causes' && <div className="max-w-md">
        <Choice
          label="Daily weather data"
          value={dataset}
          onChange={setDataset}
          options={(Object.keys(DAILY_DATASETS) as DailyDataset[]).map((v) => ({ value: v, label: DAILY_DATASETS[v] }))}
          help="A result that holds in both datasets deserves far more trust."
        />
      </div>}
      <Tabs tabs={CLIMATE_TABS} active={active.id} onChange={onTab} />
      <active.Panel place={placeOf(region, dataset)} />
    </div>
  );
};

export default ClimateLab;
