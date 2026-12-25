import React from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import type { JobState } from '../../hooks/useJob';

/** Progress bar with a cancel button while a job runs, and its error afterwards. */
export const JobStatus: React.FC<{ job: JobState & { cancel: () => void } }> = ({ job }) => {
  if (job.error) {
    return (
      <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-900/40 bg-ink-900 p-3 text-sm text-red-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>{job.error}</span>
      </p>
    );
  }
  if (!job.running) return null;
  const percent = job.fraction === null ? null : Math.round(job.fraction * 100);
  return (
    <div role="status" className="space-y-2 rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-silver-300">
      <div className="flex items-center gap-2">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gold-400" aria-hidden />
        <span className="flex-1">{job.message}{percent !== null && ` ${percent}%`}</span>
        <button
          type="button"
          onClick={job.cancel}
          className="inline-flex items-center gap-1 rounded-lg border border-ink-700 px-2.5 py-1 text-xs font-semibold text-silver-100 hover:bg-ink-800"
        >
          <X className="h-3.5 w-3.5" aria-hidden /> Cancel
        </button>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
        <div
          className={`h-full rounded-full bg-gold-400 transition-[width] ${percent === null ? 'w-1/3 motion-safe:animate-pulse' : ''}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
};

export default JobStatus;
