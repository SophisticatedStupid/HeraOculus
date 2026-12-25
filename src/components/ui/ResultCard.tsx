import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, Table2 } from 'lucide-react';
import { AnalysisRecord, fileName, recordCsv, saveFile, storeRecord } from '../../services/results';
import { FigureContext } from './SeriesChart';
import { tokens } from '../../theme/tokens';

const show = (v: string | number | null) => (v === null ? '' : typeof v === 'number' ? (Number.isFinite(v) ? String(+v.toPrecision(6)) : '') : v);

/** Copies of the charts on the dark background they were drawn for. */
export function captureCharts(root: HTMLElement): string[] {
  return [...root.querySelectorAll('canvas')].flatMap((source) => {
    if (source.width === 0 || source.height === 0) return [];
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const context = copy.getContext('2d');
    if (!context) return [];
    context.fillStyle = tokens.ink900;
    context.fillRect(0, 0, copy.width, copy.height);
    context.drawImage(source, 0, 0);
    try {
      return [copy.toDataURL('image/png')];
    } catch {
      return []; // a map with tiles from another site cannot be copied
    }
  });
}

/** One finished analysis: findings, charts, table, method and limits. It also files the record for reports. */
export const ResultCard: React.FC<{ record: AnalysisRecord; children?: React.ReactNode }> = ({ record, children }) => {
  const root = useRef<HTMLElement | null>(null);
  const [showTable, setShowTable] = useState(false);
  useEffect(() => {
    storeRecord(record);
    // The charts draw just after this component does.
    const timer = setTimeout(() => root.current && storeRecord(record, captureCharts(root.current)), 400);
    return () => clearTimeout(timer);
  }, [record]);

  const { columns, rows } = record.table;
  return (
    <article ref={root} className="space-y-4 rounded-2xl border border-ink-700 bg-ink-900 p-4 sm:p-5">
      <header>
        <h3 className="font-display text-lg font-semibold text-silver-100">{record.title}</h3>
        <p className="text-sm text-silver-500">{record.place}</p>
      </header>
      {record.warning && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-gold-400 bg-ink-950 p-3 text-sm leading-relaxed text-silver-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gold-400" aria-hidden /> {record.warning}
        </p>
      )}
      <ul className="space-y-1.5 text-sm leading-relaxed text-silver-100">
        {record.findings.map((f) => <li key={f}>{f}</li>)}
      </ul>
      <FigureContext.Provider value={`${record.place}. Data: ${[record.source, record.dataVersion, record.downloadedAt && `downloaded ${record.downloadedAt.slice(0, 10)}`].filter(Boolean).join('; ')}.`}>
        {children}
      </FigureContext.Provider>
      {record.limits.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-gold-400/25 bg-ink-950 p-3 text-xs leading-relaxed text-silver-300">
          {record.limits.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-expanded={showTable} onClick={() => setShowTable((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800">
          <Table2 className="h-3.5 w-3.5 text-gold-400" aria-hidden /> {showTable ? 'Hide' : 'Show'} the numbers
        </button>
        <button type="button" onClick={() => saveFile(`${fileName(record.kind, record.place)}.csv`, recordCsv(record), 'text/csv;charset=utf-8')} className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-1.5 text-xs font-semibold text-silver-100 hover:bg-ink-800">
          <Download className="h-3.5 w-3.5 text-gold-400" aria-hidden /> Download CSV
        </button>
      </div>
      {showTable && (
        <div className="max-h-96 overflow-auto rounded-xl border border-ink-700">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="sticky top-0 bg-ink-800 text-silver-300">
              <tr>{columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 font-semibold">{c}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-t border-ink-700 text-silver-100">{row.map((v, j) => <td key={j} className="px-3 py-1.5">{show(v)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details className="text-xs leading-relaxed text-silver-500">
        <summary className="cursor-pointer font-semibold text-silver-300">Method, sources and data version</summary>
        <div className="mt-2 space-y-2">
          <p>{record.method}</p>
          <p>
            Data: {record.source}. Version: {record.dataVersion ?? 'not stated by the source'}.
            {record.downloadedAt && ` Downloaded ${record.downloadedAt.slice(0, 10)}.`}
          </p>
          <ul className="list-disc space-y-1 pl-4">{record.references.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      </details>
    </article>
  );
};

export default ResultCard;
