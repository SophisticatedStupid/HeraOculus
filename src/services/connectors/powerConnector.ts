/**
 * NASA POWER Connector — Refactored from nasaData.ts fetchLiveNasaPowerData
 * Implements EarthDataConnector for NASA POWER monthly API (MERRA-2/GLDAS reanalysis)
 */
import type {
  EarthDataConnector,
  ConnectorCapabilities,
  ConnectorFetchOptions,
  ConnectorFetchResult,
  VariableId,
  TimeSeriesPoint,
} from './types';
import { globalCoverage } from './types';
import { fromPowerUnits, isImerg, powerFirstYear, powerTimeStandard } from './powerUnits';
import { processTimeSeries } from '../statistics';
import { downloadJson, powerVersion } from '../downloads';

interface PowerMonthly {
  header?: { api?: { version?: string }; sources?: string[] };
  properties?: { parameter?: Record<string, Record<string, number>> };
}

// ── Expanded NASA POWER parameter map ─────────────────────────────────

export const POWER_PARAM_MAP: Partial<Record<VariableId, string>> = {
  // Original mappings
  temp_air: 'T2M',            // Temperature at 2 Meters (°C)
  precip: 'PRECTOTCORR',      // Precipitation Corrected (mm/day → mm/month)
  precip_sat: 'IMERG_PRECTOT', // GPM IMERG satellite rain (mm/day → mm/month)
  lst_day: 'TS',              // Earth Skin Temperature (°C)
  evapo: 'EVLAND',            // Evaporation Land (mm/day → mm/month)
  aod: 'AOD_55',              // Aerosol Optical Depth 550nm (dimensionless)

  // Expanded Phase 1 mappings
  pressure: 'PS',              // Surface Pressure (kPa)
  humidity: 'RH2M',            // Relative Humidity at 2m (%)
  specific_humidity: 'QV2M',   // Specific Humidity at 2m (g/kg)
  wind_speed: 'WS10M',         // Wind Speed at 10m (m/s)
  radiation_sw: 'ALLSKY_SFC_SW_DWN',  // Shortwave Radiation (W/m²)
  radiation_lw: 'ALLSKY_SFC_LW_DWN',  // Longwave Radiation (W/m²)
  albedo: 'ALLSKY_SRF_ALB',           // Surface Albedo (fraction)
  snow_depth: 'SNODP',         // Snow Depth (cm)
  snow_precip: 'PRECSNO',      // Snowfall (mm/day → mm/month)
  ozone_total: 'TO3',          // Total Column Ozone (DU)
  soil_moist_top: 'GWETTOP',   // Top Soil Wetness (0-1)
  soil_moist_prof: 'GWETPROF', // Profile Soil Wetness (0-1)
};

// ── In-memory cache ───────────────────────────────────────────────────

const powerCache = new Map<string, ConnectorFetchResult>();

// ── Connector implementation ──────────────────────────────────────────

const powerCapabilities: ConnectorCapabilities = {
  timeSeries: true,
  mapTiles: false,
  catalogSearch: false,
  pointSubset: true,
  regionSubset: false,
  coverage: globalCoverage(
    'Global — NASA POWER MERRA-2 / GLDAS reanalysis on a 0.5°×0.625° grid, 1981–present. Every valid lat/lon is served; polar-night and missing cells return explicit fill values rather than fabricated data.'
  ),
};

const SUPPORTED_VARIABLES: VariableId[] = Object.keys(POWER_PARAM_MAP) as VariableId[];

export const powerConnector: EarthDataConnector = {
  id: 'nasa-power',
  name: 'NASA POWER Monthly API',
  shortName: 'NASA POWER',
  description:
    'NASA Prediction Of Worldwide Energy Resources — gridded monthly data from MERRA-2, GLDAS, and CERES reanalysis products. Covers 1981–present, global 0.5°×0.625° grid.',
  baseUrl: 'https://power.larc.nasa.gov/api/temporal/monthly/point',
  capabilities: powerCapabilities,
  supportedVariables: SUPPORTED_VARIABLES,
  provenanceType: 'reanalysis_model',
  requiresAuth: false,
  requiresProxy: false,

  supportsVariable(variableId: VariableId): boolean {
    return variableId in POWER_PARAM_MAP;
  },

  async fetchTimeSeries(options: ConnectorFetchOptions): Promise<ConnectorFetchResult> {
    const { lat, lon, variableId } = options;
    // Default end year is the current calendar year; never silently capped at 2024.
    const currentYear = new Date().getFullYear();
    const endYear = options.endYear ?? currentYear;
    const nasaParam = POWER_PARAM_MAP[variableId];
    const startYear = powerFirstYear(nasaParam ?? '', options.startYear ?? 1995);

    if (!nasaParam) {
      return {
        points: [],
        provenance: 'reanalysis_model',
        sourceLabel: 'NASA POWER',
        statusMessage: `Variable "${variableId}" is not supported by NASA POWER.`,
      };
    }

    // Check cache — cache key includes the requested date range so different ranges never collide.
    const cacheKey = `${lat.toFixed(2)}_${lon.toFixed(2)}_${variableId}_${startYear}_${endYear}`;
    const cached = powerCache.get(cacheKey);
    if (cached) {
      return {
        ...cached,
        points: cached.points.map(p => ({ ...p })),
      };
    }

    const url =
      `https://power.larc.nasa.gov/api/temporal/monthly/point` +
      `?parameters=${nasaParam}` +
      `&community=RE` +
      `&longitude=${lon.toFixed(2)}` +
      `&latitude=${lat.toFixed(2)}` +
      `&start=${startYear}` +
      `&end=${endYear}` +
      `&format=JSON${powerTimeStandard(nasaParam)}`;

    try {
      const { data: json, downloadedAt } = await downloadJson<PowerMonthly>(url, { signal: options.signal, timeoutMs: 25_000, retryDelaysMs: [1500] });
      const parameterData = json?.properties?.parameter?.[nasaParam];

      if (!parameterData || typeof parameterData !== 'object') {
        throw new Error('Invalid NASA POWER payload format');
      }

      const rawPoints: { date: string; value: number | null }[] = [];
      let validCount = 0;
      let actualMinYear = endYear;
      let actualMaxYear = startYear;
      let latestValidObservation: string | null = null;

      for (const key of Object.keys(parameterData)) {
        if (key.length !== 6) continue;

        const yearStr = key.substring(0, 4);
        const monthStr = key.substring(4, 6);
        const yearNum = parseInt(yearStr, 10);
        const monthNum = parseInt(monthStr, 10);

        // Skip month 13 (annual summary) — annual summary keys are not monthly observations.
        if (monthNum < 1 || monthNum > 12) continue;

        let val: number = parameterData[key];

        // Preserve -999.0 fill values (polar night, missing data) as explicit null slots
        // so seasonal index alignment (y * 12 + m) remains intact.
        if (typeof val !== 'number' || !isFinite(val) || val <= -900) {
          rawPoints.push({
            date: `${yearStr}-${monthStr}`,
            value: null,
          });
          if (yearNum < actualMinYear) actualMinYear = yearNum;
          if (yearNum > actualMaxYear) actualMaxYear = yearNum;
          continue;
        }

        val = fromPowerUnits(nasaParam, val, yearNum, monthNum);

        validCount++;
        rawPoints.push({
          date: `${yearStr}-${monthStr}`,
          value: +val.toFixed(2),
        });
        if (yearNum < actualMinYear) actualMinYear = yearNum;
        if (yearNum > actualMaxYear) actualMaxYear = yearNum;
        const dateStr = `${yearStr}-${monthStr}`;
        if (!latestValidObservation || dateStr > latestValidObservation) {
          latestValidObservation = dateStr;
        }
      }

      if (validCount < 24) {
        throw new Error(`Insufficient valid data points (${validCount}) from NASA POWER`);
      }

      // Ensure chronological sorting
      rawPoints.sort((a, b) => a.date.localeCompare(b.date));

      const requestedRange = `${startYear}-${endYear}`;
      const actualRange = `${actualMinYear}-${actualMaxYear}`;

      const result: ConnectorFetchResult = {
        points: processTimeSeries(rawPoints),
        provenance: isImerg(nasaParam) ? 'satellite_observation' : 'reanalysis_model',
        sourceLabel: isImerg(nasaParam) ? 'GPM IMERG satellite rain, through NASA POWER' : `NASA POWER (${nasaParam})`,
        statusMessage: `Successfully retrieved ${validCount} valid months (${rawPoints.length - validCount} missing/polar-night slots preserved) of NASA POWER (${nasaParam}) from ${requestedRange}; data available through ${actualMaxYear}.`,
        requestedRange,
        actualRange,
        latestValidObservation: latestValidObservation || undefined,
        dataVersion: powerVersion(json),
        downloadedAt,
      };

      // Cache the result
      powerCache.set(cacheKey, {
        ...result,
        points: result.points.map(p => ({ ...p })),
      });

      return result;
    } catch (err) {
      options.signal?.throwIfAborted();
      console.warn(`NASA POWER connector error for ${variableId}:`, err);
      return {
        points: [],
        provenance: 'reanalysis_model',
        sourceLabel: 'NASA POWER',
        statusMessage: `NASA POWER request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
