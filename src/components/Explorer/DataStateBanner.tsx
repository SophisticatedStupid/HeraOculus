import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { Explorer } from '../../hooks/useExplorer';

/** Says why no trend is shown; renders nothing once there is one. */
export const DataStateBanner: React.FC<{ explorer: Explorer }> = ({ explorer }) => {
  const { dataState: state, region, variable, stats, analysis, feed, retry } = explorer;
  if (state === 'ready') return null;
  const isUpload = region.id.startsWith('csv_');
  return (
    <div className={`rounded-2xl border p-5 sm:p-6 ${
      state === 'error'
        ? 'bg-ink-900 border-red-900/40'
        : state === 'unavailable'
          ? 'bg-ink-900 border-gold-400/30'
          : 'bg-ink-900 border-ink-700'
    }`}>
      <div className="flex items-start gap-3">
        <div className={`flex-shrink-0 rounded-lg p-2 ${
          state === 'error' ? 'bg-red-500/10' :
          state === 'unavailable' ? 'bg-gold-400/10' :
          'bg-ink-950'
        }`}>
          <AlertCircle className={`h-5 w-5 ${
            state === 'error' ? 'text-red-400' :
            state === 'unavailable' ? 'text-gold-300' :
            'text-silver-500'
          }`} />
        </div>
        <div className="flex-1 space-y-1">
          <h3 className={`font-semibold ${
            state === 'error' ? 'text-red-200' : 'text-silver-100'
          }`}>
            {state === 'loading' && 'Loading data feed...'}
            {state === 'empty' && 'No data right now'}
            {state === 'unavailable' && 'Insufficient data for trend analysis'}
            {state === 'error' && 'Data unavailable'}
          </h3>
          <p className="text-xs sm:text-sm text-silver-300 leading-relaxed">
            {state === 'loading' && (
              'Asking the source for the record of this place. This usually takes a few seconds, and up to a minute for data read from NASA maps.'
            )}
            {state === 'empty' && feed.statusMessage}
            {state === 'empty' && !feed.statusMessage && (
              <>
                No observations were returned for <strong className="text-silver-100">{variable.name}</strong> at <strong className="text-silver-100">{region.name}</strong>.
                Try selecting a different region or variable from the sections below.
              </>
            )}
            {state === 'unavailable' && (
              <>
                Only <strong className="text-silver-100">{analysis.validation?.validCount ?? stats.sampleCount}</strong> valid observations were found for {variable.name} at {region.name},
                but a minimum of <strong className="text-gold-300">{analysis.validation?.minRequired ?? 2}</strong> is required to compute a statistically meaningful trend.
                Try selecting a different region or variable, or choose a longer time window.
              </>
            )}
            {state === 'error' && (
              analysis.explanation ?? 'Unable to retrieve or validate the requested data. The error has been logged; try a different selection.'
            )}
          </p>
          {state !== 'loading' && !isUpload && (
            <button type="button" onClick={retry} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800">
              <RefreshCw className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Try again
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default DataStateBanner;
