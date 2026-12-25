import React, { useMemo, useRef, useState } from 'react';
import { Bar, Line, Scatter } from 'react-chartjs-2';
import { AlertTriangle, Download, Loader2, Play, Upload } from 'lucide-react';
import { buildMlRequest, findCoordinates, MAX_ML_COLUMNS, MAX_ML_ROWS, MlSetup, predictionsCsv, usableColumns } from '../../services/autoMl';
import { ParsedTable, parseTable } from '../../services/csvTable';
import { AutoMlResponse, phase2Api } from '../../services/phase2Api';
import { Button } from '../ui/Button';
import { CHART_AXIS_LABEL, CHART_AXIS_TICK, CHART_GRID, CHART_GRID_SOFT, CHART_LEGEND, CHART_SERIES, InfoBanner, MetricTile, Phase2ErrorAlert } from './shared';

const SAMPLE = { url: '/data/ml_sample_dhaka.csv', name: 'Dhaka monthly weather (NASA POWER, 1995-2025)', target: 'rain_class', leavesOut: ['rainfall_mm'] };

const card = 'bg-ink-900/90 border border-ink-700 rounded-2xl p-4';
const field = 'w-full px-2.5 py-2 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100';

const number = (v: number) => (Math.abs(v) >= 1000 || (v !== 0 && Math.abs(v) < 0.001) ? v.toExponential(2) : String(+v.toPrecision(3)));
const range = (ci: [number, number] | null, format: (v: number) => string) =>
  ci ? `95% range ${format(ci[0])} to ${format(ci[1])}` : 'Too little test data for a range';
const pct = (v: number) => `${v.toFixed(0)}%`;

function verdictText(r: AutoMlResponse): string {
  const guess = `"${r.baseline.toLowerCase()}"`;
  return {
    better: `The model clearly beats a simple guess (${guess}).`,
    worse: `The model does worse than a simple guess (${guess}). It should not be used.`,
    no_clear_difference: `The model is not clearly better than a simple guess (${guess}), so the score alone is not evidence of skill.`,
    unclear: 'There is too little independent test data to say whether the model beats a simple guess.',
  }[r.verdict];
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

const axis = (title: string, soft = false) => ({
  title: { display: true, text: title, color: CHART_AXIS_LABEL },
  ticks: { color: CHART_AXIS_TICK, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 },
  grid: { color: soft ? CHART_GRID_SOFT : CHART_GRID },
});

const Results: React.FC<{ result: AutoMlResponse }> = ({ result: r }) => {
  const tests = [...r.test_predictions].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.row - b.row);
  const oneRowPerDate = r.split === 'time' && new Set(tests.map((t) => t.date)).size === tests.length;
  const top = r.importance.slice(0, 10);
  return (
    <div className="space-y-4">
      <section className={`${card} space-y-3`} aria-live="polite">
        <h3 className="text-base font-bold text-silver-100">
          {r.best_model}, predicting {r.target}
        </h3>
        <p className={`text-sm ${r.verdict === 'better' ? 'text-gold-400' : 'text-silver-100'}`}>{verdictText(r)}</p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {r.task === 'classification' ? (
            <>
              <MetricTile label="Accuracy on unseen data" value={pct(r.metrics.accuracy_pct)} sub={range(r.metrics.accuracy_ci, pct)} accent="text-gold-400" />
              <MetricTile label="Simple guess" value={pct(r.metrics.baseline_accuracy_pct)} sub={r.baseline} />
              <MetricTile label="Balanced accuracy" value={pct(r.metrics.balanced_accuracy_pct)} sub={range(r.metrics.balanced_accuracy_ci, pct)} title="The average of the accuracy in each category, so common categories do not dominate" />
              <MetricTile label="Rows" value={`${r.n_test} tested`} sub={`${r.n_train} used for training`} />
            </>
          ) : (
            <>
              <MetricTile label="Variation explained (R²)" value={pct(100 * r.metrics.r2)} sub={range(r.metrics.r2_ci, (v) => pct(100 * v))} accent="text-gold-400" />
              <MetricTile label="Typical error (RMSE)" value={number(r.metrics.rmse)} sub={range(r.metrics.rmse_ci, number)} />
              <MetricTile label="Error compared with a simple guess" value={`${Math.abs(r.metrics.improvement_pct).toFixed(0)}% ${r.metrics.improvement_pct >= 0 ? 'lower' : 'higher'}`} sub={`Guess: RMSE ${number(r.metrics.baseline_rmse)}`} />
              <MetricTile label="Rows" value={`${r.n_test} tested`} sub={`${r.n_train} used for training`} />
            </>
          )}
        </div>
        <p className="text-xs text-silver-300">{r.split_description}</p>
        {r.cautions.map((c) => (
          <p key={c} className="flex items-start gap-2 text-xs text-gold-300">
            <AlertTriangle className="w-4 h-4 shrink-0" /> {c}
          </p>
        ))}
        {r.notes.map((n) => (
          <p key={n} className="text-xs text-silver-500">{n}</p>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => download(`${r.target}_predictions.csv`, predictionsCsv(r), 'text/csv')}>
            <Download className="w-4 h-4" /> Predictions (CSV)
          </Button>
          <Button onClick={() => download(`${r.target}_model_report.json`, JSON.stringify(r, null, 2), 'application/json')}>
            <Download className="w-4 h-4" /> Full report (JSON)
          </Button>
        </div>
        {r.new_predictions.length > 0 && (
          <p className="text-xs text-silver-300">
            {r.new_predictions.length} rows had no value for {r.target}. Their predictions are in the CSV, marked "blank target".
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className={card}>
          <h4 className="text-sm font-bold text-silver-100 mb-3">{r.task === 'classification' ? 'Actual and predicted categories' : 'Actual and predicted values'}</h4>
          {r.task === 'classification' ? (
            <div className="overflow-x-auto">
              <table className="text-xs text-silver-300">
                <thead>
                  <tr>
                    <th className="p-2 text-left font-semibold">Actual</th>
                    {r.confusion.labels.map((l) => (
                      <th key={l} className="p-2 text-right font-semibold">Predicted {l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.confusion.counts.map((row, i) => (
                    <tr key={r.confusion.labels[i]} className="border-t border-ink-700">
                      <th className="p-2 text-left font-semibold text-silver-100">{r.confusion.labels[i]}</th>
                      {row.map((n, j) => (
                        <td key={j} className={`p-2 text-right tabular-nums ${i === j ? 'text-gold-400 font-bold' : ''}`}>{n}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="h-72">
              {oneRowPerDate ? (
                <Line
                  data={{
                    labels: tests.map((t) => t.date),
                    datasets: [
                      { label: 'Actual', data: tests.map((t) => t.actual as number), borderColor: CHART_SERIES.silver500, borderWidth: 2, pointRadius: 0 },
                      { label: 'Predicted', data: tests.map((t) => t.predicted as number), borderColor: CHART_SERIES.gold400, borderWidth: 2, borderDash: [5, 3], pointRadius: 0 },
                    ],
                  }}
                  options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: CHART_LEGEND }, scales: { x: axis('Test dates', true), y: axis(r.target) } }}
                />
              ) : (
                <Scatter
                  data={{
                    datasets: [
                      { label: 'Test rows', data: tests.map((t) => ({ x: t.actual as number, y: t.predicted as number })), backgroundColor: CHART_SERIES.gold400, pointRadius: 2.5 },
                      {
                        label: 'Perfect prediction',
                        data: [Math.min, Math.max].map((f) => f(...tests.map((t) => t.actual as number))).map((v) => ({ x: v, y: v })),
                        showLine: true,
                        pointRadius: 0,
                        borderColor: CHART_SERIES.silver500,
                        borderWidth: 1.5,
                      },
                    ],
                  }}
                  options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: CHART_LEGEND }, scales: { x: axis(`Actual ${r.target}`, true), y: axis(`Predicted ${r.target}`) } }}
                />
              )}
            </div>
          )}
        </section>

        <section className={card}>
          <h4 className="text-sm font-bold text-silver-100">What the model relies on</h4>
          <p className="text-xs text-silver-500 mb-3">
            How much the test error grows when a column is shuffled. This shows what helps prediction, not what causes {r.target}. Columns that carry the same information share the credit.
          </p>
          <div style={{ height: Math.max(140, 30 * top.length + 50) }}>
            <Bar
              data={{ labels: top.map((f) => f.feature), datasets: [{ data: top.map((f) => f.error_increase), backgroundColor: CHART_SERIES.gold400, maxBarThickness: 16 }] }}
              options={{
                indexAxis: 'y',
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { x: axis(`Increase in ${r.error_name}`), y: { ticks: { color: CHART_AXIS_LABEL, autoSkip: false }, grid: { display: false } } },
              }}
            />
          </div>
        </section>
      </div>

      <section className={`${card} overflow-x-auto`}>
        <h4 className="text-sm font-bold text-silver-100">Models compared</h4>
        <p className="text-xs text-silver-500 mb-2">
          Average error ({r.error_name}, lower is better) in cross-validation inside the training rows. Only the winning model was scored on the test rows, once.
        </p>
        <table className="w-full text-xs text-silver-300">
          <thead>
            <tr className="text-left">
              <th className="py-2 pr-3 font-semibold">Model</th>
              <th className="py-2 pr-3 text-right font-semibold">Error</th>
              <th className="py-2 text-right font-semibold">Spread between folds</th>
            </tr>
          </thead>
          <tbody>
            {r.models.map((m) => (
              <tr key={m.name} className={`border-t border-ink-700 ${m.name === r.best_model ? 'text-gold-400 font-bold' : ''}`}>
                <td className="py-2 pr-3">{m.name}{m.kind === 'simple guess' ? ' (simple guess)' : ''}</td>
                <td className="py-2 pr-3 text-right tabular-nums">{number(m.cv_error)}</td>
                <td className="py-2 text-right tabular-nums">±{number(m.cv_spread)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
};

export const AutoMlPanel: React.FC = () => {
  const [table, setTable] = useState<ParsedTable | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [setup, setSetup] = useState<MlSetup>({ target: '', features: [], task: 'auto', split: 'auto', group: '' });
  const [result, setResult] = useState<AutoMlResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const currentRun = useRef(0);

  const columns = useMemo(() => (table ? usableColumns(table) : []), [table]);
  const hasCoordinates = table ? !!findCoordinates(table).latitude : false;

  /** Any change makes the shown result out of date. */
  const change = (next: Partial<MlSetup>) => {
    currentRun.current++;
    setLoading(false);
    setResult(null);
    setError(null);
    setSetup((s) => ({ ...s, ...next }));
  };

  const load = (text: string, name: string, target?: string, leavesOut: string[] = []) => {
    setFileError(null);
    try {
      const parsed = parseTable(text);
      const names = parsed.columns.map((c) => c.name);
      if (parsed.rowCount > MAX_ML_ROWS) throw new Error(`This file has ${parsed.rowCount.toLocaleString()} rows; at most ${MAX_ML_ROWS.toLocaleString()} are supported.`);
      if (names.length > MAX_ML_COLUMNS) throw new Error(`This file has ${names.length} columns; at most ${MAX_ML_COLUMNS} are supported.`);
      if (new Set(names).size !== names.length || names.includes('')) throw new Error('Every column needs its own name in the first row.');
      const usable = usableColumns(parsed);
      setTable(parsed);
      setSourceName(name);
      change({ target: target ?? '', features: usable.filter((c) => !leavesOut.includes(c)), task: 'auto', split: 'auto', group: '' });
    } catch (err) {
      setFileError(err instanceof Error ? err.message : String(err));
    }
  };

  const loadSample = async () => {
    try {
      const response = await fetch(SAMPLE.url);
      if (!response.ok) throw new Error(`status ${response.status}`);
      load(await response.text(), SAMPLE.name, SAMPLE.target, SAMPLE.leavesOut);
    } catch (err) {
      setFileError(`The sample could not be loaded (${err instanceof Error ? err.message : String(err)}).`);
    }
  };

  const run = async () => {
    if (!table) return;
    const id = ++currentRun.current;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const response = await phase2Api.runAutoMl(buildMlRequest(table, setup));
      if (id === currentRun.current) setResult(response);
    } catch (err) {
      if (id === currentRun.current) setError(err);
    } finally {
      if (id === currentRun.current) setLoading(false);
    }
  };

  const predictors = columns.filter((c) => c !== setup.target && !(setup.split === 'group' && c === setup.group));
  const selected = predictors.filter((c) => setup.features.includes(c));
  const autoSplit = table?.rowDates ? 'latest dates' : hasCoordinates ? 'separate map areas' : 'random rows';
  const ready = !!setup.target && selected.length > 0 && !(setup.split === 'group' && !setup.group);

  return (
    <div className="space-y-4">
      <section className={`${card} space-y-3`}>
        <h2 className="text-base font-bold text-silver-100">Build a prediction model</h2>
        <p className="text-xs text-silver-300 max-w-3xl">
          Upload a table and choose what to predict. Several models are compared, and the best one is tested on data it has never seen.
          Rows where the target is blank are filled in with predictions.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.tsv,.txt"
            className="hidden"
            aria-label="Upload a table"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) load(await file.text(), file.name);
            }}
          />
          <Button variant="primary" onClick={() => fileInput.current?.click()}>
            <Upload className="w-4 h-4" /> Upload CSV
          </Button>
          <Button onClick={() => void loadSample()}>Try the Dhaka weather sample</Button>
          {table && (
            <span className="text-xs text-silver-500">
              {sourceName}: {table.rowCount.toLocaleString()} rows, {table.columns.length} columns
            </span>
          )}
        </div>
        {fileError && <p role="alert" className="text-xs text-gold-300">{fileError}</p>}
      </section>

      {table && (
        <section className={`${card} space-y-4`}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block font-semibold">What to predict</span>
              <select className={field} value={setup.target} onChange={(e) => change({ target: e.target.value })}>
                <option value="">Choose a column</option>
                {columns.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block font-semibold">Kind of answer</span>
              <select className={field} value={setup.task} onChange={(e) => change({ task: e.target.value as MlSetup['task'] })}>
                <option value="auto">Detect automatically</option>
                <option value="regression">A number</option>
                <option value="classification">A category</option>
              </select>
            </label>
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block font-semibold">Test data</span>
              <select className={field} value={setup.split} onChange={(e) => change({ split: e.target.value as MlSetup['split'] })}>
                <option value="auto">Automatic: {autoSplit}</option>
                {table.rowDates && <option value="time">Latest dates</option>}
                {hasCoordinates && <option value="spatial">Separate map areas</option>}
                <option value="group">Whole groups (such as stations)</option>
                <option value="random">Random rows</option>
              </select>
            </label>
            {setup.split === 'group' && (
              <label className="text-xs text-silver-300 space-y-1">
                <span className="block font-semibold">Group column</span>
                <select className={field} value={setup.group} onChange={(e) => change({ group: e.target.value })}>
                  <option value="">Choose a column</option>
                  {columns.filter((c) => c !== setup.target).map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
            )}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-silver-300">Columns to learn from</legend>
            <p className="text-xs text-silver-500">
              Leave out anything calculated from the target, or known only after it.
              {table.rowDates && ' Time of year is added from the dates.'}
            </p>
            <div className="flex flex-wrap gap-2">
              {predictors.map((c) => (
                <label key={c} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-ink-700 bg-ink-950/70 text-xs text-silver-100 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-gold-400"
                    checked={setup.features.includes(c)}
                    onChange={(e) => change({ features: e.target.checked ? [...setup.features, c] : setup.features.filter((f) => f !== c) })}
                  />
                  {c}
                </label>
              ))}
            </div>
          </fieldset>

          {(setup.split === 'random' || (setup.split === 'auto' && autoSplit === 'random rows')) && (
            <InfoBanner>
              Random rows are only a fair test when rows are independent. For repeated measurements of the same place, choose whole groups.
              {table.dateColumns.length > 0 && !table.rowDates && ` ${table.timeNote}`}
            </InfoBanner>
          )}

          <Button variant="primary" disabled={!ready || loading} onClick={() => void run()}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {loading ? 'Building and testing' : 'Build and test'}
          </Button>
        </section>
      )}

      {error !== null && <Phase2ErrorAlert error={error} onRetry={() => void run()} />}
      {result && <Results result={result} />}
    </div>
  );
};
