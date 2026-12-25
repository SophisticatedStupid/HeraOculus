import React from 'react';

const BOX = 'w-full rounded-xl border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-silver-100';

export const RunButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ children, className = '', ...rest }) => (
  <button
    type="button"
    {...rest}
    className={`inline-flex items-center justify-center gap-2 rounded-xl bg-gold-400 px-4 py-2 text-sm font-semibold text-ink-950 transition-colors hover:bg-gold-300 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
  >
    {children}
  </button>
);

export function Choice<T extends string | number>({ label, value, options, onChange, help }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  help?: string;
}) {
  return (
    <label className="block min-w-0 space-y-1 text-xs font-medium text-silver-300">
      <span>{label}</span>
      <select className={BOX} value={value} onChange={(e) => onChange(options.find((o) => String(o.value) === e.target.value)!.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {help && <span className="block font-normal text-silver-500">{help}</span>}
    </label>
  );
}

export const NumberBox: React.FC<{ label: string; value: string; onChange: (v: string) => void; help?: string; step?: string }> = ({ label, value, onChange, help, step = 'any' }) => (
  <label className="block min-w-0 space-y-1 text-xs font-medium text-silver-300">
    <span>{label}</span>
    <input type="number" step={step} className={BOX} value={value} onChange={(e) => onChange(e.target.value)} />
    {help && <span className="block font-normal text-silver-500">{help}</span>}
  </label>
);

export const Controls: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-1 items-end gap-3 rounded-2xl border border-ink-700 bg-ink-900 p-4 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
);

export const Intro: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div>
    <h2 className="font-display text-xl font-semibold text-silver-100">{title}</h2>
    <p className="mt-1 max-w-3xl text-sm leading-relaxed text-silver-300">{children}</p>
  </div>
);
