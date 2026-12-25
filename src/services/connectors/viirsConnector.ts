/**
 * Vegetation (NDVI, EVI) and night land surface temperature of one place from VIIRS on the
 * NOAA-20 satellite, read from NASA GIBS: 1 km pixels, for temperature cells of 0.05° (about 5 km).
 *
 * GIBS serves the monthly products as maps in which every colour stands for one narrow
 * range of values. Asking for a small picture for each month and looking its centre up in
 * NASA's own table gives the value to within half a step (0.0025 for NDVI, 0.3 °C for temperature).
 */
import type { ConnectorFetchOptions, ConnectorFetchResult, EarthDataConnector, VariableId } from './types';
import { globalCoverage } from './types';
import { processTimeSeries } from '../statistics';
import { savedOr } from '../downloads';
import { GIBS, readMonthly } from '../gibsValues';
import { modisConnector } from './modisConnector';

interface Product {
  layer: string;
  colours: string;
  name: string;
  /** Turns the value of the colour table into the unit of the app. */
  convert: (value: number) => number;
  version: string;
  size: string;
  empty: string;
  note: string;
}
const vegetation = (index: string, note: string): Product => ({
  layer: `VIIRS_NOAA20_L3_${index}_Monthly`, colours: `MODIS_L3_${index}`, name: index, convert: (v) => +v.toFixed(4), version: 'VJ113A3 v002', size: '1 km',
  empty: 'The satellite saw plants or soil here', note,
});
const PRODUCTS: Partial<Record<VariableId, Product>> = {
  ndvi: vegetation('NDVI', 'Nine years are short for a trend: a whole area has a record since 2000.'),
  evi: vegetation('EVI', 'Nine years are short for a trend.'),
  lst_night: {
    layer: 'VIIRS_NOAA20_L3_Land_Surface_Temp_Monthly_Night', colours: 'MODIS_Land_Surface_Temp', name: 'night surface temperature',
    convert: (kelvin) => +(kelvin - 273.15).toFixed(2), version: 'VJ121C3 v002', size: '0.05° (about 5 km)',
    empty: 'The satellite saw the ground at night here',
    note: 'Nine years are short for a trend. This is the temperature of the ground at about 1:30 at night, not of the air, and only from nights without clouds. In cloudy places, such as the humid tropics, satellites differ by several degrees.',
  },
};
const FIRST_YEAR = 2018;

export const viirsConnector: EarthDataConnector = {
  id: 'gibs-viirs',
  name: 'NASA GIBS VIIRS land',
  shortName: 'VIIRS',
  description: 'Monthly NDVI, EVI and night surface temperature from VIIRS on NOAA-20, 2018 to now. Successor of MODIS on Terra, which stopped on 1 December 2026.',
  baseUrl: GIBS,
  capabilities: {
    timeSeries: true,
    mapTiles: false,
    catalogSearch: false,
    pointSubset: true,
    regionSubset: false,
    coverage: globalCoverage('Global land, monthly, 2018 to now, 1 km for NDVI and EVI, 0.05° for temperature. Water has no value; NDVI and EVI also have none for snow and polar night.'),
  },
  supportedVariables: ['ndvi', 'evi', 'lst_night'],
  provenanceType: 'satellite_observation',
  requiresAuth: false,
  requiresProxy: false,
  supportsVariable: (id: VariableId) => id in PRODUCTS,

  async fetchTimeSeries({ lat, lon, variableId, signal }: ConnectorFetchOptions): Promise<ConnectorFetchResult> {
    const product = PRODUCTS[variableId];
    if (!product) {
      return { points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS', statusMessage: `Variable "${variableId}" is not supported by the VIIRS connector.` };
    }
    try {
      const series = await savedOr(`${GIBS}#${product.layer}/${lat.toFixed(3)},${lon.toFixed(3)}`, 7, () => readMonthly({ ...product, first: `${FIRST_YEAR}-01` }, lat, lon, signal));
      const valid = series.data.filter((p) => p.value !== null);
      if (valid.length < 24) {
        return {
          points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS (NOAA-20)', unavailable: true,
          statusMessage: `${product.empty} in only ${valid.length} months since ${FIRST_YEAR}. This is usual over water${variableId === 'lst_night' ? '' : ', ice and permanent snow'}. Choose a point on land.`,
        };
      }
      return {
        points: processTimeSeries(series.data),
        provenance: 'satellite_observation',
        sourceLabel: `VIIRS on NOAA-20 (${product.version.split(' ')[0]}), ${product.size}, through NASA GIBS`,
        statusMessage: `${valid.length} months of VIIRS ${product.name} since ${FIRST_YEAR}. ${product.note}`,
        dataVersion: `${product.version}, from NASA GIBS`,
        downloadedAt: series.downloadedAt,
        latestValidObservation: valid[valid.length - 1].date,
      };
    } catch (err) {
      signal?.throwIfAborted();
      if (variableId === 'lst_night') {
        const reason = err instanceof Error ? err.message : String(err);
        return { points: [], provenance: 'satellite_observation', sourceLabel: 'VIIRS (NOAA-20)', statusMessage: `The night surface temperature could not be downloaded: ${reason}. Try again in a few minutes.` };
      }
      console.warn('VIIRS request failed, trying MODIS:', err);
      return modisConnector.fetchTimeSeries({ lat, lon, variableId, signal });
    }
  },
};
