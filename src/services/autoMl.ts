/** Turns a parsed table into a machine-learning request, runs it, and turns its result into a CSV. */
import type { JobContext } from '../hooks/useJob';
import type { ParsedTable } from './csvTable';
import { phase2Api } from './phase2Api';
import { banglaModel } from './bangla';
import type { AnalysisRecord } from './results';
import type { AutoMlRequest, AutoMlResponse, MlPrediction } from './phase2Api';

/** Larger tables run in the background on the server. */
export const DIRECT_ML_ROWS = 2_000;
export const MAX_ML_ROWS = 100_000;
export const MAX_ML_COLUMNS = 60;

export interface MlSetup {
  target: string;
  features: string[];
  task: AutoMlRequest['task'];
  split: AutoMlRequest['split'];
  group: string;
  pastSteps: number;
  onlyPast: boolean;
}

export function findCoordinates(table: ParsedTable): { latitude?: string; longitude?: string } {
  const find = (pattern: RegExp) => table.columns.find((c) => c.type === 'numeric' && pattern.test(c.name.trim()))?.name;
  const latitude = find(/^lat(itude)?$/i);
  const longitude = find(/^(lon|lng|long|longitude)$/i);
  return latitude && longitude ? { latitude, longitude } : {};
}

/** Every column that can be used, except the ones the dates come from: time of year is added from those. */
export function usableColumns(table: ParsedTable): string[] {
  return table.columns.filter((c) => !table.dateColumns.includes(c.name) && c.missing < table.rowCount).map((c) => c.name);
}

export function buildMlRequest(table: ParsedTable, setup: MlSetup): AutoMlRequest {
  const { latitude, longitude } = findCoordinates(table);
  // With past values, the group column also says which rows belong to one series.
  const group = (setup.split === 'group' || setup.pastSteps > 0) && setup.group ? setup.group : undefined;
  const features = setup.features.filter((f) => f !== setup.target && f !== group);
  const needed = new Set([setup.target, ...features, ...[latitude, longitude, group].filter((n): n is string => !!n)]);
  return {
    columns: Object.fromEntries(
      table.columns
        .filter((c) => needed.has(c.name))
        .map((c) => [c.name, c.text ?? c.values.map((v) => (Number.isFinite(v) ? v : null))])
    ),
    target: setup.target,
    features,
    dates: table.rowDates ?? undefined,
    latitude,
    longitude,
    group,
    task: setup.task,
    split: setup.split,
    past_steps: setup.pastSteps,
    only_past: setup.pastSteps > 0 && setup.onlyPast,
  };
}

/** Text that a spreadsheet would run as a formula is quoted as plain text. */
/** Small tables are answered at once; larger ones run as a background job that can be cancelled. */
export async function runMl(request: AutoMlRequest, rows: number, { signal, progress }: JobContext): Promise<AutoMlResponse> {
  if (rows <= DIRECT_ML_ROWS) {
    const answer = await phase2Api.runAutoMl(request);
    signal.throwIfAborted();
    return answer;
  }
  const job = await phase2Api.startMlJob(request);
  const stop = () => void phase2Api.cancelMlJob(job).catch(() => {});
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  let failures = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    signal.throwIfAborted();
    try {
      const state = await phase2Api.mlJob(job);
      failures = 0;
      if (state.state === 'done' && state.result) return state.result;
      if (state.state === 'failed' || state.state === 'cancelled') throw new JobFailed(state.message);
      await progress(state.progress ?? 0, 1, `${state.message}...`);
    } catch (err) {
      signal.throwIfAborted();
      // One lost answer is no reason to give up on a calculation that is still running.
      if (err instanceof JobFailed || ++failures >= 3) throw err;
    }
  }
}
class JobFailed extends Error {}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The run as a record for reports and questions. */
export function mlRecord(r: AutoMlResponse, sourceName: string): AnalysisRecord {
  const pct = (v: number) => `${v.toFixed(0)}%`;
  const ci = (v: [number, number] | null) => (v ? ` (95% range ${pct(v[0])} to ${pct(v[1])})` : '');
  const verdict = { better: 'clearly beats', worse: 'does worse than', no_clear_difference: 'is not clearly better than', unclear: 'has too little test data to be compared with' }[r.verdict];
  return {
    kind: 'prediction-model',
    title: `Prediction model for ${r.target}`,
    place: sourceName,
    findings: [
      r.task === 'classification'
        ? `${r.best_model} predicts ${r.target} with an accuracy of ${pct(r.metrics.accuracy_pct)}${ci(r.metrics.accuracy_ci)} on data it had never seen; a simple guess reaches ${pct(r.metrics.baseline_accuracy_pct)}.`
        : `${r.best_model} explains ${pct(100 * r.metrics.r2)} of the variation of ${r.target} on data it had never seen (RMSE ${+r.metrics.rmse.toPrecision(3)}; a simple guess: ${+r.metrics.baseline_rmse.toPrecision(3)}).`,
      `The model ${verdict} the simple guess ("${r.baseline.toLowerCase()}").`,
      `Its 90% prediction ranges held for ${pct(r.ranges.held_pct)} of the test rows.`,
      ...(r.importance[0] ? [`It relies most on ${r.importance[0].feature}.`] : []),
    ],
    bangla: banglaModel(r),
    method: `${r.split_description} ${r.n_train} rows for training and ${r.n_test} for the test. ${r.models.filter((m) => m.kind === 'model').length} models were compared by cross-validation inside the training rows; only the winner was tested, once. Prediction ranges: split conformal prediction. Random seed ${r.seed}.`,
    limits: [...r.cautions, ...(r.trust.test_outside_pct >= 0.5 ? [`${pct(r.trust.test_outside_pct)} of the test rows are unlike the training data; the model should not be trusted in such conditions.`] : []), 'What a model relies on helps prediction. It is not proof of a cause.'],
    references: ['Pedregosa et al. (2011), J. Mach. Learn. Res. 12, 2825-2830 (scikit-learn).', 'Lei et al. (2018), J. Am. Stat. Assoc. 113, 1094-1111 (conformal prediction).', 'Meyer & Pebesma (2021), Methods Ecol. Evol. 12, 1620-1633 (area of applicability).'],
    table: { columns: ['Row', 'Date', 'Actual', 'Predicted', 'Low_90', 'High_90'], rows: r.test_predictions.map((p) => [p.row, p.date, p.actual, p.predicted, p.low ?? null, p.high ?? null]) },
    source: `Table supplied by the user: ${sourceName}`,
  };
}

const extra = (p: MlPrediction) => [p.low, p.high, p.possible?.join(' | '), p.unfamiliar ? 'yes' : 'no'];

export function predictionsCsv(result: AutoMlResponse): string {
  const rows: (string | number | null | undefined)[][] = [
    ['row', 'date', 'use', 'actual', 'predicted', 'range_low_90', 'range_high_90', 'possible_categories_90', 'unlike_training_data'],
    ...result.test_predictions.map((p) => [p.row, p.date, 'test', p.actual, p.predicted, ...extra(p)]),
    ...result.new_predictions.map((p) => [p.row, p.date, 'blank target', null, p.predicted, ...extra(p)]),
  ];
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
