/**
 * Phase 2 Scientific Computing Backend Client (/api/v1/*).
 * Communicates with the FastAPI engine via Vite dev proxy (/api -> http://127.0.0.1:8000),
 * VITE_BACKEND_URL, or a runtime-configurable URL override stored in localStorage.
 */

import type { ProvenanceTier } from '../types/earthScience';

const BACKEND_URL_STORAGE_KEY = 'heraoculus_phase2_backend_url';

export interface BackendProvenance {
  tier: ProvenanceTier;
  source_name: string;
  dataset_id: string;
  is_live: boolean;
  status_message: string;
  citation?: string | null;
}

export interface Phase2SeriesHandoff {
  title: string;
  variableId?: string;
  unit?: string;
  regionName?: string;
  dates: string[];
  values: (number | null)[];
  provenanceTier?: ProvenanceTier;
}

export interface AuthStatusResponse {
  earthdata_configured: boolean;
  earthdata_source: string;
  firms_configured: boolean;
  firms_source: string;
  keyless_feeds_available: string[];
}

export interface HealthResponse {
  status: string;
  version: string;
  capabilities: Record<string, boolean>;
  auth: AuthStatusResponse;
}

export interface SarimaRequest {
  dates: string[];
  values: (number | null)[];
  forecast_steps?: number;
  seasonal_period?: number;
  auto_order?: boolean;
  order?: [number, number, number];
  seasonal_order?: [number, number, number, number];
  holdout_size?: number;
  variable_name?: string;
}

export interface AutoMlRequest {
  columns: Record<string, (number | string | null)[]>;
  target: string;
  features: string[];
  dates?: string[];
  latitude?: string;
  longitude?: string;
  group?: string;
  task: 'auto' | 'classification' | 'regression';
  split: 'auto' | 'time' | 'spatial' | 'group' | 'random';
  /** Earlier values of every numeric column used as predictors, 0 to 12 steps back. */
  past_steps?: number;
  /** A real forecast: nothing from the same date is used. */
  only_past?: boolean;
}

export interface MlJobState {
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress?: number;
  message: string;
  result?: AutoMlResponse;
}

type Range = [number, number] | null;

export interface MlPrediction {
  row: number;
  date: string | null;
  predicted: number | string;
  /** 90% prediction range (numbers), or the categories that cannot be ruled out. */
  low?: number;
  high?: number;
  possible?: string[];
  /** Unlike anything in the training rows. */
  unfamiliar: boolean;
}

interface AutoMlCommon {
  target: string;
  features: string[];
  split: 'time' | 'spatial' | 'group' | 'random';
  split_description: string;
  n_train: number;
  n_test: number;
  error_name: string;
  ranges: { target_pct: number; margin: number | null; held_pct: number; n_calibration: number };
  trust: { threshold: number; test_outside_pct: number; error_inside: number | null; error_outside: number | null };
  models: { name: string; kind: 'model' | 'simple guess'; cv_error: number; cv_spread: number }[];
  best_model: string;
  baseline: string;
  verdict: 'better' | 'worse' | 'no_clear_difference' | 'unclear';
  importance: { feature: string; error_increase: number; spread: number }[];
  test_predictions: (MlPrediction & { actual: number | string })[];
  new_predictions: (MlPrediction & { probability?: number })[];
  cautions: string[];
  notes: string[];
  seed: number;
}

export type AutoMlResponse = AutoMlCommon &
  (
    | {
        task: 'regression';
        metrics: {
          rmse: number;
          rmse_ci: Range;
          mae: number;
          r2: number;
          r2_ci: Range;
          baseline_rmse: number;
          improvement_pct: number;
          improvement_ci: Range;
        };
      }
    | {
        task: 'classification';
        metrics: {
          accuracy_pct: number;
          accuracy_ci: Range;
          balanced_accuracy_pct: number;
          balanced_accuracy_ci: Range;
          baseline_accuracy_pct: number;
          improvement_pct: number;
          improvement_ci: Range;
        };
        confusion: { labels: string[]; counts: number[][] };
      }
  );

export interface SarimaForecastStep {
  date: string;
  mean: number;
  ci80_lower: number;
  ci80_upper: number;
  ci95_lower: number;
  ci95_upper: number;
}

export interface SarimaResponse {
  variable_name: string;
  n_total: number;
  n_valid: number;
  n_missing: number;
  selected_order: number[];
  selected_seasonal_order: number[];
  aic: number;
  bic: number;
  log_likelihood: number;
  historical_dates: string[];
  observed: (number | null)[];
  fitted: (number | null)[];
  forecast: SarimaForecastStep[];
  diagnostics: {
    ljung_box_q: number | null;
    ljung_box_p: number | null;
    shapiro_p: number | null;
    residual_std: number | null;
  };
  holdout: {
    holdout_steps: number;
    rmse: number;
    mae: number;
    mape_pct: number | null;
  } | null;
  decomposition: {
    trend: (number | null)[];
    seasonal: (number | null)[];
    residual: (number | null)[];
  } | null;
  model_candidates: Array<{
    order: number[];
    seasonal_order: number[];
    aic: number;
    bic: number;
  }>;
}

export interface BayesianMcmcRequest {
  dates: string[];
  values: (number | null)[];
  model_type: 'robust_ar1' | 'changepoint';
  chains?: number;
  draws?: number;
  burn_in?: number;
  seed?: number;
}

export interface McmcParamSummary {
  mean: number;
  median: number;
  sd: number;
  hdi_95_low: number;
  hdi_95_high: number;
  ci_95_low: number;
  ci_95_high: number;
  r_hat: number;
  ess: number;
}

export interface BayesianMcmcResponse {
  model_type: 'robust_ar1' | 'changepoint';
  model_description: string;
  n_total: number;
  n_valid: number;
  n_missing: number;
  valid_dates: string[];
  observed_valid: number[];
  diagnostics: {
    chains: number;
    draws_per_chain: number;
    burn_in: number;
    mean_acceptance_rate: number;
    converged: boolean;
    all_warnings?: string[];
  };
  parameters: Record<string, McmcParamSummary>;
  estimated_changepoint_date?: string;
  estimated_changepoint_index?: number;
  probability_of_direction: {
    p_positive: number;
    p_negative: number;
    direction: string;
    certainty: number;
  };
  posterior_histogram_decade: {
    centers: number[];
    density: number[];
  };
  traces_slope_decade: number[][];
  predictive_trend: {
    t_years: number[];
    mean: number[];
    ci95_low: number[];
    ci95_high: number[];
    ci50_low: number[];
    ci50_high: number[];
  };
}

export interface ExtremeValueRequest {
  values: (number | null)[];
  dates?: string[];
  mode: 'gev_block_maxima' | 'gpd_pot';
  /** Values per block; omit for one-year blocks. */
  block_size?: number;
  observation_frequency?: 'daily' | 'monthly' | 'annual' | 'irregular';
  threshold_quantile?: number;
  /** Count each run of extremes as one event when they cluster (default true). */
  decluster?: boolean;
  return_periods?: number[];
}

export interface ExtremeValueResponse {
  mode: 'gev_block_maxima' | 'gpd_pot';
  family_classification: string;
  n_samples: number;
  n_exceedances?: number;
  declustered?: boolean;
  threshold?: number;
  threshold_quantile?: number;
  exceedance_rate_per_period?: number;
  parameters: Record<string, number>;
  goodness_of_fit: {
    ks_statistic: number;
    ks_p_value: number;
  };
  block_maxima?: number[];
  block_labels?: string[];
  empirical_return_plot: Array<{ return_period: number; value: number }>;
  return_levels: Array<{
    return_period: number;
    return_period_unit?: string;
    return_level: number;
    ci95_low: number | null;
    ci95_high: number | null;
  }>;
  ci_method?: 'profile_likelihood';
  temporal?: {
    frequency?: string;
    frequency_source?: string;
    block_duration_years?: number;
    obs_per_year?: number;
    span_years?: number;
    exposure_years?: number;
    n_observations: number;
    n_valid: number;
    n_duplicates: number;
    n_gaps: number;
    is_monotonic: boolean;
    coverage_ratio?: number;
    return_period_unit?: string;
    temporal_assumption_valid?: boolean;
    notes?: string[];
    warnings?: string[];
  };
}

export interface SpatialFdrRequest {
  region_name?: string;
  center_lat?: number;
  center_lon?: number;
  grid_rows?: number;
  grid_cols?: number;
  n_years?: number;
  alpha?: number;
  correction_method?: 'bh' | 'by' | 'holm' | 'bonferroni';
  cube?: (number | null)[][][] | null;
  seed?: number;
  timestamps?: string[];
  time_step_years?: number;
  temporal_autocorr_correction?: 'none' | 'hamed_rao' | 'ar1';
}

export interface SpatialFdrResponse {
  region_name: string;
  provenance: BackendProvenance;
  dimensions: { time_steps: number; rows: number; cols: number };
  method: string;
  alpha: number;
  temporal?: {
    n_time_steps: number;
    time_step_years: number;
    source?: string;
    resolution?: string;
  };
  summary: {
    total_pixels: number;
    total_valid_pixels: number;
    excluded_pixels: number;
    tested_hypotheses: number;
    raw_significant_cells: number;
    fdr_significant_cells: number;
    false_positives_pruned: number;
    pct_area_raw_sig: number;
    pct_area_fdr_sig: number;
    field_significant: boolean;
    min_raw_p: number;
    min_adjusted_q: number;
    max_positive_slope_decade: number;
    min_negative_slope_decade: number;
    wilks_effective_alpha: number;
  };
  autocorrelation?: {
    temporal_correction: string;
    method: string;
    mean_abs_lag1_rho: number;
    mean_variance_correction: number;
    spatial_fdr_method: string;
    note: string;
  };
  images: {
    trend_png: string;
    fdr_png: string;
  };
  grid: {
    /** null for uploaded cubes, which carry no coordinates */
    latitudes: number[] | null;
    longitudes: number[] | null;
    slope_decade: number[][];
    p_values: number[][];
    q_values: number[][];
    raw_significant: boolean[][];
    fdr_significant: boolean[][];
  };
}

export interface FirmsQueryRequest {
  west: number;
  south: number;
  east: number;
  north: number;
  source?: 'VIIRS_NOAA20_NRT' | 'VIIRS_NOAA21_NRT' | 'MODIS_NRT';
  day_range?: number;
  region_label?: string;
  allow_eonet_fallback?: boolean;
}

export interface FirmsHotspot {
  latitude: number;
  longitude: number;
  acq_date: string;
  acq_time: string;
  frp_mw: number | null;
  brightness_k: number | null;
  confidence: string;
  daynight: string;
  satellite: string;
  title?: string;
}

/** Neither source had data; this is not the same as zero fires. */
export interface FirmsUnavailable {
  status: 'unavailable';
  message: string;
}

export interface FirmsQueryResponse {
  status: 'available';
  provenance: BackendProvenance;
  region_label: string;
  bbox: [number, number, number, number];
  source: string;
  day_range: number;
  summary: {
    total_detections: number;
    regional_matches?: number;
    total_frp_mw: number | null;
    mean_frp_mw: number | null;
    p95_frp_mw: number | null;
    max_frp_mw: number | null;
    day_detections: number | null;
    night_detections: number | null;
    high_confidence_count: number;
  };
  daily_series: Array<{
    date: string;
    count: number;
    total_frp_mw: number | null;
    mean_frp_mw: number | null;
  }>;
  hotspots: FirmsHotspot[];
}

export interface VerticalProfileRequest {
  lat: number;
  lon: number;
  start_year?: number;
  end_year?: number;
  product?: 'AIRS3STM' | 'MERRA2_M2IMNPASM';
}

export interface CmrGranuleItem {
  id: string | null;
  title: string | null;
  time_start: string | null;
  time_end: string | null;
  granule_size_mb?: string | null;
  links?: string[];
}

export interface VerticalProfileResponse {
  provenance: BackendProvenance;
  coordinate: { lat: number; lon: number };
  product: string;
  years: number[];
  cmr_granules: CmrGranuleItem[];
  profile_by_pressure: Array<{
    pressure_hpa: number;
    altitude_km: number;
    mean_temp_c: number;
    trend_c_per_decade: number;
    ci95_half_width: number;
    p_value: number;
    regime: string;
  }>;
  anomaly_heatmap: number[][];
}

export interface TraceGasRequest {
  gas: 'NO2' | 'CH4' | 'CO' | 'SO2';
  lat: number;
  lon: number;
  region_label?: string;
  start_year?: number;
  end_year?: number;
}

export interface TraceGasResponse {
  provenance: BackendProvenance;
  gas: string;
  unit: string;
  sensor: string;
  description: string;
  region_label: string;
  coordinate: { lat: number; lon: number };
  cmr_granules: CmrGranuleItem[];
  trend_per_year: number;
  trend_per_decade: number;
  r_squared: number;
  p_value: number;
  dates: string[];
  values: number[];
}

export interface NetcdfInspectResponse {
  filename: string;
  dims: Record<string, number>;
  coords: Record<string, { length: number; sample: string[] }>;
  variables: Array<{
    name: string;
    dims: string[];
    shape: number[];
    units: string;
    long_name: string;
    min: number | null;
    max: number | null;
    mean: number | null;
    missing_count: number;
  }>;
  global_attrs: Record<string, string>;
}

export interface NetcdfExtractResponse {
  provenance: BackendProvenance;
  variable: string;
  units: string;
  selected_point: { lat: number; lon: number; spatial_mean?: boolean } | null;
  series: Array<{ date: string; value: number | null }>;
  has_spatial_cube: boolean;
  spatial_cube: (number | null)[][][] | null;
}

export interface AppeearsPointRequest {
  product: string;
  layer: string;
  lat: number;
  lon: number;
  start_date: string;
  end_date: string;
  task_name: string;
}

export interface AppeearsPointResponse {
  authenticated: boolean;
  status: string;
  message: string;
  planned_endpoint?: string;
  appeears_response?: Record<string, unknown>;
  task_payload: Record<string, unknown>;
}

export interface DemDiffResponse {
  provenance: BackendProvenance;
  label: string;
  dimensions: { rows: number; cols: number; pixel_size_m: number };
  lod_threshold_m: number;
  summary: {
    mean_elevation_change_m: number;
    median_change_m: number;
    max_deposition_m: number;
    max_erosion_m: number;
    pct_area_changed: number;
    deposition_volume_m3: number;
    erosion_volume_m3: number;
    net_volume_change_m3: number;
  };
  histogram: { centers_m: number[]; counts: number[] };
  images: {
    before_png: string;
    after_png: string;
    dod_png: string;
    lod_mask_png: string;
  };
}

export interface FloodResponse {
  polarization: 'vh' | 'vv';
  boundary_db: number;
  min_drop_db: number;
  flood_km2: number;
  /** With the water boundary 1 dB lower and higher. */
  flood_range_km2: [number, number];
  permanent_km2: number;
  mapped_km2: number;
  flood_pct: number;
  no_data_pct: number;
  cautions: string[];
  picture: string;
  bounds: [[number, number], [number, number]] | null;
  geotiff: string | null;
}

export interface SarChangeResponse {
  provenance: BackendProvenance;
  label: string;
  speckle_filter: string;
  window_size: number;
  input_units?: 'linear' | 'db';
  input_units_source?: 'detected' | 'user';
  threshold_mode: 'fixed' | 'otsu';
  user_threshold_db: number;
  otsu_suggested_threshold_db: number;
  applied_threshold_db: number;
  summary: {
    total_area_km2: number;
    backscatter_drop_area_km2: number;
    backscatter_gain_area_km2: number;
    pct_changed: number;
    mean_log_ratio_db: number;
    std_log_ratio_db: number;
  };
  histogram: { centers_db: number[]; counts: number[] };
  images: {
    before_png: string;
    after_png: string;
    log_ratio_png: string;
    change_mask_png: string;
  };
}

export interface AsfSearchResponse {
  provenance: BackendProvenance;
  granule_count: number;
  granules: Array<{
    scene_name: string | null;
    platform: string | null;
    beam_mode: string | null;
    polarization: string | null;
    flight_direction: string | null;
    path_number: number | null;
    frame_number: number | null;
    start_time: string | null;
    bytes_mb: number | null;
    browse_url: string | null;
    download_url: string | null;
  }>;
}

export interface LulcTransitionResponse {
  provenance: BackendProvenance;
  label: string;
  overall_persistence_pct: number;
  pct_changed: number;
  excluded_pixels: number;
  excluded_pct: number;
  cohen_kappa: number;
  classes: Array<{
    class_id: number;
    label: string;
    before_pct: number;
    after_pct: number;
    net_change_pct_pts: number;
    net_area_km2: number;
    persistence_pct: number;
  }>;
  transition_matrix: {
    labels: string[];
    counts: number[][];
    area_km2: number[][];
  };
  images: {
    before_png: string;
    after_png: string;
    change_mask_png: string;
  };
}

export class Phase2OfflineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Phase2OfflineError';
  }
}

export function getBackendBaseUrl(): string {
  // In production, always use same-origin relative URLs so requests route
  // through the Vercel proxy function (/api/index), which injects the
  // server-side X-API-Key. Never expose the backend URL or API key to the
  // browser, and never honor a runtime URL override that could bypass the proxy.
  if (!import.meta.env.DEV) {
    return '';
  }
  try {
    const stored = window.localStorage.getItem(BACKEND_URL_STORAGE_KEY)?.trim();
    if (stored) {
      return stored.replace(/\/+$/, '');
    }
  } catch {
    // Ignore storage access failures (e.g. private browsing)
  }
  const envUrl = (import.meta.env.VITE_BACKEND_URL as string | undefined)?.trim();
  return envUrl ? envUrl.replace(/\/+$/, '') : '';
}

export function setBackendBaseUrl(url: string): void {
  try {
    const cleaned = url.trim().replace(/\/+$/, '');
    if (cleaned) {
      window.localStorage.setItem(BACKEND_URL_STORAGE_KEY, cleaned);
    } else {
      window.localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Upload size limits.  In production every request goes through the Vercel
 * proxy, whose platform cap on function request bodies is ~4.5 MB.  In dev the
 * browser talks to FastAPI directly, which accepts up to 35 MB per file.
 */
export const HOSTED_UPLOAD_LIMIT_BYTES = Math.floor(4.5 * 1024 * 1024);
export const BACKEND_UPLOAD_LIMIT_BYTES = 35 * 1024 * 1024;

export function getUploadLimitBytes(): number {
  return import.meta.env.DEV ? BACKEND_UPLOAD_LIMIT_BYTES : HOSTED_UPLOAD_LIMIT_BYTES;
}

/** Throw a clear error before sending a body that would be rejected for size. */
export function assertUploadWithinLimit(body: FormData | string): void {
  let total = 0;
  if (typeof body === 'string') {
    total = new Blob([body]).size;
  } else {
    body.forEach((value) => {
      total += typeof value === 'string' ? value.length : value.size;
    });
  }
  const limit = getUploadLimitBytes();
  if (total > limit) {
    const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Upload is ${mb(total)} MB, which exceeds the ${mb(limit)} MB limit` +
        (import.meta.env.DEV
          ? '.'
          : ' for the hosted app. Crop or compress the raster, or run the backend locally for larger files.')
    );
  }
}

async function requestApi<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 30000
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (isFormData) {
    assertUploadWithinLimit(options.body as FormData);
  }

  const baseUrl = getBackendBaseUrl();
  const url = `${baseUrl}${path}`;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = isFormData
    ? {}
    : { 'Content-Type': 'application/json' };

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        ...headers,
        ...(options.headers as Record<string, string> | undefined),
      },
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      let detail = `Backend returned HTTP ${response.status}`;
      if (contentType.includes('application/json')) {
        try {
          const errJson = await response.json();
          if (typeof errJson?.detail === 'string') {
            detail = errJson.detail;
          }
        } catch {
          // keep generic HTTP status message
        }
      } else if (response.status >= 502 && response.status <= 504) {
        throw new Phase2OfflineError(
          `Python compute backend is unreachable (HTTP ${response.status}). Start FastAPI with: uvicorn app.main:app --port 8000`
        );
      }
      throw new Error(detail);
    }

    if (!contentType.includes('application/json')) {
      throw new Phase2OfflineError(
        'Received non-JSON response from /api/v1. Ensure the FastAPI compute server is running or set VITE_BACKEND_URL.'
      );
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof Phase2OfflineError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Phase2OfflineError(`Compute backend request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    if (err instanceof TypeError) {
      throw new Phase2OfflineError(
        'Cannot connect to the FastAPI compute backend (port 8000). Start `uvicorn app.main:app --port 8000` inside `backend/`.'
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function postJson<TResponse, TBody>(
  path: string,
  body: TBody,
  timeoutMs = 30000
): Promise<TResponse> {
  return requestApi<TResponse>(
    path,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    timeoutMs
  );
}

export const phase2Api = {
  getHealth: () => requestApi<HealthResponse>('/api/v1/health', { method: 'GET' }, 6000),
  getAuthStatus: () => requestApi<AuthStatusResponse>('/api/v1/auth/status', { method: 'GET' }, 6000),

  // Advanced Statistical Modeling
  runSarima: (payload: SarimaRequest) =>
    postJson<SarimaResponse, SarimaRequest>('/api/v1/stats/sarima', payload, 35000),
  runBayesianMcmc: (payload: BayesianMcmcRequest) =>
    postJson<BayesianMcmcResponse, BayesianMcmcRequest>('/api/v1/stats/bayesian-mcmc', payload, 45000),
  runExtremeValue: (payload: ExtremeValueRequest) =>
    postJson<ExtremeValueResponse, ExtremeValueRequest>('/api/v1/stats/extreme-value', payload, 35000),
  runAutoMl: (payload: AutoMlRequest) => postJson<AutoMlResponse, AutoMlRequest>('/api/v1/ml/auto', payload, 130000),
  /** Large tables: sent compressed, and answered later through mlJob. */
  startMlJob: async (payload: AutoMlRequest): Promise<string> => {
    const body = JSON.stringify(payload);
    const canCompress = typeof CompressionStream !== 'undefined';
    const packed = canCompress ? await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob() : new Blob([body]);
    if (packed.size > 4.4 * 1024 * 1024) throw new Error('This table is too large to send, even compressed. Use fewer rows or columns.');
    const answer = await requestApi<{ job: string }>(
      '/api/v1/ml/jobs',
      { method: 'POST', body: packed, headers: { 'Content-Type': canCompress ? 'application/gzip' : 'application/json' } },
      50000
    );
    return answer.job;
  },
  mlJob: (job: string) => requestApi<MlJobState>(`/api/v1/ml/jobs/${encodeURIComponent(job)}`, { method: 'GET' }, 25000),
  cancelMlJob: (job: string) => requestApi<{ cancelled: boolean }>(`/api/v1/ml/jobs/${encodeURIComponent(job)}/cancel`, { method: 'POST' }, 10000),
  runSpatialFdr: (payload: SpatialFdrRequest) =>
    postJson<SpatialFdrResponse, SpatialFdrRequest>('/api/v1/stats/spatial-fdr', payload, 30000),

  // NASA FIRMS & EONET
  queryFirmsFires: (payload: FirmsQueryRequest) =>
    postJson<FirmsQueryResponse | FirmsUnavailable, FirmsQueryRequest>('/api/v1/firms/fires', payload, 25000),

  // Earthdata, Profiles, Trace Gases & NetCDF
  getVerticalProfile: (payload: VerticalProfileRequest) =>
    postJson<VerticalProfileResponse, VerticalProfileRequest>('/api/v1/earthdata/vertical-profile', payload, 25000),
  getTraceGases: (payload: TraceGasRequest) =>
    postJson<TraceGasResponse, TraceGasRequest>('/api/v1/earthdata/trace-gases', payload, 25000),
  submitAppeearsPoint: (payload: AppeearsPointRequest) =>
    postJson<AppeearsPointResponse, AppeearsPointRequest>('/api/v1/earthdata/appeears-point', payload, 25000),
  inspectNetcdf: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return requestApi<NetcdfInspectResponse>('/api/v1/earthdata/netcdf/inspect', { method: 'POST', body: fd }, 30000);
  },
  extractNetcdf: (
    file: File,
    opts: { variable?: string; target_lat?: number | null; target_lon?: number | null; spatial_mean?: boolean }
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    if (opts.variable) fd.append('variable', opts.variable);
    if (opts.target_lat !== null && opts.target_lat !== undefined && Number.isFinite(opts.target_lat)) {
      fd.append('target_lat', String(opts.target_lat));
    }
    if (opts.target_lon !== null && opts.target_lon !== undefined && Number.isFinite(opts.target_lon)) {
      fd.append('target_lon', String(opts.target_lon));
    }
    fd.append('spatial_mean', opts.spatial_mean ? 'true' : 'false');
    return requestApi<NetcdfExtractResponse>('/api/v1/earthdata/netcdf/extract', { method: 'POST', body: fd }, 40000);
  },

  // Rasters: DEM DoD, SAR Change Detection + ASF Search, LULC Transitions
  runDemPreset: (payload: {
    scenario: 'mount_st_helens_lahar' | 'colorado_river_incision' | 'thwaites_glacier_thinning';
    lod_threshold_m?: number;
    pixel_size_m?: number;
  }) => postJson<DemDiffResponse, typeof payload>('/api/v1/rasters/dem-diff', payload, 25000),
  runDemUpload: (beforeFile: File, afterFile: File, lodThresholdM: number) => {
    const fd = new FormData();
    fd.append('before_file', beforeFile);
    fd.append('after_file', afterFile);
    fd.append('lod_threshold_m', String(lodThresholdM));
    return requestApi<DemDiffResponse>('/api/v1/rasters/dem-diff/upload', { method: 'POST', body: fd }, 40000);
  },
  runSarPreset: (payload: {
    scenario: 'amazon_seasonal_flooding' | 'rondonia_deforestation_clearcut' | 'kilauea_lava_emplacement';
    speckle_filter?: 'none' | 'lee' | 'mean';
    window_size?: number;
    threshold_db?: number;
    threshold_mode?: 'fixed' | 'otsu';
    pixel_size_m?: number;
  }) => postJson<SarChangeResponse, typeof payload>('/api/v1/rasters/sar-change', payload, 25000),
  runSarUpload: (
    beforeFile: File,
    afterFile: File,
    opts: {
      speckle_filter: 'none' | 'lee' | 'mean';
      window_size: number;
      threshold_db: number;
      threshold_mode: 'fixed' | 'otsu';
      input_units: 'auto' | 'linear' | 'db';
    }
  ) => {
    const fd = new FormData();
    fd.append('before_file', beforeFile);
    fd.append('after_file', afterFile);
    fd.append('speckle_filter', opts.speckle_filter);
    fd.append('window_size', String(opts.window_size));
    fd.append('threshold_db', String(opts.threshold_db));
    fd.append('threshold_mode', opts.threshold_mode);
    fd.append('input_units', opts.input_units);
    return requestApi<SarChangeResponse>('/api/v1/rasters/sar-change/upload', { method: 'POST', body: fd }, 40000);
  },
  runFlood: (before: File, during: File, opts: { polarization: 'vh' | 'vv'; input_units: 'auto' | 'linear' | 'db'; boundary_db?: number }) => {
    const fd = new FormData();
    fd.append('before_file', before);
    fd.append('during_file', during);
    for (const [key, value] of Object.entries(opts)) if (value !== undefined) fd.append(key, String(value));
    return requestApi<FloodResponse>('/api/v1/rasters/flood', { method: 'POST', body: fd }, 50000);
  },
  searchAsfSar: (payload: {
    lat: number;
    lon: number;
    radius_deg?: number;
    platform?: 'SENTINEL-1' | 'ALOS' | 'UAVSAR' | 'SEASAT';
    start_date?: string;
    end_date?: string;
    max_results?: number;
  }) => postJson<AsfSearchResponse, typeof payload>('/api/v1/rasters/asf-search', payload, 25000),
  runLulcPreset: (payload: {
    scenario: 'amazon_arc_deforestation' | 'pearl_river_urbanization' | 'aral_sea_desiccation';
  }) => postJson<LulcTransitionResponse, typeof payload>('/api/v1/rasters/lulc-transitions', payload, 25000),
  runLulcUpload: (beforeFile: File, afterFile: File) => {
    const fd = new FormData();
    fd.append('before_file', beforeFile);
    fd.append('after_file', afterFile);
    return requestApi<LulcTransitionResponse>('/api/v1/rasters/lulc-transitions/upload', { method: 'POST', body: fd }, 40000);
  },
};
