/** The best gridded source for the mean of an area. */
import type { ConnectorFetchResult, VariableId } from './types';
import type { Country } from '../countries';
import { fetchCountryMean } from './powerCountry';

export interface AreaMeanOptions {
  startYear?: number;
  endYear?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export async function fetchAreaMean(area: Country, variableId: VariableId, options: AreaMeanOptions = {}): Promise<ConnectorFetchResult> {
  return fetchCountryMean(area, variableId, options);
}
