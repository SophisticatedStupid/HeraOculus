# Codebase review — open issues (2026-12-20)

Checks run on the current working tree (includes 16 uncommitted files):

| Check | Result |
| --- | --- |
| `tsc --noEmit` | pass |
| `vitest run` | 189 / 189 pass |
| `vite build` | pass |
| `pytest` (backend, incl. network-marked) | 360 / 360 pass, 7 warnings |

Everything is green, so the items below are ones the tests do not cover.

## High — ✅ fixed 2026-12-20

> Resolved: the proxy now forwards query strings; the proxy and frontend reject bodies over 4.5 MB with a clear 413 and the README documents the limit; `pyhdf>=0.11.4` is in requirements, and a missing install now reports `unavailable`. Tests were added for all three. Still open: true >4.5 MB uploads in production need direct-to-backend uploads, which is an architecture decision.

1. **The production proxy drops query strings.** In `api/index.ts`, `upstreamUrl` is built from `path` only, and every other search param is thrown away. The `/api/:path*` rewrite in `vercel.json` passes the original query params along, but the proxy never forwards them. The only GET with a query param that the app uses is `apiGet('/interpolate/compatible-methods?raster_type=…')` in `useInterpolationLab.ts:196`. In production that request always falls back to `raster_type="continuous"`, so categorical rasters get the wrong method list. Dev works because Vite proxies directly.
   *Fix:* copy every search param except `path` onto `upstreamUrl`. Add a test in `tests/proxy.test.ts`.

2. **The Vercel upload size doesn't match the backend's.** The README, `api/index.ts` and `config.py` all assume 35 MB uploads through the proxy. Vercel Functions reject request bodies over about 4.5 MB, so the DEM, SAR, LULC, NetCDF and raster-inspect uploads will fail in production for most real GeoTIFFs.
   *Fix:* upload directly to the backend (signed URL or short-lived token), or document the real limit and enforce it on the client.

3. **MODIS LST Night can't work: `pyhdf` is missing.** `gridded_climate_service.py:3179` imports `pyhdf.SD`, but `pyhdf` is not in `requirements.txt`, isn't installed in `.venv`, and the Dockerfiles don't install the HDF4 libraries. The import happens outside the `try`, and the caller only catches `GriddedUpstreamError`. A `ModuleNotFoundError` therefore escapes, and `/api/v1/gridded/modis-lst-night` returns an unhandled 500 instead of `status: "unavailable"`.
   *Fix:* add `pyhdf` plus `libhdf4-dev` in Docker, or catch `ImportError` and raise `GriddedUnavailable`.

## Medium — ✅ fixed 2026-12-21

> Resolved:
> - **4. Path traversal:** the proxy rejects dot segments, encoded slashes, backslashes and empty segments, then re-checks that the final upstream URL stays under `<BACKEND_URL>/api/v1/`.
> - **5. Proxy headers, timeout and errors:** the proxy forwards only allowlisted request headers (no cookies or Authorization). It strips `content-encoding`, `content-length` and `set-cookie` from responses, times out after `PROXY_TIMEOUT_MS` (default 55 s) with a JSON 504, and returns a JSON 502 when the backend is unreachable.
> - **6. Gridded variables:** each dataset now has its own variable allowlist (`GRIDDED_DATASET_VARIABLES`). A mismatch returns 422, and an omitted variable uses the dataset's default. Four tests that sent `precip` to SMAP and MODIS (the old buggy contract) were corrected.
> - **7. Dependencies:** direct dependencies are pinned in `requirements.txt`. `constraints.txt` locks all 97 transitive packages for Linux / CPython 3.12. Test dependencies moved to `requirements-dev.txt`, and the Dockerfiles and CI install with `-c constraints.txt`.
>   - This also fixed a real install break: `httpio>=0.5.0` doesn't exist on PyPI (latest is 0.3.0) and was never imported. It was replaced by `aiohttp`, which `fsspec` needs to read the HTTPS Zarr mirror.
> - **8. Rate limits:** `RATE_LIMIT_STORAGE_URI` (e.g. `redis://…`) enables shared counters, and `redis` is pinned. If the store goes down, the limiter falls back to in-memory counters instead of returning 500s. Credentials are redacted in logs, and the backend warns at startup when it uses memory storage with an API key set.

4. **Path traversal in the proxy allowlist.** `path.startsWith('v1/')` is checked before URL normalisation. A value like `/api/index?path=v1/../../docs` resolves to `/docs` (or `/openapi.json`, `/`) on the backend, with the server API key attached. The impact is low today because only public docs routes sit outside `/api/v1`, but the allowlist can be bypassed.
   *Fix:* reject paths that contain `..` segments, or check `new URL(upstreamUrl).pathname.startsWith('/api/v1/')` after building it.

5. **The proxy forwards every client header and has no timeout or error handling.** `Cookie`, `Authorization` and similar headers are passed straight to the backend. `fetch(upstreamUrl)` has no `AbortSignal` and no `try/catch`, so a backend that is down or slow gives a raw function crash or timeout instead of a JSON 502/504. If a gzip layer ever sits in front of the backend, the copied `content-encoding` header will also corrupt responses, because Node `fetch` already decompresses the body.

6. **The gridded `variable` isn't checked against the dataset.** `GriddedSeriesRequest.variable` now accepts `precip | soil_moist_root | sm_rootzone | sm_surface | lst_night` for every dataset. `POST /gridded/chirps {variable: "lst_night"}` silently returns precipitation, and so does `imerg` / `era5-land`. Add a per-dataset allowlist in `gridded.py` or a model validator.

7. **Backend dependencies aren't pinned.** `requirements.txt` has only lower bounds (`numpy>=2`, `fastapi>=0.115`, …), so CI, Docker and Vercel builds aren't reproducible. `pytest` also ships in the runtime image. Use a lock or constraints file and move test deps to `requirements-dev.txt`.

8. **Rate limits are per process.** This is documented in `security.py`, but the default in-memory slowapi storage makes the limits ineffective with multiple instances or serverless workers. You need a Redis `storage_uri` for real enforcement.

## Low / hygiene

9. `GET /interpolate/compatible-methods` is a pure lookup, but it is limited at `LIMIT_HEAVY` (5/min). Normal UI use (switching raster type a few times) can hit 429.
10. `InterpolationLab/api.ts` still exports `API_BASE`, which is computed once at module load. Callers now use `getRasterApiBase()`, so the constant is stale if the dev backend URL override changes. Remove it.
11. In `ExportPanel.tsx`, `baseName` uses `Date.now()` during render. It changes every render and invalidates the `useCallback`. Compute it inside `handleDownload`.
12. Deprecation warnings in the test run:
    - `starlette.testclient` with `httpx` is deprecated.
    - `seasonal_decompose(extrapolate_trend="freq")` is removed in statsmodels 0.16 (`forecast_service.py:218`). Switch to `"period"`.
13. `gridded_climate_service.py` is 3,674 lines; consider splitting it per dataset (chirps / imerg / era5 / smap / modis).
14. Line endings: Git warns LF→CRLF on all 16 modified files. Add a `.gitattributes` (`* text=auto eol=lf`) so diffs stay clean on Windows.
15. `src/assets/hero.png`, `typescript.svg` and `vite.svg` are tracked but not referenced anywhere in `src`/`index.html` (Vite template leftovers).

## Uncommitted changes (reviewed, look correct)

The 16 modified files:
- move upload validation inside `try/finally`, which fixes temp-file leaks on bad magic bytes;
- accept NetCDF CDF-2 and CDF-5;
- replace `hash()` seeds with stable SHA-256 seeds;
- return `kriging_variance` only for kriging;
- route connectors through `getBackendBaseUrl()`;
- fix SMAP / MODIS connectors sending `variable: 'precip'`;
- wire STAC `pageToken` pagination;
- fix the ExportPanel hooks-after-early-return violation.

No regressions were found in tests. They are still uncommitted.
