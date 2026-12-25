/**
 * Sea surface temperature and root-zone soil moisture of one place, read from the monthly maps of
 * NASA GIBS (see gibsValues.ts). NASA POWER lists soil moisture in m³/m³ but has no monthly values.
 */
import type { ConnectorFetchOptions, ConnectorFetchResult, EarthDataConnector, ProvenanceTier, VariableId } from './types';
import { globalCoverage } from './types';
import { processTimeSeries } from '../statistics';
import { savedOr } from '../downloads';
import { GIBS, GibsMonthly, MonthValue, readMonthly } from '../gibsValues';

interface Product extends GibsMonthly {
  tier: ProvenanceTier;
  source: string;
  version: string;
  name: string;
  empty: string;
  note: string;
}

const PRODUCTS: Partial<Record<VariableId, Product>> = {
  sst: {
    layer: 'MODIS_Aqua_L3_SST_Thermal_4km_Night_Monthly', colours: 'MODIS_Sea_Surface_Temperature', first: '2002-07', convert: (v) => +v.toFixed(3),
    tier: 'satellite_observation', source: 'MODIS on Aqua, night, 4 km, through NASA GIBS', version: 'MODIS Aqua L3 SST Thermal Monthly 4km Nighttime V2019.0, from NASA GIBS',
    name: 'night sea surface temperature', empty: 'The satellite has no sea temperature here. Choose a point in the open sea: land, sea ice and coasts have none.',
    note: 'It is measured at night, so that sunshine does not warm the top layer, and only without clouds. NASA\'s map gives it to within a step of 0.15 °C.',
  },
  soil_moist: {
    layer: 'MERRA2_Soil_Water_Root_Zone_Monthly', colours: 'MERRA2_Soil_Water_Root_Zone_Monthly', first: '1995-01', convert: (v) => +v.toFixed(5),
    tier: 'reanalysis_model', source: 'MERRA-2 root zone (0-100 cm), through NASA GIBS', version: 'MERRA-2 M2TMNXLND V5.12.4, from NASA GIBS',
    name: 'root-zone soil moisture', empty: 'There is no soil moisture here. Choose a point on land.',
    note: 'It is calculated by a land model from corrected rain, not measured in the soil, and does not know irrigation or groundwater pumping. A change in the rain data behind it can look like a trend, so check for a sudden step. NASA\'s map gives it to within a step of 0.0025.',
  },
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Removes a calendar month from every year once one of its values was beyond the scale of the map.
 * Removing only those values would take away just the most extreme years and bend the trend.
 */
export function withoutCutMonths(months: MonthValue[]): { months: MonthValue[]; removed: string[] } {
  const cut = new Set(months.filter((m) => m.beyond).map((m) => Number(m.date.slice(5))));
  return {
    months: cut.size ? months.map((m) => (cut.has(Number(m.date.slice(5))) ? { date: m.date, value: null } : m)) : months,
    removed: [...cut].sort((a, b) => a - b).map((m) => MONTHS[m - 1]),
  };
}

export const gibsMonthlyConnector: EarthDataConnector = {
  id: 'gibs-monthly',
  name: 'NASA GIBS monthly maps',
  shortName: 'GIBS monthly',
  description: 'Night sea surface temperature from MODIS on Aqua, 2002 to now, and root-zone soil moisture from MERRA-2, 1995 to now.',
  baseUrl: GIBS,
  capabilities: {
    timeSeries: true,
    mapTiles: false,
    catalogSearch: false,
    pointSubset: true,
    regionSubset: false,
    coverage: globalCoverage('Sea surface temperature over ice-free sea at 4 km; soil moisture over land at 0.5° x 0.625°.'),
  },
  supportedVariables: Object.keys(PRODUCTS) as VariableId[],
  provenanceType: 'satellite_observation',
  requiresAuth: false,
  requiresProxy: false,
  supportsVariable: (id: VariableId) => id in PRODUCTS,

  async fetchTimeSeries({ lat, lon, variableId, signal }: ConnectorFetchOptions): Promise<ConnectorFetchResult> {
    const product = PRODUCTS[variableId];
    const about = { provenance: product?.tier ?? 'satellite_observation', sourceLabel: product?.source ?? 'NASA GIBS' } as const;
    if (!product) return { ...about, points: [], statusMessage: `NASA GIBS has no monthly map for "${variableId}".` };
    try {
      const series = await savedOr(`${GIBS}#${product.layer}/${lat.toFixed(3)},${lon.toFixed(3)}`, 7, () => readMonthly(product, lat, lon, signal));
      const { months, removed } = withoutCutMonths(series.data);
      const valid = months.filter((p) => p.value !== null);
      if (valid.length < 24) {
        const statusMessage = removed.length > 0 ? 'Nearly every month here has values beyond the scale of NASA\'s map, so no fair series is possible.' : product.empty;
        return { ...about, points: [], unavailable: true, statusMessage };
      }
      return {
        ...about,
        points: processTimeSeries(months),
        statusMessage: `${valid.length} months of ${product.name} since ${product.first.slice(0, 4)}. ${product.note}${removed.length ? ` ${removed.join(', ')} ${removed.length > 1 ? 'are' : 'is'} left out in all years, because some values there lie beyond the scale of the map.` : ''}`,
        dataVersion: product.version,
        downloadedAt: series.downloadedAt,
        latestValidObservation: valid[valid.length - 1].date,
      };
    } catch (err) {
      signal?.throwIfAborted();
      return { ...about, points: [], statusMessage: `NASA GIBS did not answer: ${err instanceof Error ? err.message : String(err)}.` };
    }
  },
};
