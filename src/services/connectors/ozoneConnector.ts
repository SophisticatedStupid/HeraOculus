/** Tropospheric ozone of one place, from the OMI/MLS grid that comes with the app (scripts/build_ozone.py). */
import type { ConnectorFetchOptions, ConnectorFetchResult, EarthDataConnector, VariableId } from './types';
import { globalCoverage } from './types';
import { processTimeSeries } from '../statistics';
import { NO_DATA, readCell } from '../bundledGrid';

export const ozoneConnector: EarthDataConnector = {
  id: 'omi-mls-ozone',
  name: 'NASA Goddard OMI/MLS ozone',
  shortName: 'OMI/MLS',
  description: 'Monthly tropospheric column ozone at 1°, October 2004 to December 2024.',
  baseUrl: 'https://doi.org/10.5281/zenodo.14872260',
  capabilities: {
    timeSeries: true,
    mapTiles: false,
    catalogSearch: false,
    pointSubset: true,
    regionSubset: false,
    coverage: globalCoverage('Whole world at 1°. Near the poles there are no values in the dark months.'),
  },
  supportedVariables: ['ozone'],
  provenanceType: 'satellite_observation',
  requiresAuth: false,
  requiresProxy: false,
  supportsVariable: (id: VariableId) => id === 'ozone',

  async fetchTimeSeries({ lat, lon }: ConnectorFetchOptions): Promise<ConnectorFetchResult> {
    const about = { provenance: 'satellite_observation', sourceLabel: 'OMI and MLS on the Aura satellite, NASA Goddard (1°)' } as const;
    try {
      const { meta, months } = await readCell('ozone', lat, lon);
      // Bytes hold 3 * Dobson units.
      const values = months.map(({ date, code }) => ({ date, value: code === NO_DATA ? null : +(code / 3).toFixed(2) }));
      const valid = values.filter((v) => v.value !== null);
      return {
        ...about,
        points: valid.length ? processTimeSeries(values) : [],
        unavailable: valid.length ? undefined : true,
        statusMessage: valid.length
          ? `${valid.length} months of ozone between the ground and the top of the troposphere, ${meta.first.slice(0, 4)} to 2024. It is the ozone of OMI minus the stratosphere of MLS. Satellite records of this ozone can disagree even on the direction of a trend, so compare with ozone soundings before you publish one.`
          : 'The satellites have no ozone record here.',
        dataVersion: meta.version,
        downloadedAt: meta.downloadedAt,
        latestValidObservation: valid[valid.length - 1]?.date,
      };
    } catch (err) {
      return { ...about, points: [], statusMessage: `The ozone record could not be loaded: ${err instanceof Error ? err.message : String(err)}.` };
    }
  },
};
