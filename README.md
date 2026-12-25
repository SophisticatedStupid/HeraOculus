# HeraOculus

[![CI](https://github.com/SophisticatedStupid/HeraOculus/actions/workflows/ci.yml/badge.svg)](https://github.com/SophisticatedStupid/HeraOculus/actions/workflows/ci.yml)

Earth observation analytics platform: trend detection, changepoint analysis, extreme-value statistics, raster change detection, and Earthdata/NASA data access.

## Contents

- [Features](#features)
- [Data provenance](#data-provenance)
- [Backend API](#backend-api)
- [Frontend](#frontend)
- [Installation](#installation)
- [Testing & validation](#testing--validation)
- [Configuration](#configuration)
- [Assumptions & limitations](#assumptions--limitations)
- [Directory structure](#directory-structure)
- [Licence and citation](#licence-and-citation)

## Features

### Statistical analysis
- Mann-Kendall trend test, Theil-Sen slope, OLS regression
- Seasonal Mann-Kendall with Hamed-Rao and TFPW temporal autocorrelation correction
- One-way and Two-way ANOVA
- Nonlinear regression (linear, exponential, logistic, quadratic)
- GEV block maxima and GPD peak-over-threshold extreme value analysis, with automatic grouping of clustered extremes
- Results state their uncertainty, limits, data version and references; tables of tests are corrected for multiple testing
- Shapiro-Wilk normality test, bootstrap confidence intervals
- Durbin-Watson lag-1 autocorrelation diagnostics
- Bayesian changepoint MCMC and Bayesian robust AR(1) with convergence diagnostics (R-hat, ESS)

### Places
- One point, or the mean over a country (242), state or province (4,573), district (38,880 in 161 countries), river basin (4,861), or your own shapefile, GeoJSON or KML

### Climate lab
- Drought indices SPI and SPEI; heatwaves and cold spells; ETCCDI indices of extremes; hot and dry events together
- Links with El Niño and other climate cycles
- CMIP6 projections from 16 models, by scenario
- Event attribution: how warming changed the odds of an extreme, from the observed record alone
- Crop yields and weather, with a prediction only as strong as its test on unseen years
- Daily data from NASA MERRA-2 or ECMWF ERA5

### Maps
- Trend of every grid cell in an area, with false discovery rate control
- Comparison and ranking of areas, with the uncertainty of each rank
- Batch study: up to 100 places and 6 variables in one run, tested together, with a map, a ranked chart and tables
- Animated yearly maps, which can be saved as a video
- Flood mapping from radar, and a matching Earth Engine script
- Fine particles (PM2.5) since 1998, people exposed and health risk

### Cause and effect (Climate lab)
- PCMCI (Runge et al. 2019): which variables lead others, by how many months, once memory and shared drivers are taken out; next to a Granger test of each pair
- For a place with El Niño and other climate cycles, or for a table of your own; checked against the reference software Tigramite

### Data check
- NASA data against the nearest NOAA weather stations, and agreement between datasets
- Warnings when the input data appear to jump
- Multiverse analysis: the trend with every reasonable dataset, period and method, tested together, with a specification curve for papers

### Machine learning
- Choose a target in your own table: ready-made models are compared, tested on unseen data and scored against a simple guess
- Past values as inputs, prediction ranges, and a warning for rows unlike the training data
- Runs in the background with a progress bar and a cancel button

### Sharing
- One-click report; Python notebook or R script that recomputes the trends; saved projects with links
- Email alerts ([setup](docs/alerts.md))
- Questions in plain English or Bangla, answered only from results the app has computed

### Raster analysis (user uploads)
- DEM differencing with joint validity masking, LoD thresholding, volume in m³
- SAR backscatter change detection (fixed and Otsu threshold modes), area in km²
- LULC land-cover transition matrices and change maps
- Raster geospatial alignment: CRS validation, reprojection, resampling, nodata preservation

### Earthdata / NASA connectivity
- NASA FIRMS fire detections, EONET events
- NASA CMR granule search, AppEEARS point extraction
- Trace gases of one place, monthly: NO₂ from OMI (2004 to now, bundled 0.5° grid), methane at 400 hPa and carbon monoxide at 500 hPa from AIRS (2002 to now). For SO₂ the page says why there is no usable record
- Temperature at the ground and about 10 km up (MERRA-2, 1981 to now)
- NetCDF4/HDF5 inspect and extract
- NASA POWER monthly time series (reanalysis: temperature, precipitation, radiation, humidity, wind, etc.)
- NASA GIBS VIIRS time series on NOAA-20 (NDVI and EVI at 1 km, night surface temperature at 0.05°, monthly, global land, 2018–present); ORNL DAAC MODIS as fallback for NDVI and EVI
- **CHIRPS v3** monthly rainfall (Climate Hazards Center, keyless, 0.05°, 60°S–60°N, 1981–present)
- **GPM IMERG Final V07B** monthly rainfall (NASA GES DISC, Earthdata login, 0.1°, global, 1998–present)
- **SMAP L4** monthly root-zone/surface soil moisture (NSIDC / Earthdata Cloud, Earthdata login, 9 km EASE-Grid 2.0, global land 85°S–85°N, 2015–present)
- **ERA5-Land** monthly total precipitation (Copernicus CDS / ARCO Zarr mirror, CDS key, 0.1°, global land, 1950–present)
- **MODIS LST Night (MOD11A1 V061)** monthly nighttime land surface temperature (LAADS, Earthdata login, 1 km, global, 2000 to 1 December 2026), backend only; the app uses VIIRS
- USGS NWIS streamflow gauges (United States only)
- NOAA CO-OPS tide gauge sea level (United States coastal waters only)
- NASA GIBS WMTS map tiles (true-color, NDVI, snow, LST, SST, global)
- **STAC** scene catalog search (Earth Search / Planetary Computer, Sentinel-2, Landsat, Cloud-Optimized GeoTIFF asset URLs)

### Frontend workflows
- Interactive Explorer with region selection and variable choice
- Detective learning mode (guided case studies)
- Regional contrast mode (paired region comparison)
- Variable encyclopedia with provenance and mission info
- Custom CSV and GeoTIFF/NetCDF upload
- Data export (CSV/GeoJSON)
- **Figures for papers** — eleven chart types from the series on screen (trend, yearly means, anomaly bars, seasonal cycle, trend of each month, box plots by month and decade, histogram, heat map, climate stripes, autocorrelation), combined into lettered panels at journal widths (89, 120, 183 mm), as PDF or SVG with embedded fonts, PNG at 300 or 600 dpi, and CSV of the numbers, with a ready caption that names data, version and method. Colours are safe for colour blindness, or greyscale. Charts in the other labs have a "Save as figure" button.
- **Generate GEE script** — ready-to-run Google Earth Engine Code Editor (JavaScript) and earthengine-api (Python) scripts from the current Explorer selection (region/point, date range, variable), with JS/Python tabs, copy-to-clipboard, and .js/.py download. Pure client-side code generation; no GEE credentials, backend, or network calls.

## Data provenance

Every data source carries a `provenanceType` that distinguishes live measurements from catalog metadata, reanalysis, practice data, and user uploads:

| Provenance type | Sources | Live data? | Notes |
|---|---|---|---|
| `reanalysis_model` | NASA POWER (MERRA-2 / GLDAS / CERES), ERA5-Land | Yes (reanalysis) | Global gridded reanalysis, not station measurements. ERA5-Land requires a CDS API key; CDS access is queue-throttled; prefer the ARCO Zarr mirror. |
| `satellite_observation` | VIIRS and MODIS (NDVI/EVI), GIBS (map tiles), CMR (catalog), STAC (scene catalog + COG asset URLs), CHIRPS v3 (rainfall), GPM IMERG Final (rainfall), SMAP L4 (soil moisture), MODIS LST Night (temperature) | Yes (catalog/tiles; STAC assets are live COG URLs) | GIBS SST layer is `GHRSST_L4_MUR` map tiles; CMR and STAC are metadata/catalog — STAC exposes Cloud-Optimized GeoTIFF asset URLs for direct access. CHIRPS blends satellite estimates with in-situ gauge stations (not pure satellite); IMERG is satellite–gauge merged. SMAP root-zone soil moisture is a GEOS land-model estimate assimilating SMAP brightness temperatures (~7-day L4 latency), not a direct observation. MODIS LST Night is clear-sky only (~5-day latency). |
| `in_situ_gauge` | USGS NWIS streamflow, NOAA CO-OPS tide gauges | Yes (gauge/station) | United States only |
| `user_upload` | DEM, SAR, LULC GeoTIFF/NetCDF uploads | N/A (user-provided) | 35 MB per file against the backend directly; ~4.5 MB total request through the hosted Vercel proxy |
| `synthetic_demo` | Data detective and Opposite trends lab only | No | Practice pages that say so. Every other page shows "no data" with the reason and a "Try again" button, never invented values |

**Important:** NASA Sea Surface Temperature (SST) is **not** available as a NASA POWER time series. The POWER connector correctly rejects SST (`POWER_PARAM_MAP` excludes it). SST is available only as NASA GIBS map tiles (`GHRSST_L4_MUR_Sea_Surface_Temperature`). Regional providers (USGS streamflow, NOAA sea level) are limited to the United States and are never selected outside their service area.

## Backend API

Base path: `/api/v1`

| Endpoint | Method | Description |
|---|---|---|
| `/health` | GET | Service health check |
| `/auth/status` | GET | Authentication status |
| `/stats/sarima` | POST | ARIMA/SARIMA time-series forecasting |
| `/stats/bayesian-mcmc` | POST | Bayesian changepoint / robust AR(1) MCMC |
| `/stats/extreme-value` | POST | GEV block maxima / GPD POT extreme value |
| `/stats/spatial-fdr` | POST | Spatial Mann-Kendall with FDR correction |
| `/firms/fires` | POST | NASA FIRMS fire detections, or NASA EONET events without a key; `unavailable` status when neither has data |
| `/earthdata/granules` | POST | NASA CMR granule search |
| `/earthdata/appeears-point` | POST | AppEEARS point extraction |
| `/earthdata/netcdf/inspect` | POST | NetCDF4/HDF5 metadata inspect |
| `/earthdata/netcdf/extract` | POST | NetCDF4/HDF5 variable extract |
| `/ml/auto` | POST | Automatic machine learning on a table (up to 10,000 rows and 60 columns) |
| `/ml/jobs` | POST | The same as a background job; `/ml/jobs/{id}` gives its progress, `/ml/jobs/{id}/cancel` stops it |
| `/rasters/flood` | POST | New water between two Sentinel-1 radar images (file upload) |
| `/rasters/dem-diff` | POST | DEM differencing (array input) |
| `/rasters/dem-diff/upload` | POST | DEM differencing (file upload) |
| `/rasters/sar-change` | POST | SAR change detection (array input) |
| `/rasters/sar-change/upload` | POST | SAR change detection (file upload) |
| `/rasters/asf-search` | POST | ASF SAR scene search |
| `/rasters/lulc-transitions` | POST | LULC transition analysis (array input) |
| `/rasters/lulc-transitions/upload` | POST | LULC transition analysis (file upload) |
| `/stac/search` | POST | Search public STAC catalogs (Sentinel-2, Landsat) via Earth Search / Planetary Computer proxy |
| `/gridded/{dataset}` | POST | Normalized monthly precipitation series from gridded products (CHIRPS, IMERG, ERA5-Land, SMAP soil moisture, MODIS LST Night) via backend proxy; explicit `unavailable` status when credentials/coverage missing |

**File upload limit:** 35 MB per file at the backend, enforced during streaming (not after full read). Through the hosted Vercel proxy the whole request is capped at ~4.5 MB (Vercel Functions platform limit); the proxy and the frontend reject larger uploads with a clear 413 message. Run the backend locally (or call it directly) for larger rasters. Invalid magic bytes, empty files, and path-traversal filenames are rejected with 400; oversized files return 413.

### Example: STAC search (Earth Search, keyless)

Request:

```http
POST /api/v1/stac/search
Content-Type: application/json

{
  "collections": ["sentinel-2-l2a"],
  "bbox": [-122.5, 37.0, -122.0, 37.5],
  "start_date": "2024-06-01T00:00:00Z",
  "end_date": "2024-06-10T23:59:59Z",
  "limit": 1
}
```

Normalized response:

```json
{
  "provider": "earth-search",
  "items": [
    {
      "id": "S2B_10SEF_20240607_0_L2A",
      "collection": "sentinel-2-l2a",
      "provider": "earth-search",
      "datetime": "2024-06-07T19:04:26.934000Z",
      "cloud_cover": 55.44,
      "bbox": [-122.5, 37.0, -122.0, 37.5],
      "platform": "sentinel-2b",
      "assets": {
        "red": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/10/S/EF/2024/6/S2B_10SEF_20240607_0_L2A/B04.tif",
        "nir": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../B08.tif",
        "swir": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../B11.tif",
        "scl": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../SCL.tif",
        "blue": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../B02.tif",
        "green": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../B03.tif",
        "thumbnail": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../thumbnail.jpg"
      },
      "thumbnail": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/.../thumbnail.jpg",
      "geometry": { "type": "Point", "coordinates": [-122.25, 37.25] }
    }
  ],
  "context": { "matched": 4, "returned": 1, "limit": 1 },
  "next_token": null
}
```

Set `STAC_PROVIDER=planetary-computer` in the backend environment to use Microsoft
Planetary Computer instead; its Azure Blob asset URLs are signed with a SAS token
via `https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=...` before
being returned. No tokens or credentials are stored or logged.

## Frontend

- Framework: React + TypeScript + Vite
- Dev server: `http://localhost:3000`
- Build output: `dist/`
- Test runner: Vitest (Node environment, no browser required)
- Connector registry: `src/services/connectors/registry.ts` — geographically aware selection with deterministic fallback

## Installation

### Prerequisites

- Node.js 20.19+ or 22.12+, and npm
- Python 3.10+ and pip (backend)
- `ffmpeg`, `gdal`, `rasterio`, `netCDF4`, `xarray`, `scipy`, `numpy`, `pandas`, `pyproj` (backend)

### Backend

```bash
cd backend
pip install -r requirements-dev.txt -c constraints.txt   # runtime + test deps, pinned
cp .env.example .env   # edit NASA_FIRMS_MAP_KEY, EARTHDATA_TOKEN, etc. as needed
python -m app.main     # or: uvicorn app.main:app --reload
```

Backend tests:

```bash
cd backend
python -m pytest tests/ -v
```

### Frontend

```bash
cd <project-root>
npm install
```

Frontend tests:

```bash
npm run test
```

### Docker (backend)

```bash
cd backend
docker build -t heraoculus-backend .
docker run -p 8000:8000 --env-file .env heraoculus-backend
```

## Testing & validation

### Backend (Python/pytest)

Covers every endpoint, uploads, nodata handling, statistics, flood mapping and machine learning.

```bash
cd backend
python -m pytest tests/ -v
```

### Frontend (TypeScript/Vitest)

Covers the statistics, data sources, places, climate lab, maps, exports, notebooks and questions.

```bash
npm run test
```

### Scientific validation

Every pull request also runs a validation job that compares results with SciPy, statsmodels, pymannkendall, lmoments3, scikit-learn and ArviZ, and simulates data with known answers to measure false alarms, power and interval coverage. It includes real observations (Mauna Loa CO2, 1959-2001) and needs no network.

```bash
npm run validate                                        # about 70 s
pip install -r backend/requirements-validation.txt -c backend/constraints.txt
python tests/reference/generate_reference.py --check
cd backend && python -m pytest tests/validation         # about 90 s on 4 cores
```

Reports: [browser statistics](docs/validation-frontend.md), [backend methods](docs/validation-methods.md), [trend and GEV accuracy](docs/validation.md), [flood mapping on hand-labelled scenes](docs/validation-flood.md).

### Type check / lint

```bash
npm run typecheck     # strict tsc --noEmit (serves as lint)
npm run build         # tsc && vite build
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `BACKEND_HOST` | `0.0.0.0` | Backend bind host |
| `BACKEND_PORT` | `8000` | Backend bind port |
| `CORS_ORIGINS` | `http://localhost:3000` | Allowed CORS origins |
| `NASA_FIRMS_MAP_KEY` | *(unset)* | NASA FIRMS map tile API key (optional) |
| `EARTHDATA_TOKEN` | *(unset)* | NASA Earthdata auth token (optional) |
| `EARTHDATA_USERNAME` | *(unset)* | NASA Earthdata username (optional) |
| `EARTHDATA_PASSWORD` | *(unset)* | NASA Earthdata password (optional) |
| `CDS_API_KEY` | *(unset)* | Copernicus CDS API key for ERA5-Land (optional) |
| `VITE_BACKEND_URL` | `http://localhost:8000` | Frontend backend URL (Vite env, prefix `VITE_`) |
| `HERAOCULUS_API_KEY` | *(unset)* | Server-only API key. When set, every /api/v1/* route except /health requires X-API-Key. Injected by the Vercel proxy; never embedded in the frontend bundle. |
| `TRUST_PROXY_HEADERS` | `false` | Trust X-Forwarded-For for rate-limit keying when behind a trusted reverse proxy (e.g. Vercel). Set `true` only in production behind a proxy that overwrites X-Forwarded-For from the TCP connection. |
| `BACKEND_URL` | *(unset)* | Server-only backend URL used by the Vercel proxy function to forward /api/v1/* requests. Not prefixed with `VITE_`, so it is never exposed to the browser. |
| `RATE_LIMIT_STORAGE_URI` | `memory://` | Rate-limit counter store. Per-process memory by default; set `redis://…` to enforce limits across workers/instances (falls back to memory while the store is down). |
| `PROXY_TIMEOUT_MS` | `55000` | Vercel proxy only: upstream timeout before returning a JSON 504. |

Edit `.env` (backend) for server-side variables. `VITE_BACKEND_URL` is a Vite frontend variable and must be prefixed with `VITE_` in `.env`. `HERAOCULUS_API_KEY`, `TRUST_PROXY_HEADERS`, and `BACKEND_URL` are backend/server-only variables.

## API key & proxy architecture

The backend enforces an `X-API-Key` header on all `/api/v1/*` routes (except `/health`) when `HERAOCULUS_API_KEY` is set. Because the key must never be embedded in the public frontend bundle, the frontend calls same-origin `/api/v1/*` in production and a Vercel serverless function (`api/index.ts`) proxies those requests to the backend, injecting `X-API-Key` server-side:

```
Browser → https://app.vercel.app/api/v1/* → api/index.ts (adds X-API-Key, forwards X-Forwarded-For) → https://backend:8000/api/v1/*
```

This design:
- Keeps the API key out of client-side code (no `VITE_*` secret).
- Forwards the real client IP via `X-Forwarded-For` (Vercel populates it from the TCP connection), so per-client rate limiting works behind the proxy.
- Allowlists only `/api/v1/*` paths and `GET`/`POST` methods in the proxy.
- Streams request/response bodies. Vercel caps function request bodies at ~4.5 MB, so larger uploads are rejected with a JSON 413 before reaching the backend.
- Forwards the caller's query string (e.g. `?raster_type=categorical`).

**This is not user authentication.** The API key protects the backend from direct, unauthenticated access, but every browser user shares the same key. It does not identify individual users. Set `TRUST_PROXY_HEADERS=true` on the backend in production so the rate limiter keys on the real client IP rather than the proxy's IP.

In local development the Vite dev proxy (`/api` → `http://127.0.0.1:8000`) is used and the backend typically runs without `HERAOCULUS_API_KEY` (dev mode). The runtime `localStorage` backend-URL override is disabled in production builds (`import.meta.env.DEV` only).

## Assumptions & limitations

- **NASA POWER** is global reanalysis (MERRA-2/GLDAS/CERES), not in-situ measurements. Polar-night and ocean cells return explicit fill values.
- **USGS streamflow** and **NOAA sea level** are United States only; queries outside their service area return a deterministic fallback (no connector selected), never a masquerading live source.
- **SST** is not available via NASA POWER time series; only as GIBS map tiles.
- **CHIRPS v3** covers 60°S–60°N (land); queries outside that band return an explicit unavailable result, never synthetic data.
- **GPM IMERG Final** requires NASA Earthdata Login credentials on the backend; without them it returns an explicit unavailable result. V07 Final ran through 2025-09 (~3.5–4 month latency).
- **ERA5-Land** requires a CDS API key on the backend; without it returns an explicit unavailable result. CDS access is queue-throttled; prefer the ARCO Zarr mirror.
- **SMAP L4 (SPL4SMGP V008)** root-zone/surface soil moisture requires NASA Earthdata Login credentials on the backend; without them it returns an explicit unavailable result. Root-zone SM is a GEOS land-model estimate assimilating SMAP brightness temperatures (~7-day L4 latency), not a direct observation. Covers global land 85°S–85°N.
- **MODIS LST Night (MOD11A1 V061)** requires NASA Earthdata Login credentials on the backend; without them it returns an explicit unavailable result. Stored as scaled integers (K = raw × 0.02, fill 0, valid range 7500–65535); clear-sky only, ~5-day latency. Covers global 90°S–90°N.
- **CMR** is metadata/catalog search only; it produces no time series.
- **GIBS** serves map pictures. The app draws them, and reads numbers from them only where each colour stands for one narrow range of values: NDVI and EVI (0.005), night surface temperature (0.6 °C), methane (2 ppb), carbon monoxide (1.4 ppb), temperature at 250 hPa (0.25 °C) and NO₂ (10¹⁴ molecules/cm²).
- **NO₂** is the monthly median of the daily, cloud-screened OMI pixels in each 0.5° cell. The daily map ends at 20 x 10¹⁵ molecules/cm²; months above that have no value, and the trend then leaves out that calendar month in every year. Run `scripts/build_no2.py` to add new months.
- **Heights between the ground and 10 km** have no data in the app. NASA serves them only as files that need an Earthdata login; open such a file in the NetCDF tab.
- **Area averages** weight every grid cell by its area inside the border. Months covering less than 90% of the area stay missing, and a failed download shows no data rather than a partial or synthetic average. NASA POWER variables and NDVI are available; the Earth Engine scripts cover others.
  - NDVI for areas comes from a 0.5° monthly grid bundled with the app, read from the map colours of NASA GIBS in steps of 0.005. It joins MODIS on Terra (to 2019) and VIIRS on NOAA-20 (from 2020), because Terra's orbit drifted from 2020 and the satellite stopped on 1 December 2026. [docs/validation-ndvi.md](docs/validation-ndvi.md) shows the drift, the test of the join and the error that can remain. Run `scripts/build_ndvi.py` to add new months.
  - Boundaries are Natural Earth 1:50m (version 5.1.1, public domain), as controlled on the ground. `scripts/build_countries.py` converts the shapefile in `public/data`. Some countries include distant overseas parts, such as French Guiana in France.
- **Machine learning** tests on the latest dates, on whole map areas or on whole groups, because random rows make scores look better than they are for this kind of data. Random rows are used only when the table has no dates or coordinates.
  - The verdict compares the model with a simple guess, allowing for neighbouring dates not being independent. In simulations with unrelated data it wrongly said "better" in about 3% of runs overall, and up to 10% in the worst case (persistent series, short test period).
  - Column importance shows what helps prediction, not what causes the target.
- **Extreme value analysis** requires explicit dates and observation frequency; without dates, frequency is flagged as unknown and return-period assumptions are not silently inferred.
- **Bayesian MCMC** convergence diagnostics (R-hat, ESS) are reported per parameter; unconverged chains are flagged, not hidden.
- **Raster analysis** uses joint validity masking; nodata/NaN/Inf pixels are never zero-filled or included in volumes/areas.
- **No invented values:** when no source answers or covers a place, the app shows "no data" with the reason. Synthetic series exist only on the practice pages (Data detective, Opposite trends lab).
- **Sea surface temperature** is MODIS on Aqua at night (2002 to now, 4 km), and **root-zone soil moisture** is MERRA-2 (1995 to now), both read from NASA GIBS maps to within one colour step (0.15 °C and 0.0025 m³/m³). If a value lies beyond the end of the map's scale (32 °C, 0.45 m³/m³), that calendar month is left out in all years, because removing only the extreme years would bend the trend.
- **Tropospheric ozone** is NASA Goddard's OMI/MLS record at 1°, October 2004 to December 2024, bundled with the app (`scripts/build_ozone.py`). Satellite records of tropospheric ozone can disagree even on the direction of a trend; compare with ozone soundings.
- **12-month running means** average the anomalies of 12 whole months, so a missing month does not let the season in. The first and last months of a record have none.
- **Known statistical limits** (measured in [docs/validation-frontend.md](docs/validation-frontend.md) and [docs/validation-methods.md](docs/validation-methods.md)):
  - Annual and gridded trend tests model persistence as AR(1), which keeps false alarms near 5%. Noise with longer memory still gives about 10%, and a real trend is harder to detect: 40 years at persistence 0.3 with a trend of 0.05 SD/year is found about 55% of the time. The optional Hamed-Rao method gives 14-19% false alarms on such records.
  - Pettitt and CUSUM allow for persistence and seasonality. A steady trend can still look like a shift, so the app warns when a line fits better than a step.
  - Return-level 95% intervals use the profile likelihood and hold 94-96% of the time with 20-40 annual maxima or 10 years of independent daily values. With about 10 extremes or fewer, some return levels have no upper limit and no interval is shown.
  - When extremes cluster in time, as in heatwaves, the peaks-over-threshold method counts each run as one event. In simulations its intervals then hold 91-97% of the time. With a strong seasonal cycle, coverage is at the lower end of that range.

## Directory structure

```
api/                   Vercel proxy to the backend
backend/app/           FastAPI service: routers/ and services/
backend/tests/         pytest; validation/ holds the simulations
docs/                  validation reports, data licences, alerts, draft paper
public/data/           bundled boundaries and grids
scripts/               builds public/data; flood validation; email alerts
src/components/        ClimateLab, Maps, Evidence, Explorer, Share, ...
src/services/          statistics/, climate/, connectors/, notebook/, gee/, ...
src/workers/           statistics in the background
tests/                 Vitest; reference/ holds values from other packages
```

## Licence and citation

The code is under the [MIT licence](LICENSE). The bundled data keep their own licences, one of which (Berkeley Earth) excludes commercial use: see [docs/data-licences.md](docs/data-licences.md). To cite the app, use [CITATION.cff](CITATION.cff).
