import React from 'react';
import { FlaskConical } from 'lucide-react';

/** Shown wherever charts and statistics come from generated, not observed, data. */
export const SyntheticDataNotice: React.FC = () => (
  <div
    role="note"
    className="flex items-start gap-3 rounded-2xl border border-gold-400/50 bg-gold-400/10 p-4 text-xs leading-relaxed text-silver-100"
  >
    <FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" aria-hidden="true" />
    <p>
      <strong className="text-gold-300">Synthetic demonstration data.</strong> The series and statistics on this page
      are computer-generated with a preset trend and random noise. They are not satellite observations and must not be
      cited as evidence. For real data, use Explorer with a live source.
    </p>
  </div>
);
