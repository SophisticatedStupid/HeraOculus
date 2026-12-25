import React, { useMemo, useState } from 'react';
import type { Explorer } from '../../hooks/useExplorer';
import { captionFor, chartsFor } from '../../services/figures/charts';
import { fileName } from '../../services/results';
import { Intro } from '../ui/controls';
import { FigureStudio } from './FigureStudio';

const WET = new Set(['precip', 'precip_sat', 'soil_moist', 'soil_moist_top', 'soil_moist_prof', 'humidity', 'specific_humidity', 'evapo', 'ndvi', 'evi', 'streamflow', 'snow_depth', 'snow_precip', 'sea_level']);
const WHAT_FIRST = ['series', 'cycle', 'months', 'heatmap'];

/** Builds a figure for a paper from the series in the Trend explorer. */
export const FiguresPage: React.FC<{ explorer: Explorer; onOpenExplorer: () => void }> = ({ explorer, onOpenExplorer }) => {
  const { region, variable, points, stats, dataState, isLoading } = explorer;
  const [chosen, setChosen] = useState<string[]>(WHAT_FIRST);
  const ready = dataState === 'ready' && !isLoading;
  const data = useMemo(() => ({ region, variable, points, stats }), [region, variable, points, stats]);
  const charts = useMemo(() => (ready ? chartsFor(data) : []), [ready, data]);
  const shown = useMemo(() => chosen.flatMap((id) => charts.filter((c) => c.id === id)), [chosen, charts]);
  const build = useMemo(() => (shown.length ? (palette: Parameters<typeof shown[number]['build']>[0]) => shown.map((c) => c.build(palette)) : null), [shown]);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <div className="space-y-5">
      <Intro title="Figures for papers">
        Choose charts and download them at the size, resolution and text size a journal asks for. They show {variable.name} at {region.name}.{' '}
        <button type="button" onClick={onOpenExplorer} className="font-semibold text-gold-400 underline-offset-2 hover:underline">Change place or variable</button>
      </Intro>
      {charts.length === 0 ? (
        <p role="status" className="rounded-xl border border-ink-700 bg-ink-900 p-4 text-sm text-silver-300">
          {isLoading ? 'The data are still loading.' : 'There are no data to draw. Open the Trend explorer and choose a place with data; figures need at least 24 months.'}
        </p>
      ) : (
        <>
          <fieldset className="rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <legend className="px-1 text-sm font-semibold text-silver-100">Charts, in the order you tick them</legend>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {charts.map((c) => {
                const at = shown.findIndex((s) => s.id === c.id);
                return (
                  <label key={c.id} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-ink-700 bg-ink-950 p-3 hover:bg-ink-800">
                    <input type="checkbox" checked={at >= 0} onChange={() => toggle(c.id)} className="mt-0.5 h-4 w-4 accent-gold-400" />
                    <span className="min-w-0 text-xs text-silver-500">
                      <span className="block text-sm font-semibold text-silver-100">{at >= 0 && shown.length > 1 && <span className="text-gold-400">({String.fromCharCode(97 + at)}) </span>}{c.name}</span>
                      {c.help}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <FigureStudio build={build} caption={shown.length ? captionFor(shown, data) : ''} name={fileName(variable.id, region.name).replace('HeraOculus_', '')} meaning={WET.has(variable.id) ? 'wet' : 'warm'} />
        </>
      )}
    </div>
  );
};

export default FiguresPage;
