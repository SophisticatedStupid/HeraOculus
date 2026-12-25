import React, { useState } from 'react';
import { Bar, Line } from 'react-chartjs-2';
import {
  CloudRain,
  Wind,
  FileCode2,
  Send,
  Play,
  Loader2,
  ExternalLink,
  ArrowRight,
  Grid,
} from 'lucide-react';
import {
  AppeearsPointResponse,
  NetcdfExtractResponse,
  NetcdfInspectResponse,
  phase2Api,
  Phase2SeriesHandoff,
} from '../../services/phase2Api';
import { HeightsPanel, TraceGasPanel } from './AirPanels';
import { InfoBanner, MetricTile, Phase2ErrorAlert, ProvenanceBanner, CHART_AXIS_TICK, CHART_AXIS_LABEL, CHART_GRID, CHART_GRID_SOFT, CHART_SERIES, CHART_LEGEND } from './shared';

interface AtmosphereNetcdfPanelProps {
  onSendSeries: (series: Phase2SeriesHandoff) => void;
  onSendCube: (cube: { label: string; cube: (number | null)[][][] }) => void;
}

type SubTab = 'vertical' | 'trace' | 'netcdf' | 'appeears';

export const AtmosphereNetcdfPanel: React.FC<AtmosphereNetcdfPanelProps> = ({
  onSendSeries,
  onSendCube,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('vertical');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // NetCDF4 / HDF5 xarray
  const [ncFile, setNcFile] = useState<File | null>(null);
  const [ncInspect, setNcInspect] = useState<NetcdfInspectResponse | null>(null);
  const [selectedVar, setSelectedVar] = useState<string>('');
  const [spatialMean, setSpatialMean] = useState(true);
  const [extractLat, setExtractLat] = useState<string>('');
  const [extractLon, setExtractLon] = useState<string>('');
  const [ncExtract, setNcExtract] = useState<NetcdfExtractResponse | null>(null);

  // AppEEARS
  const [appProduct, setAppProduct] = useState('MOD13Q1.061');
  const [appLayer, setAppLayer] = useState('_250m_16_days_NDVI');
  const [appLat, setAppLat] = useState(-3.1);
  const [appLon, setAppLon] = useState(-60.0);
  const [appRes, setAppRes] = useState<AppeearsPointResponse | null>(null);

  const handleInspectNetcdf = async (file: File) => {
    setNcFile(file);
    setNcExtract(null);
    setLoading(true);
    setError(null);
    try {
      const info = await phase2Api.inspectNetcdf(file);
      setNcInspect(info);
      setSelectedVar(info.variables[0]?.name || '');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleExtractNetcdf = async () => {
    if (!ncFile) return;
    setLoading(true);
    setError(null);
    try {
      const res = await phase2Api.extractNetcdf(ncFile, {
        variable: selectedVar || undefined,
        target_lat: extractLat.trim() ? Number(extractLat) : null,
        target_lon: extractLon.trim() ? Number(extractLon) : null,
        spatial_mean: spatialMean,
      });
      setNcExtract(res);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const runAppeears = async () => {
    setLoading(true);
    setError(null);
    try {
      setAppRes(
        await phase2Api.submitAppeearsPoint({
          product: appProduct,
          layer: appLayer,
          lat: appLat,
          lon: appLon,
          start_date: '01-01-2020',
          end_date: '12-31-2024',
          task_name: 'heraoculus_point_extract',
        })
      );
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'vertical' as const, label: 'Temperature by Height', icon: CloudRain },
          { id: 'trace' as const, label: 'Trace Gases (NO₂, CH₄, CO, SO₂)', icon: Wind },
          { id: 'netcdf' as const, label: 'NetCDF4 / HDF5 Xarray Extractor', icon: FileCode2 },
          { id: 'appeears' as const, label: 'NASA AppEEARS Point Proxy', icon: Send },
        ].map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setSubTab(item.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition ${
                active
                  ? 'border-gold-400/40 bg-ink-950/40 text-gold-400'
                  : 'border-ink-700 bg-ink-900/70 text-silver-500 hover:text-silver-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      <Phase2ErrorAlert error={error} />

      {subTab === 'vertical' && <HeightsPanel />}
      {subTab === 'trace' && <TraceGasPanel onSendSeries={onSendSeries} />}

      {/* ================================================================= */}
      {/* 3. NETCDF4 / HDF5 XARRAY FILE INSPECTOR & EXTRACTOR               */}
      {/* ================================================================= */}
      {subTab === 'netcdf' && (
        <div className="space-y-4">
          <div className="bg-ink-900/90 border border-ink-700 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-silver-100">
                  Server-Side NASA NetCDF4 / HDF5 Xarray Inspector (.nc, .nc4, .h5)
                </div>
                <p className="text-xs text-silver-500">
                  Upload any gridded climate or satellite product; inspect variables &amp; extract 1D time-series or 3D cubes directly into SARIMA, MCMC &amp; Spatial FDR.
                </p>
              </div>
              <input
                type="file"
                accept=".nc,.nc4,.h5,.hdf5"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleInspectNetcdf(f);
                }}
                className="text-xs text-silver-300 file:mr-3 file:px-3 file:py-1.5 file:rounded-xl file:border-0 file:bg-gold-400 file:text-silver-100 file:font-semibold cursor-pointer"
              />
            </div>

            {ncInspect && (
              <div className="pt-3 border-t border-ink-700 space-y-3">
                <div className="flex flex-wrap gap-2 text-xs text-silver-300">
                  <span className="px-2 py-0.5 rounded bg-ink-950 border border-ink-700">
                    File: {ncInspect.filename}
                  </span>
                  {Object.entries(ncInspect.dims).map(([d, sz]) => (
                    <span key={d} className="px-2 py-0.5 rounded bg-ink-950 border border-ink-700 text-gold-400">
                      {d}: {sz}
                    </span>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  <label className="text-xs text-silver-300 space-y-1 lg:col-span-2">
                    <span className="block text-silver-500 font-semibold">Variable to Extract</span>
                    <select
                      value={selectedVar}
                      onChange={(e) => setSelectedVar(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
                    >
                      {ncInspect.variables.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name} ({v.units}) [{v.dims.join('×')}]
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="text-xs text-silver-300 space-y-1">
                    <span className="block text-silver-500 font-semibold">Target Lat (opt)</span>
                    <input
                      type="text"
                      value={extractLat}
                      placeholder="Auto / Center"
                      disabled={spatialMean}
                      onChange={(e) => setExtractLat(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100 disabled:opacity-40"
                    />
                  </label>

                  <label className="text-xs text-silver-300 space-y-1">
                    <span className="block text-silver-500 font-semibold">Spatial Reduction</span>
                    <select
                      value={spatialMean ? 'mean' : 'point'}
                      onChange={(e) => setSpatialMean(e.target.value === 'mean')}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
                    >
                      <option value="mean">Area-Weighted Spatial Mean</option>
                      <option value="point">Nearest Grid Pixel</option>
                    </select>
                  </label>

                  {!spatialMean && (
                    <label className="text-xs text-silver-300 space-y-1">
                      <span className="block text-silver-500 font-semibold">Target Lon (opt)</span>
                      <input
                        type="text"
                        value={extractLon}
                        placeholder="Auto / Center"
                        onChange={(e) => setExtractLon(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
                      />
                    </label>
                  )}

                  <button
                    onClick={() => void handleExtractNetcdf()}
                    disabled={loading}
                    className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gold-400 hover:bg-gold-400 disabled:opacity-50 text-xs font-bold text-silver-100 cursor-pointer"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                    Extract via xarray
                  </button>
                </div>
              </div>
            )}
          </div>

          {ncExtract && (
            <div className="space-y-4">
              <ProvenanceBanner provenance={ncExtract.provenance} />
              <div className="bg-ink-900/90 border border-ink-700 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-silver-100">
                    Extracted Variable: <span className="text-gold-400">{ncExtract.variable}</span> ({ncExtract.units})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() =>
                        onSendSeries({
                          title: `NetCDF: ${ncExtract.variable}`,
                          unit: ncExtract.units,
                          regionName: ncInspect?.filename || 'NetCDF Subset',
                          dates: ncExtract.series.map((s) => s.date),
                          values: ncExtract.series.map((s) => s.value),
                          provenanceTier: 'user_upload',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gold-400 hover:bg-gold-400 text-xs font-bold text-silver-100 cursor-pointer"
                    >
                      Run SARIMA / MCMC <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    {ncExtract.has_spatial_cube && ncExtract.spatial_cube && (
                      <button
                        onClick={() =>
                          onSendCube({
                            label: `${ncExtract.variable} (${ncInspect?.filename || 'NetCDF'})`,
                            cube: ncExtract.spatial_cube!,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gold-400 hover:bg-gold-400 text-xs font-bold text-silver-100 cursor-pointer"
                      >
                        <Grid className="w-3.5 h-3.5" />
                        Run Spatial FDR on 3D Cube
                      </button>
                    )}
                  </div>
                </div>
                <div className="h-64">
                  <Line
                    data={{
                      labels: ncExtract.series.map((s) => s.date),
                      datasets: [
                        {
                          label: `${ncExtract.variable} (${ncExtract.units})`,
                          data: ncExtract.series.map((s) => s.value),
                          borderColor: CHART_SERIES.silver500,
                          pointRadius: 1.5,
                          spanGaps: false,
                        },
                      ],
                    }}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      plugins: { legend: { labels: { color: CHART_AXIS_LABEL, font: { size: 12 } } } },
                      scales: {
                        x: { ticks: { color: CHART_AXIS_TICK, maxTicksLimit: 10 }, grid: { display: false } },
                        y: { ticks: { color: CHART_AXIS_TICK }, grid: { color: CHART_GRID } },
                      },
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* 4. APPEEARS ASYNC POINT TASK PROXY                                */}
      {/* ================================================================= */}
      {subTab === 'appeears' && (
        <div className="space-y-4">
          <InfoBanner>
            NASA AppEEARS (Application for Extracting and Exploring Analysis Ready Samples) provides point and polygon
            time series for MODIS, VIIRS, Daymet, SMAP, and ECOSTRESS. Configure Earthdata Login credentials via the
            Backend Auth drawer above to submit live tasks.
          </InfoBanner>

          <div className="bg-ink-900/90 border border-ink-700 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block text-silver-500 font-semibold">Product ID</span>
              <input
                type="text"
                value={appProduct}
                onChange={(e) => setAppProduct(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
              />
            </label>
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block text-silver-500 font-semibold">Science Layer</span>
              <input
                type="text"
                value={appLayer}
                onChange={(e) => setAppLayer(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
              />
            </label>
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block text-silver-500 font-semibold">Lat</span>
              <input
                type="number"
                step={0.1}
                value={appLat}
                onChange={(e) => setAppLat(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
              />
            </label>
            <label className="text-xs text-silver-300 space-y-1">
              <span className="block text-silver-500 font-semibold">Lon</span>
              <input
                type="number"
                step={0.1}
                value={appLon}
                onChange={(e) => setAppLon(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-ink-950 border border-ink-700 text-xs text-silver-100"
              />
            </label>
            <button
              onClick={() => void runAppeears()}
              disabled={loading}
              className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-gold-400 hover:bg-gold-400 disabled:opacity-50 text-xs font-bold text-silver-100 cursor-pointer"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Submit AppEEARS Task
            </button>
          </div>

          {appRes && (
            <div className="bg-ink-900/90 border border-ink-700 rounded-2xl p-4 space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded font-bold text-xs ${
                    appRes.status === 'submitted'
                      ? 'bg-gold-400/20 text-silver-300 border border-gold-400/40'
                      : 'bg-gold-400/20 text-gold-300 border border-gold-400/40'
                  }`}
                >
                  {appRes.status}
                </span>
                <span className="text-silver-100">{appRes.message}</span>
              </div>
              <pre className="p-3 rounded-xl bg-ink-950 border border-ink-700 text-xs text-gold-400 overflow-x-auto">
                {JSON.stringify(appRes.appeears_response ?? appRes.task_payload, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
