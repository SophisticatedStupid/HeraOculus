import React, { useState } from 'react';
import { DataColumn, TimeAxis } from '../../services/csvTable';
import { SeasonalMKMethod } from '../../services/statistics/timeseries';
import { Play, Sliders, BarChart3, GitFork, TrendingUp, Layers, CheckCircle } from 'lucide-react';

export type AnalysisCategory =
  | 'descriptive'
  | 'correlation'
  | 'ttest'
  | 'anova'
  | 'two_way_anova'
  | 'regression'
  | 'nonlinear'
  | 'pca'
  | 'trend'
  | 'extremes'
  | 'changepoint'
  | 'fdr';

export interface AnalysisConfig {
  type: AnalysisCategory;
  primaryCol: string;
  secondaryCols: string[];
  alpha: number;
  bootstrapIter: number;
  bootstrapStat: 'mean' | 'median';
  seasonLength: number;
  regressionMethod: 'ols' | 'robust';
  nonlinearModel: 'exponential' | 'logarithmic' | 'power' | 'quadratic' | 'logistic';
  ttestPaired: boolean;
  ttestMu0: number;
  gevBlockSize: number;
  trendMethod: SeasonalMKMethod;
}

interface AnalysisPanelProps {
  columns: DataColumn[];
  /** Dates of the rows, when the table has them. */
  time: TimeAxis | null;
  onRunAnalysis: (config: AnalysisConfig) => void;
  isRunning?: boolean;
}

export const AnalysisPanel: React.FC<AnalysisPanelProps> = ({
  columns,
  time,
  onRunAnalysis,
  isRunning = false,
}) => {
  const numericCols = columns.filter(c => c.type === 'numeric' && c.values.length > c.missing);

  // Calendar columns are the time axis, not something to analyse by default.
  const measured = numericCols.filter(c => !/^(year|yr|yyyy|month|mon|mo|mm|day|dd)$/i.test(c.name.trim()));
  const defaults = measured.length > 0 ? measured : numericCols;

  const [selectedType, setSelectedType] = useState<AnalysisCategory>('descriptive');
  const [primaryCol, setPrimaryCol] = useState<string>(defaults[0]?.name || '');
  const [secondaryCols, setSecondaryCols] = useState<string[]>(
    defaults.length > 1 ? [defaults[1].name] : []
  );
  const [alpha, setAlpha] = useState<number>(0.05);
  const [bootstrapIter, setBootstrapIter] = useState<number>(2000);
  const [bootstrapStat, setBootstrapStat] = useState<'mean' | 'median'>('mean');
  const [seasonLength, setSeasonLength] = useState<number>(12);
  const [regressionMethod, setRegressionMethod] = useState<'ols' | 'robust'>('ols');
  const [nonlinearModel, setNonlinearModel] = useState<'exponential' | 'logarithmic' | 'power' | 'quadratic' | 'logistic'>('exponential');
  const [ttestPaired, setTtestPaired] = useState<boolean>(false);
  const [ttestMu0, setTtestMu0] = useState<number>(0);
  const [gevBlockSize, setGevBlockSize] = useState<number>(time?.step === 'year' ? 1 : time?.step === 'day' ? 365 : 12);
  const [trendMethod, setTrendMethod] = useState<SeasonalMKMethod>('hirsch_slack');

  const analysisOptions: { id: AnalysisCategory; label: string; icon: React.ReactNode; desc: string }[] = [
    {
      id: 'descriptive',
      label: 'Descriptive Stats',
      icon: <BarChart3 className="w-4 h-4 text-gold-400" />,
      desc: 'Mean, median, mode, IQR, skewness, kurtosis, distributions',
    },
    {
      id: 'correlation',
      label: 'Correlation Matrix',
      icon: <Sliders className="w-4 h-4 text-silver-500" />,
      desc: 'Pearson r, Spearman rho, Kendall tau with exact p-values',
    },
    {
      id: 'ttest',
      label: 't-Test Comparison',
      icon: <GitFork className="w-4 h-4 text-gold-400" />,
      desc: '1-sample (μ0) or 2-sample Welch / Paired t-test',
    },
    {
      id: 'anova',
      label: 'One-Way ANOVA',
      icon: <Layers className="w-4 h-4 text-gold-400" />,
      desc: 'Variance comparison across multiple experimental groups',
    },
    {
      id: 'two_way_anova',
      label: 'Two-Way ANOVA',
      icon: <Layers className="w-4 h-4 text-silver-300" />,
      desc: 'Factorial Factor A, Factor B & A×B interaction test',
    },
    {
      id: 'regression',
      label: 'Multiple Regression',
      icon: <TrendingUp className="w-4 h-4 text-gold-300" />,
      desc: 'Ordinary Least Squares & Huber Robust IRLS with VIF & DW',
    },
    {
      id: 'nonlinear',
      label: 'Nonlinear Curve Fit',
      icon: <TrendingUp className="w-4 h-4 text-silver-300" />,
      desc: 'Exponential, Logarithmic, Power, Quadratic & Logistic LM fit',
    },
    {
      id: 'pca',
      label: 'PCA Dimension Reduction',
      icon: <Layers className="w-4 h-4 text-gold-400" />,
      desc: 'SVD-based Principal Component Analysis, scree & loadings',
    },
    {
      id: 'trend',
      label: 'Trend & Seasonal MK',
      icon: <TrendingUp className="w-4 h-4 text-gold-400" />,
      desc: 'Seasonal MK, persistence corrections, Sen slope & reversal point',
    },
    {
      id: 'extremes',
      label: 'Extreme Value (GEV)',
      icon: <BarChart3 className="w-4 h-4 text-silver-300" />,
      desc: 'Block-maxima GEV L-moments & 2–100 period return levels',
    },
    {
      id: 'changepoint',
      label: 'Change-Point Detection',
      icon: <Sliders className="w-4 h-4 text-gold-400" />,
      desc: 'Pettitt non-parametric and CUSUM shift detection',
    },
    {
      id: 'fdr',
      label: 'Multiple-Testing (FDR)',
      icon: <CheckCircle className="w-4 h-4 text-silver-500" />,
      desc: 'Benjamini-Hochberg FDR, Holm & Bonferroni trend adjustments',
    },
  ];

  const handleToggleSecondary = (name: string) => {
    if (secondaryCols.includes(name)) {
      setSecondaryCols(secondaryCols.filter(c => c !== name));
    } else {
      setSecondaryCols([...secondaryCols, name]);
    }
  };

  const handleRun = () => {
    onRunAnalysis({
      type: selectedType,
      primaryCol,
      secondaryCols,
      alpha,
      bootstrapIter,
      bootstrapStat,
      seasonLength,
      regressionMethod,
      nonlinearModel,
      ttestPaired,
      ttestMu0,
      gevBlockSize,
      trendMethod,
    });
  };

  return (
    <div className="space-y-6 bg-ink-900 border border-ink-700 rounded-2xl p-5">
      {/* Analysis Type Picker */}
      <div className="space-y-2">
        <label className="text-xs font-semibold text-silver-500 block">
          1. Select Scientific Analysis Method
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {analysisOptions.map(opt => (
            <button
              key={opt.id}
              onClick={() => setSelectedType(opt.id)}
              className={`p-3 rounded-xl border text-left transition-all flex flex-col justify-between ${
                selectedType === opt.id
                  ? 'bg-ink-900 border-gold-400/40 shadow-md shadow-gold-400/15'
                  : 'bg-ink-900/60 border-ink-700 hover:border-ink-700 text-silver-500'
              }`}
            >
              <div className="flex items-center space-x-2">
                {opt.icon}
                <span className={`text-xs font-bold ${selectedType === opt.id ? 'text-silver-100' : 'text-silver-300'}`}>
                  {opt.label}
                </span>
              </div>
              <p className="text-[10px] text-silver-300 mt-2 line-clamp-2">
                {opt.desc}
              </p>
            </button>
          ))}
        </div>
      </div>

      {/* Column Pickers & Parameters */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-ink-700">
        {/* Primary Variable Picker */}
        <div className="space-y-2">
          <label className="text-xs font-semibold text-silver-300 block">
            {selectedType === 'regression' ? 'Dependent Variable (Y)' : 'Primary Column (X)'}
          </label>
          <select
            value={primaryCol}
            onChange={e => setPrimaryCol(e.target.value)}
            className="w-full bg-ink-950 border border-ink-700 rounded-xl px-3 py-2 text-xs text-silver-100 focus:outline-none focus:border-gold-400/40"
          >
            {numericCols.map(c => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.values.length - c.missing} observations)
              </option>
            ))}
          </select>
        </div>

        {/* Secondary / Multi-column Picker */}
        {(selectedType === 'correlation' ||
          selectedType === 'ttest' ||
          selectedType === 'anova' ||
          selectedType === 'two_way_anova' ||
          selectedType === 'regression' ||
          selectedType === 'nonlinear' ||
          selectedType === 'pca' ||
          selectedType === 'fdr') && (
          <div className="space-y-2">
            <label className="text-xs font-semibold text-silver-300 block">
              {selectedType === 'regression'
                ? 'Independent Predictors (X1, X2...)'
                : selectedType === 'nonlinear'
                ? 'Independent Predictor (X — defaults to time index if empty)'
                : selectedType === 'two_way_anova'
                ? 'Factor A & Factor B Columns (split Low/High at median; optional)'
                : selectedType === 'ttest'
                ? 'Comparison Group (Sample B — leave unselected for 1-sample vs μ₀)'
                : 'Additional Columns (select multiple)'}
            </label>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1.5 bg-ink-950 rounded-xl border border-ink-700">
              {numericCols
                .filter(c => c.name !== primaryCol)
                .map(c => {
                  const selected = secondaryCols.includes(c.name);
                  return (
                    <button
                      key={c.name}
                      onClick={() => handleToggleSecondary(c.name)}
                      className={`px-2.5 py-1 rounded-lg text-xs transition-all flex items-center space-x-1 ${
                        selected
                          ? 'bg-gold-400 text-ink-950 font-bold'
                          : 'bg-ink-800 hover:bg-ink-700 text-silver-300'
                      }`}
                    >
                      {selected && <CheckCircle className="w-3 h-3" />}
                      <span>{c.name}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </div>

      {/* Advanced Method Parameters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-ink-700 text-xs">
        {/* Alpha Level */}
        <div>
          <label className="text-[10px] text-silver-500 block mb-1">
            Significance Level (α)
          </label>
          <select
            value={alpha}
            onChange={e => setAlpha(parseFloat(e.target.value))}
            className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
          >
            <option value={0.01}>0.01 (99% Confidence)</option>
            <option value={0.05}>0.05 (95% Confidence)</option>
            <option value={0.10}>0.10 (90% Confidence)</option>
          </select>
        </div>

        {/* Descriptive / Bootstrap options */}
        {selectedType === 'descriptive' && (
          <>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                Bootstrap Statistic
              </label>
              <select
                value={bootstrapStat}
                onChange={e => setBootstrapStat(e.target.value as 'mean' | 'median')}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              >
                <option value="mean">Mean (Bootstrap CI)</option>
                <option value="median">Median (Bootstrap CI)</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                Bootstrap Iterations (B)
              </label>
              <select
                value={bootstrapIter}
                onChange={e => setBootstrapIter(parseInt(e.target.value, 10))}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              >
                <option value={1000}>1,000 resamples</option>
                <option value={2000}>2,000 resamples</option>
                <option value={5000}>5,000 resamples</option>
              </select>
            </div>
          </>
        )}

        {/* Trend & FDR options */}
        {(selectedType === 'trend' || selectedType === 'fdr') && (
          <>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                Autocorrelation Method
              </label>
              <select
                value={trendMethod}
                onChange={e => setTrendMethod(e.target.value as SeasonalMKMethod)}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              >
                <option value="hirsch_slack">Recommended: Hirsch-Slack, or AR(1) for annual data</option>
                <option value="hamed_rao">Hamed-Rao (persistence between years only)</option>
                <option value="tfpw">Trend-free pre-whitening</option>
                <option value="standard">None (assumes independent values)</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                Season Length
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={time ? (time.step === 'year' ? 1 : 12) : seasonLength}
                disabled={time !== null}
                title={time ? 'Set from the dates in your data' : 'Rows per seasonal cycle (1 = no season)'}
                onChange={e => setSeasonLength(parseInt(e.target.value, 10) || 12)}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              />
            </div>
          </>
        )}

        {/* Regression options */}
        {selectedType === 'regression' && (
          <div>
            <label className="text-[10px] text-silver-500 block mb-1">
              Estimator
            </label>
            <select
              value={regressionMethod}
              onChange={e => setRegressionMethod(e.target.value as any)}
              className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
            >
              <option value="ols">Ordinary Least Squares</option>
              <option value="robust">Huber Robust IRLS</option>
            </select>
          </div>
        )}

        {/* Nonlinear options */}
        {selectedType === 'nonlinear' && (
          <div>
            <label className="text-[10px] text-silver-500 block mb-1">
              Nonlinear Curve Family
            </label>
            <select
              value={nonlinearModel}
              onChange={e => setNonlinearModel(e.target.value as any)}
              className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
            >
              <option value="exponential">Exponential (c + a·e^(bx))</option>
              <option value="logarithmic">Logarithmic (a + b·ln(x))</option>
              <option value="power">Power Law (c + a·x^b)</option>
              <option value="quadratic">Quadratic (a + bx + cx²)</option>
              <option value="logistic">Logistic Saturation (S-Curve)</option>
            </select>
          </div>
        )}

        {/* t-Test Paired / Mu0 options */}
        {selectedType === 'ttest' && (
          <>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                2-Sample Mode
              </label>
              <select
                value={ttestPaired ? 'paired' : 'welch'}
                onChange={e => setTtestPaired(e.target.value === 'paired')}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              >
                <option value="welch">Unpaired Welch's t</option>
                <option value="paired">Paired Observations t</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] text-silver-500 block mb-1">
                1-Sample Hypothesized μ₀
              </label>
              <input
                type="number"
                step="0.1"
                value={ttestMu0}
                onChange={e => setTtestMu0(parseFloat(e.target.value) || 0)}
                className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
              />
            </div>
          </>
        )}

        {/* Extreme Value GEV options */}
        {selectedType === 'extremes' && (
          <div>
            <label className="text-[10px] text-silver-500 block mb-1">
              Block length ({time?.step === 'month' ? 'months' : time?.step === 'year' ? 'years' : 'rows'} per block)
            </label>
            <input
              type="number"
              min={1}
              max={3660}
              value={gevBlockSize}
              onChange={e => setGevBlockSize(parseInt(e.target.value, 10) || 12)}
              className="w-full bg-ink-950 border border-ink-700 rounded-lg px-2.5 py-1.5 text-xs text-silver-100"
            />
          </div>
        )}
      </div>

      {/* Submit Button */}
      <div className="flex justify-end pt-2">
        <button
          onClick={handleRun}
          disabled={isRunning || !primaryCol}
          className="px-6 py-2.5 rounded-xl bg-gold-400 hover:bg-gold-400/90 disabled:opacity-40 text-ink-950 font-extrabold text-xs flex items-center space-x-2 transition-all shadow-lg shadow-gold-400/20"
        >
          <Play className="w-4 h-4 fill-current" />
          <span>{isRunning ? 'Computing Statistics...' : 'Execute Statistical Analysis'}</span>
        </button>
      </div>
    </div>
  );
};
