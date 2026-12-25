/** The series of one place from its best real source, or the reason why there is none. */
import { connectorRegistry } from './registry';
import { powerConnector } from './powerConnector';
import type { ConnectorFetchResult, VariableId } from './types';

const LEAST_MONTHS = 24;

/** Never returns invented values. Throws only when `signal` is aborted. */
export async function fetchPoint(lat: number, lon: number, variableId: VariableId, signal?: AbortSignal): Promise<ConnectorFetchResult> {
  const { connector } = connectorRegistry.getBestConnector(variableId, lat, lon);
  const none = (statusMessage: string, unavailable?: true): ConnectorFetchResult => ({
    points: [], unavailable, provenance: connector?.provenanceType ?? 'reanalysis_model', sourceLabel: connector?.name ?? 'No source', statusMessage,
  });
  const elsewhere = connectorRegistry.findForVariable(variableId).map((c) => c.capabilities.coverage.description);
  if (!connector?.capabilities.timeSeries) {
    return none(`No source has this variable here.${elsewhere.length ? ` It is available for: ${elsewhere.join('; ')}` : ''}`, true);
  }
  // NASA POWER stands in for another source of the same variable, and the page names it.
  const sources = [connector, ...(connector !== powerConnector && powerConnector.supportsVariable(variableId) ? [powerConnector] : [])];
  const reasons: string[] = [];
  for (const source of sources) {
    try {
      const result = await source.fetchTimeSeries({ lat, lon, variableId, signal });
      signal?.throwIfAborted();
      if (result.unavailable) return { ...result, points: [] };
      if (result.points.filter((p) => p.raw !== null).length >= LEAST_MONTHS) return result;
      reasons.push(result.statusMessage);
    } catch (err) {
      signal?.throwIfAborted();
      reasons.push(`${source.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return none(reasons.join(' '));
}
