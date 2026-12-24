import {
  EarthVariable,
  HotspotRegion,
  PROVENANCE_META,
  TimeSeriesPoint,
  TrendAnalysisResult,
} from '../types/earthScience';

const sourceOf = (stats: TrendAnalysisResult) => stats.provenanceSource ?? 'unspecified source';

/** Citation that names the data actually analysed, never just the variable's usual missions. */
export function buildCitation(region: HotspotRegion, variable: EarthVariable, stats: TrendAnalysisResult): string {
  const base = `HeraOculus (2026). Trend and significance analysis of ${variable.name} in ${region.name} (${stats.startDate} to ${stats.endDate}).`;
  switch (stats.provenance) {
    case 'synthetic_demo':
      return `${base} SYNTHETIC DEMONSTRATION DATA: computer-generated, not observations. Not citable as evidence.`;
    case 'user_upload':
      return `${base} Based on user-supplied data (${sourceOf(stats)}); cite the original data provider.`;
    case undefined:
      return `${base} Data source not recorded.`;
    default:
      return `${base} Data: ${sourceOf(stats)} (${PROVENANCE_META[stats.provenance].label}). Cite the data provider as well.`;
  }
}

/** CSV with the data source on every row and no comment lines, so it re-imports cleanly. */
export function buildCsv(
  region: HotspotRegion,
  variable: EarthVariable,
  points: TimeSeriesPoint[],
  stats: TrendAnalysisResult
): string {
  // A country mean belongs to no single coordinate.
  const [lat, lon] = region.country ? ['', ''] : region.coordinates.map((c) => c.toFixed(4));
  const tier = stats.provenance ?? 'unknown';
  // Simple CSV readers split on every comma, so keep commas out of the text.
  const source = sourceOf(stats).replace(/[",\s]+/g, ' ').trim();
  const header = `Date,Year,Month,Latitude,Longitude,Raw_${variable.id},MovingAvg_12Mo,Deseasonalized_Anomaly,Trend_OLS,CI95_Lower,CI95_Upper,Data_Type,Data_Source`;
  const rows = points.map(p =>
    [
      p.date, p.year, p.month, lat, lon, p.raw ?? '', p.movingAvg ?? '', p.anomaly ?? '', p.trend ?? '',
      p.ciLower ?? '', p.ciUpper ?? '', tier, source,
    ].join(',')
  );
  return `${[header, ...rows].join('\n')}\n`;
}
