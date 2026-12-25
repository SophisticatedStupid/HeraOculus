/** The trend shown in the explorer, as a record for reports, notebooks and questions. */
import { EarthVariable, HotspotRegion, PROVENANCE_META, TimeSeriesPoint, TrendAnalysisResult } from '../types/earthScience';
import { banglaTrend } from './bangla';
import type { AnalysisRecord } from './results';
import { rateDigits } from './statistics';

/** Null while there is nothing real to file: synthetic demonstration data never enter a report. */
export function trendRecord(region: HotspotRegion, variable: EarthVariable, points: TimeSeriesPoint[], stats: TrendAnalysisResult): AnalysisRecord | null {
  if (!stats.slopeRangePerDecade || stats.provenance === undefined || stats.provenance === 'synthetic_demo' || points.length === 0) return null;
  const [low, high] = stats.slopeRangePerDecade;
  const { unit } = variable;
  const column = `${variable.name} (${unit})`;
  const digits = rateDigits(stats.slopePerDecade);
  const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
  const p = stats.mkPValue;
  const measured = points.filter((x) => x.raw !== null);
  const [start, end] = [measured[0].date.slice(0, 7), measured[measured.length - 1].date.slice(0, 7)];
  return {
    kind: 'trend',
    title: `Trend: ${variable.name}`,
    place: region.name,
    findings: [
      p < 0.05
        ? `${variable.name} ${stats.slopePerDecade > 0 ? 'rises' : 'falls'} by ${Math.abs(stats.slopePerDecade).toFixed(rateDigits(stats.slopePerDecade))} ${unit} per decade.`
        : `${variable.name} shows no clear trend.`,
      `Best estimate: ${signed(stats.slopePerDecade)} ${unit} per decade, 95% range ${signed(low)} to ${signed(high)}, p ${p < 0.001 ? '< 0.001' : `= ${p.toFixed(3)}`}, ${start} to ${end}.`,
    ],
    bangla: banglaTrend(variable.name, unit, stats.slopePerDecade, [low, high], p, start, end),
    method: `Least-squares trend of the monthly values minus the mean of each calendar month; its range is widened for persistence with the effective sample size of Santer et al. (2008). Significance: ${stats.trendTestMethod}. Theil-Sen slope for comparison: ${signed(stats.sensSlopePerDecade)} ${unit} per decade.`,
    limits: [
      'A trend describes this period only. It does not say what caused the change, and it is not a forecast.',
      ...(stats.trendTestWarnings ?? []),
      ...(stats.missingCount ? [`${stats.missingCount} of ${points.length} months have no value.`] : []),
    ],
    references: [
      'Hirsch & Slack (1984), Water Resources Research 20, 727-732 (seasonal Kendall test).',
      'Santer et al. (2008), Int. J. Climatology 28, 1703-1722 (trend uncertainty with persistence).',
      ...(stats.provenance === 'user_upload' ? [] : [`Data: ${stats.provenanceSource ?? PROVENANCE_META[stats.provenance].label}.`]),
    ],
    table: { columns: ['Month', column, 'Difference from the usual month'], rows: points.map((x) => [x.date.slice(0, 7), x.raw, x.anomaly ?? null]) },
    checks: [{ column, method: 'monthly', perDecade: stats.slopePerDecade, low, high, p }],
    source: stats.provenanceSource ?? PROVENANCE_META[stats.provenance].label,
    dataVersion: stats.dataVersion,
    downloadedAt: stats.downloadedAt,
  };
}
