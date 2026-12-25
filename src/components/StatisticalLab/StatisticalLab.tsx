import React, { useState } from 'react';
import { DataIngestion } from './DataIngestion';
import {
  DataColumn,
  ParsedTable,
  TimeAxis,
  senSlopeOf,
  toRegularSeries,
  toTrendInput,
} from '../../services/csvTable';
import { AnalysisPanel, AnalysisConfig } from './AnalysisPanel';
import { ResultsView } from './ResultsView';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import {
  computeDescriptiveStats,
  computeCorrelation,
  crossCorrelationFunction,
  oneSampleTTest,
  twoSampleTTest,
  oneWayAnova,
  twoWayAnova,
  bootstrapCI,
  multipleOLS,
  robustIRLS,
  nonlinearRegression,
  pcaAnalysis,
  seasonalMannKendall,
  trendAcceleration,
  deseasonalize,
  fitGEV,
  pettittChangePoint,
  cusumChangePoint,
  shannonEntropy,
  sampleEntropy,
  benjaminiHochberg,
  bonferroniCorrection,
  holmCorrection,
  runDiagnostics,
} from '../../services/statistics';
import { runStatsWorkerTask } from '../../workers/statsWorkerClient';
import {
  DescriptiveStats,
  CorrelationResult,
  RegressionResult,
  PCAResult,
  ChangePointResult,
  SeasonalMKResult,
  DiagnosticResults,
  TwoWayAnovaResult,
  NonlinearRegressionResult,
  GEVResult,
} from '../../types/earthScience';
import { TTestResult, AnovaResult, BootstrapResult } from '../../services/statistics/inferential';
import { MultipleTestingResult } from '../../services/statistics/fdr';
import { FlaskConical, Database, LineChart, ShieldCheck } from 'lucide-react';

export interface LabResultsBundle {
  descriptive?: DescriptiveStats;
  bootstrap?: BootstrapResult & { statLabel: 'mean' | 'median' };
  entropy?: { shannon: number; sample: number };
  correlation?: CorrelationResult;
  correlationMatrix?: { matrix: number[][]; labels: string[] };
  crossCorrelation?: { lags: number[]; values: number[]; pairLabel: string };
  correlationFDR?: {
    pairs: string[];
    rawPValues: number[];
    bh: MultipleTestingResult;
    holm: MultipleTestingResult;
    bonferroni: MultipleTestingResult;
  };
  ttest?: TTestResult;
  anova?: AnovaResult;
  twoWayAnova?: TwoWayAnovaResult;
  regression?: RegressionResult;
  nonlinear?: NonlinearRegressionResult;
  pca?: PCAResult;
  trend?: SeasonalMKResult & {
    slope: number;
    slopeUnit: string;
    notes: string[];
    accelerationP?: number;
    acceleration?: number;
    isAccelerating?: boolean;
    /** Label of the midpoint at which the slope changes sign. */
    reversalPoint?: string;
  };
  gev?: GEVResult;
  changePoint?: ChangePointResult;
  cusumChangePoint?: ChangePointResult;
  fdr?: {
    items: { name: string; tau: number; z: number; rawP: number }[];
    bh: MultipleTestingResult;
    holm: MultipleTestingResult;
    bonferroni: MultipleTestingResult;
  };
  executionMeta?: {
    viaWorker: boolean;
    durationMs: number;
    tasks: string[];
  };
}

/** Hirsch-Slack corrects between seasons, so annual series use the AR(1) correction. */
const trendMethodFor = (method: AnalysisConfig['trendMethod'], seasonLength: number) =>
  seasonLength === 1 && method === 'hirsch_slack' ? 'ar1' : method;

interface StatisticalLabProps {
  onSendToPhase2?: (payload: { name: string; dates: string[]; values: (number | null)[] }) => void;
}

export const StatisticalLab: React.FC<StatisticalLabProps> = ({ onSendToPhase2 }) => {
  const [columns, setColumns] = useState<DataColumn[]>([]);
  const [time, setTime] = useState<TimeAxis | null>(null);
  const [timeNote, setTimeNote] = useState<string>('');
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [datasetName, setDatasetName] = useState<string>('No Data Loaded');
  const [activeTab, setActiveTab] = useState<'data' | 'analysis' | 'diagnostics'>('data');

  const [lastConfig, setLastConfig] = useState<AnalysisConfig | null>(null);
  const [analysisResults, setAnalysisResults] = useState<LabResultsBundle>({});
  const [diagnosticsResult, setDiagnosticsResult] = useState<DiagnosticResults | null>(null);
  const [outlierMethod, setOutlierMethod] = useState<'iqr' | 'zscore' | 'grubbs'>('iqr');
  const [isRunning, setIsRunning] = useState<boolean>(false);

  const handleDataLoaded = (table: ParsedTable, name: string) => {
    setColumns(table.columns);
    setTime(table.time);
    setTimeNote(table.timeNote);
    setLastConfig(null);
    setAnalysisResults({});
    setDiagnosticsResult(null);
    setAnalysisError(null);
    setDatasetName(name);
    setActiveTab('analysis'); // Auto switch to analysis
  };

  const handleRunAnalysis = async (config: AnalysisConfig) => {
    setIsRunning(true);
    setLastConfig(config);
    setAnalysisError(null);

    try {
      const primaryCol = columns.find(c => c.name === config.primaryCol);
      if (!primaryCol) return;

      // One entry per row, NaN where missing; the order-dependent methods below
      // use `ordered`, which also has a slot for every absent month or year.
      const primaryVals = primaryCol.values;
      const observed = primaryVals.filter(v => isFinite(v));
      const ordered = time ? toRegularSeries(time, primaryVals) : null;
      const newResults: LabResultsBundle = {};
      let workerUsed = false;
      let totalWorkerMs = 0;
      const workerTasks: string[] = [];

      const medianFn = (arr: number[]) => {
        const s = [...arr].sort((a, b) => a - b);
        const m = Math.floor(s.length / 2);
        return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
      };

      // 1. Descriptive (offloaded via statsWorker: descriptive + bootstrap) + Entropy
      if (config.type === 'descriptive') {
        const [descExec, bootExec] = await Promise.all([
          runStatsWorkerTask<DescriptiveStats>(
            'descriptive',
            { values: observed },
            () => computeDescriptiveStats(observed)
          ),
          runStatsWorkerTask<BootstrapResult>(
            'bootstrap',
            {
              values: observed,
              statFn: config.bootstrapStat,
              B: config.bootstrapIter,
              alpha: config.alpha,
            },
            () =>
              bootstrapCI(
                observed,
                config.bootstrapStat === 'median' ? medianFn : undefined,
                config.bootstrapIter,
                config.alpha
              )
          ),
        ]);

        workerUsed = descExec.viaWorker || bootExec.viaWorker;
        totalWorkerMs = descExec.durationMs + bootExec.durationMs;
        workerTasks.push('descriptive', `bootstrap(B=${config.bootstrapIter})`);

        newResults.descriptive = descExec.result;
        newResults.bootstrap = { ...bootExec.result, statLabel: config.bootstrapStat };
        newResults.entropy = {
          shannon: shannonEntropy(primaryVals),
          sample: sampleEntropy(primaryVals),
        };
        setDiagnosticsResult(runDiagnostics(primaryVals));
      }

      // 2. Correlation + Cross-Correlation Function + Pairwise FDR
      else if (config.type === 'correlation') {
        const secondaryCols = columns.filter(c => config.secondaryCols.includes(c.name));
        if (secondaryCols.length > 0) {
          newResults.correlation = computeCorrelation(primaryVals, secondaryCols[0].values);
          const minLen = Math.min(primaryVals.length, secondaryCols[0].values.length);
          const maxLag = Math.min(12, Math.max(1, Math.floor(minLen / 3)));
          const ccfVals = crossCorrelationFunction(primaryVals, secondaryCols[0].values, maxLag);
          const lags = Array.from({ length: 2 * maxLag + 1 }, (_, i) => i - maxLag);
          newResults.crossCorrelation = {
            lags,
            values: ccfVals,
            pairLabel: `${primaryCol.name} vs ${secondaryCols[0].name}`,
          };
        }

        // Full correlation matrix + pairwise p-values for multiple-testing correction
        const allCols = [primaryCol, ...secondaryCols];
        const matrix: number[][] = [];
        const pairLabels: string[] = [];
        const rawPValues: number[] = [];

        for (let i = 0; i < allCols.length; i++) {
          const row: number[] = [];
          for (let j = 0; j < allCols.length; j++) {
            if (i === j) {
              row.push(1.0);
            } else {
              const corr = computeCorrelation(allCols[i].values, allCols[j].values);
              row.push(corr.pearsonR);
              if (j > i) {
                pairLabels.push(`${allCols[i].name} × ${allCols[j].name}`);
                rawPValues.push(corr.pearsonP);
              }
            }
          }
          matrix.push(row);
        }
        newResults.correlationMatrix = { matrix, labels: allCols.map(c => c.name) };
        if (rawPValues.length >= 2) {
          newResults.correlationFDR = {
            pairs: pairLabels,
            rawPValues,
            bh: benjaminiHochberg(rawPValues, config.alpha),
            holm: holmCorrection(rawPValues, config.alpha),
            bonferroni: bonferroniCorrection(rawPValues, config.alpha),
          };
        }
        setDiagnosticsResult(runDiagnostics(primaryVals));
      }

      // 3. t-Test (2-sample Welch/Paired OR 1-sample vs mu0)
      else if (config.type === 'ttest') {
        const secondCol = columns.find(c => config.secondaryCols[0] === c.name);
        if (secondCol) {
          newResults.ttest = twoSampleTTest(primaryVals, secondCol.values, config.ttestPaired, config.alpha);
        } else {
          newResults.ttest = oneSampleTTest(primaryVals, config.ttestMu0, config.alpha);
        }
        setDiagnosticsResult(runDiagnostics(primaryVals, undefined, undefined, outlierMethod));
      }

      // 4. One-Way ANOVA
      else if (config.type === 'anova') {
        const allGroups = [
          primaryVals,
          ...columns.filter(c => config.secondaryCols.includes(c.name)).map(c => c.values),
        ];
        newResults.anova = oneWayAnova(allGroups);
        setDiagnosticsResult(runDiagnostics(primaryVals, undefined, undefined, outlierMethod));
      }

      // 4b. Two-Way Factorial ANOVA (builds two median-split factors or temporal halves x seasonal halves)
      else if (config.type === 'two_way_anova') {
        const factorCols = columns.filter(c => config.secondaryCols.includes(c.name));
        const obs: { value: number; levelA: string; levelB: string }[] = [];

        if (factorCols.length >= 2) {
          const colA = factorCols[0].values;
          const colB = factorCols[1].values;
          const medA = medianFn(colA.filter(v => isFinite(v)));
          const medB = medianFn(colB.filter(v => isFinite(v)));
          for (let i = 0; i < primaryVals.length; i++) {
            if (isFinite(primaryVals[i]) && isFinite(colA[i]) && isFinite(colB[i])) {
              obs.push({
                value: primaryVals[i],
                levelA: colA[i] >= medA ? `${factorCols[0].name} High` : `${factorCols[0].name} Low`,
                levelB: colB[i] >= medB ? `${factorCols[1].name} High` : `${factorCols[1].name} Low`,
              });
            }
          }
          newResults.twoWayAnova = twoWayAnova(obs, factorCols[0].name, factorCols[1].name);
        } else {
          // Automatic epoch (Early vs Late) x Phase (Warm/Peak vs Cool/Trough) factorial design
          const half = Math.floor((ordered?.values.length ?? 0) / 2);
          if (!time || time.step === 'year' || !ordered) {
            throw new Error('Select two factor columns. The automatic early/late by season design needs monthly or daily dates.');
          }
          ordered.values.forEach((value, i) => {
            if (!isFinite(value)) return;
            const month = Number(ordered.labels[i].slice(5, 7));
            obs.push({
              value,
              levelA: i < half ? 'Early half' : 'Late half',
              levelB: month >= 4 && month <= 9 ? 'April-September' : 'October-March',
            });
          });
          newResults.twoWayAnova = twoWayAnova(obs, 'Epoch Half', 'Seasonal Phase');
        }
        setDiagnosticsResult(runDiagnostics(primaryVals, undefined, undefined, outlierMethod));
      }

      // 5. Multiple Regression
      else if (config.type === 'regression') {
        const predCols = columns.filter(c => config.secondaryCols.includes(c.name));
        if (predCols.length > 0) {
          const n = primaryVals.length;
          const X: number[][] = [];
          const y: number[] = [];

          for (let i = 0; i < n; i++) {
            const row = predCols.map(c => c.values[i]);
            if (!row.some(isNaN) && !isNaN(primaryVals[i])) {
              X.push(row);
              y.push(primaryVals[i]);
            }
          }

          if (config.regressionMethod === 'robust') {
            newResults.regression = robustIRLS(X, y);
          } else {
            newResults.regression = multipleOLS(X, y);
          }

          setDiagnosticsResult(runDiagnostics(y, newResults.regression.residuals, X, outlierMethod));
        }
      }

      // 5b. Nonlinear Regression Curve Fitting (offloaded via statsWorker)
      else if (config.type === 'nonlinear') {
        const xCol = columns.find(c => config.secondaryCols[0] === c.name);
        const complete = primaryVals
          .map((y, i) => ({ x: xCol ? xCol.values[i] : i + 1, y }))
          .filter(p => isFinite(p.x) && isFinite(p.y));
        const xVals = complete.map(p => p.x);
        const yVals = complete.map(p => p.y);
        const nlExec = await runStatsWorkerTask<NonlinearRegressionResult>(
          'nonlinear',
          { x: xVals, y: yVals, model: config.nonlinearModel },
          () => nonlinearRegression(xVals, yVals, config.nonlinearModel)
        );
        workerUsed = nlExec.viaWorker;
        totalWorkerMs = nlExec.durationMs;
        workerTasks.push(`nonlinear(${config.nonlinearModel})`);
        newResults.nonlinear = nlExec.result;
        setDiagnosticsResult(runDiagnostics(yVals, nlExec.result.residuals, undefined, outlierMethod));
      }

      // 6. PCA (offloaded via statsWorker)
      else if (config.type === 'pca') {
        const pcaCols = [primaryCol, ...columns.filter(c => config.secondaryCols.includes(c.name))];
        const n = primaryVals.length;
        const matrix: number[][] = [];
        for (let i = 0; i < n; i++) {
          const row = pcaCols.map(c => c.values[i]);
          if (!row.some(isNaN)) {
            matrix.push(row);
          }
        }
        const labels = pcaCols.map(c => c.name);
        const pcaExec = await runStatsWorkerTask<PCAResult>(
          'pca',
          { dataMatrix: matrix, labels },
          () => pcaAnalysis(matrix, labels)
        );
        workerUsed = pcaExec.viaWorker;
        totalWorkerMs = pcaExec.durationMs;
        workerTasks.push('pca');
        newResults.pca = pcaExec.result;
        setDiagnosticsResult(runDiagnostics(primaryVals));
      }

      // 7. Trend (offloaded via statsWorker: seasonalMK + theilSenFull) + Acceleration & Entropy
      else if (config.type === 'trend') {
        const input = toTrendInput(time, primaryVals, config.seasonLength);
        const method = trendMethodFor(config.trendMethod, input.seasonLength);
        const [mkExec, slopeExec] = await Promise.all([
          runStatsWorkerTask<SeasonalMKResult>(
            'seasonalMK',
            { values: input.values, seasonLength: input.seasonLength, method },
            () => seasonalMannKendall(input.values, input.seasonLength, method)
          ),
          runStatsWorkerTask<number>(
            'theilSenFull',
            { values: deseasonalize(input.values, input.seasonLength), times: input.years },
            () => senSlopeOf(input)
          ),
        ]);

        workerUsed = mkExec.viaWorker || slopeExec.viaWorker;
        totalWorkerMs = mkExec.durationMs + slopeExec.durationMs;
        workerTasks.push('seasonalMK', 'theilSenFull');

        const accel = trendAcceleration(input.values, input.seasonLength, config.alpha);
        newResults.trend = {
          ...mkExec.result,
          slope: slopeExec.result,
          slopeUnit: input.slopeUnit,
          notes: [...input.notes, ...(mkExec.result.warnings ?? [])],
          acceleration: accel.acceleration * input.stepsPerUnit,
          accelerationP: accel.pValue,
          isAccelerating: accel.isAccelerating,
          reversalPoint: accel.reversalPoint === undefined ? undefined : input.labels[accel.reversalPoint],
        };
        newResults.entropy = {
          shannon: shannonEntropy(primaryVals),
          sample: sampleEntropy(primaryVals),
        };
        setDiagnosticsResult(runDiagnostics(primaryVals, undefined, undefined, outlierMethod));
      }

      // 7b. Extreme Value Analysis (GEV L-Moments via statsWorker)
      else if (config.type === 'extremes') {
        const gevExec = await runStatsWorkerTask<GEVResult>(
          'gev',
          { values: ordered?.values ?? primaryVals, blockSize: config.gevBlockSize },
          () => fitGEV(ordered?.values ?? primaryVals, config.gevBlockSize)
        );
        workerUsed = gevExec.viaWorker;
        totalWorkerMs = gevExec.durationMs;
        workerTasks.push('gev');
        newResults.gev = gevExec.result;
        setDiagnosticsResult(runDiagnostics(primaryVals, undefined, undefined, outlierMethod));
      }

      // 8. Change-Point (Pettitt via statsWorker + CUSUM comparison)
      else if (config.type === 'changepoint') {
        const series = ordered?.values ?? primaryVals;
        const seasonLength = time?.step === 'month' ? 12 : 1;
        const pettittExec = await runStatsWorkerTask<ChangePointResult>(
          'pettitt',
          { values: series, dates: ordered?.labels, seasonLength },
          () => pettittChangePoint(series, ordered?.labels, undefined, seasonLength)
        );
        workerUsed = pettittExec.viaWorker;
        totalWorkerMs = pettittExec.durationMs;
        workerTasks.push('pettitt');

        newResults.changePoint = pettittExec.result;
        newResults.cusumChangePoint = cusumChangePoint(series, ordered?.labels, seasonLength);
        setDiagnosticsResult(runDiagnostics(primaryVals));
      }

      // 9. Multiple-Testing Correction (FDR: BH, Holm, Bonferroni across selected columns)
      else if (config.type === 'fdr') {
        const targetCols = [
          primaryCol,
          ...columns.filter(c => c.type === 'numeric' && config.secondaryCols.includes(c.name)),
        ];
        const items = targetCols.map(col => {
          const input = toTrendInput(time, col.values, config.seasonLength);
          const mk = seasonalMannKendall(
            input.values,
            input.seasonLength,
            trendMethodFor(config.trendMethod, input.seasonLength)
          );
          return { name: col.name, tau: mk.tau, z: mk.z, rawP: mk.pValue };
        });
        const rawPValues = items.map(item => item.rawP);
        newResults.fdr = {
          items,
          bh: benjaminiHochberg(rawPValues, config.alpha),
          holm: holmCorrection(rawPValues, config.alpha),
          bonferroni: bonferroniCorrection(rawPValues, config.alpha),
        };
        setDiagnosticsResult(runDiagnostics(primaryVals));
      }

      if (workerUsed) {
        newResults.executionMeta = {
          viaWorker: true,
          durationMs: totalWorkerMs,
          tasks: workerTasks,
        };
      }

      setAnalysisResults(newResults);
    } catch (err) {
      setAnalysisResults({});
      setAnalysisError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunning(false);
    }
  };

  const primaryColObj = columns.find(c => c.name === lastConfig?.primaryCol);
  const secondaryColsObj = columns.filter(c => lastConfig?.secondaryCols.includes(c.name));

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-ink-900 border border-ink-700 p-6 sm:p-8 shadow-2xl">
        <div className="absolute top-0 right-0 -mt-12 -mr-12 w-96 h-96 rounded-full bg-gold-400/10 blur-3xl pointer-events-none" />
        <div className="relative z-10 max-w-3xl space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-gold-400 text-ink-950 flex items-center space-x-1.5">
              <FlaskConical className="w-3.5 h-3.5" />
              <span>Statistical analysis lab</span>
            </span>
            <span className="text-xs text-silver-500">
              Non-spatial tabular computing engine
            </span>
          </div>

          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-silver-100 tracking-tight leading-tight">
            Scientific hypothesis testing, regression & multivariate diagnostics
          </h1>

          <p className="text-xs sm:text-sm text-silver-300 leading-relaxed">
            Upload or paste any tabular dataset, execute exact Student&apos;s t-tests, one-way ANOVA, Huber robust regression, Seasonal Mann-Kendall, PCA, and Pettitt change-points without geographic constraints.
          </p>

          <div className="pt-1 flex items-center space-x-3 text-xs text-gold-400 tabular-nums">
            <span>Current: {datasetName}</span>
            <span>•</span>
            <span>{columns.length} columns ready</span>
          </div>
        </div>
      </div>

      {/* Internal Navigation Subtabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 pb-2">
        <button
          onClick={() => setActiveTab('data')}
          className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'data'
              ? 'bg-gold-400 text-ink-950'
              : 'text-silver-500 hover:text-silver-100 hover:bg-ink-800/60'
          }`}
        >
          <Database className="w-4 h-4" />
          <span>1. Data ingestion & variables</span>
        </button>

        <button
          onClick={() => setActiveTab('analysis')}
          disabled={columns.length === 0}
          className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'analysis'
              ? 'bg-gold-400 text-ink-950'
              : 'text-silver-500 hover:text-silver-100 hover:bg-ink-800/60 disabled:opacity-40 disabled:cursor-not-allowed'
          }`}
        >
          <LineChart className="w-4 h-4" />
          <span>2. Analysis & visual results</span>
        </button>

        <button
          onClick={() => setActiveTab('diagnostics')}
          disabled={!diagnosticsResult}
          className={`flex items-center space-x-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
            activeTab === 'diagnostics'
              ? 'bg-gold-400 text-ink-950'
              : 'text-silver-500 hover:text-silver-100 hover:bg-ink-800/60 disabled:opacity-40 disabled:cursor-not-allowed'
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          <span>3. Statistical assumptions & diagnostics</span>
        </button>
      </div>

      {/* SUBTAB 1: DATA INGESTION */}
      {activeTab === 'data' && (
        <div className="space-y-4">
          <DataIngestion onDataLoaded={handleDataLoaded} />
        </div>
      )}

      {/* SUBTAB 2: ANALYSIS & RESULTS */}
      {activeTab === 'analysis' && (
        <div className="space-y-6">
          <AnalysisPanel
            columns={columns}
            time={time}
            onRunAnalysis={handleRunAnalysis}
            isRunning={isRunning}
          />

          {analysisError && (
            <div role="alert" className="p-3 bg-gold-400/10 border border-gold-400/40 rounded-xl text-xs text-gold-300">
              This analysis could not be run: {analysisError}
            </div>
          )}

          {lastConfig && primaryColObj && !analysisError && (
            <ResultsView
              config={lastConfig}
              data={{
                primaryColName: primaryColObj.name,
                primaryValues: primaryColObj.values,
                secondaryColsData: secondaryColsObj.map(c => ({ name: c.name, values: c.values })),
              }}
              results={analysisResults}
              phase2Note={time ? undefined : `Forecasting needs real dates. ${timeNote}`}
              onSendToPhase2={
                onSendToPhase2 && time
                  ? () => {
                      const series = toRegularSeries(time, primaryColObj.values);
                      onSendToPhase2({
                        name: `${datasetName} — ${primaryColObj.name}`,
                        dates: series.labels,
                        values: series.values.map(v => (isFinite(v) ? v : null)),
                      });
                    }
                  : undefined
              }
            />
          )}
        </div>
      )}

      {/* SUBTAB 3: DIAGNOSTICS */}
      {activeTab === 'diagnostics' && diagnosticsResult && (
        <DiagnosticsPanel
          diagnostics={diagnosticsResult}
          variableName={primaryColObj?.name || 'Dataset'}
          outlierMethod={outlierMethod}
          onOutlierMethodChange={(method) => {
            setOutlierMethod(method);
            if (primaryColObj) {
              setDiagnosticsResult(runDiagnostics(primaryColObj.values, undefined, undefined, method));
            }
          }}
        />
      )}
    </div>
  );
};

export default StatisticalLab;
