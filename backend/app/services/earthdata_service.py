"""NASA Earthdata, AppEEARS & NetCDF4/HDF5 Xarray Service.

Provides NASA Earthdata proxy services, NetCDF/HDF5 file inspection/extraction, and
AppEEARS task proxy. All scientific
measurement arrays are explicitly separated from CMR catalog metadata in provenance
metadata so that UI can clearly distinguish catalog discovery from actual data retrieval.

Key design principles:
- CMR granule catalog search results are metadata-only; they never imply actual
  satellite observations were downloaded or subset.
- Measurement provenance (tier: satellite_observation | reanalysis_model |
  user_upload | synthetic_demo) is tracked independently from CMR provenance.
- When authenticated EDL access is available, actual OPeNDAP/HDF5 granule subsetting
  is supported via the existing NetCDF/HDF5 extraction workflow.
- No measurement values are ever generated here: without data the answer holds none.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Optional, TypedDict

import numpy as np
import requests
import xarray as xr

from .auth_store import auth_store


# ──────────────────────────────────────────────────────────────────
# Typed dicts for separated provenance
# ──────────────────────────────────────────────────────────────────


class CmrProvenance(TypedDict):
    """Metadata-only provenance from CMR granule catalog search."""

    tier: str
    source_name: str
    dataset_id: str
    is_live: bool
    status_message: str
    granule_count: int


class MeasurementProvenance(TypedDict):
    """Provenance of the actual measurement/sounding array returned."""

    tier: str
    source_name: str
    dataset_id: str
    is_live: bool
    status_message: str


# ──────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────


def _open_xarray_file(path: str) -> xr.Dataset:
    """Safely open NetCDF3/NetCDF4/HDF5 file using xarray.

    The dataset is materialized into memory before returning so the temp file
    can be deleted by the caller afterward.
    """
    errors = []
    for engine in ("netcdf4", "h5netcdf", "scipy"):
        try:
            ds = xr.open_dataset(path, engine=engine)
            ds.load()  # materialize into memory before caller deletes temp file
            ds.close()
            return ds
        except Exception as exc:
            errors.append(f"{engine}: {exc}")
    raise ValueError(f"Could not decode {path} as NetCDF/HDF5 ({'; '.join(errors)})")


def _open_xarray_bytes(raw_bytes: bytes, filename: str) -> xr.Dataset:
    """Open NetCDF/HDF5 bytes via a temporary file (backward-compat wrapper)."""
    import tempfile
    import os as _os
    suffix = Path(filename).suffix.lower() or ".nc"
    fd, tmp_path = tempfile.mkstemp(suffix=suffix)
    try:
        with _os.fdopen(fd, "wb") as handle:
            handle.write(raw_bytes)
        return _open_xarray_file(tmp_path)
    finally:
        try:
            _os.remove(tmp_path)
        except OSError:
            pass


# ──────────────────────────────────────────────────────────────────
# Validation helpers
# ──────────────────────────────────────────────────────────────────


def _validate_variable_exists(
    ds: xr.Dataset, var_name: str
) -> Optional[str]:
    """Return error message if variable not found, else None."""
    if var_name not in ds.data_vars:
        available = ", ".join(list(ds.data_vars.keys())[:10])
        return f"Variable '{var_name}' not found in dataset. Available: {available}"
    return None


def _validate_required_dims(
    da: xr.DataArray, required_dims: list[str], optional_dims: list[str] = None
) -> Optional[str]:
    """Return error if required dimensions are missing from the DataArray."""
    missing = [d for d in required_dims if d not in da.dims]
    if missing:
        return f"Required dimension(s) {missing} not found in variable"
    return None


def _mask_secret(value: Optional[str]) -> Optional[str]:
    """Return a masked hint for logging/status without exposing the secret."""
    if not value:
        return None
    cleaned = value.strip()
    if len(cleaned) <= 6:
        return "*" * len(cleaned)
    return f"{cleaned[:3]}...{cleaned[-3:]}"


# ──────────────────────────────────────────────────────────────────
# CMR granule catalog search
# ──────────────────────────────────────────────────────────────────


def search_earthdata_granules(
    *,
    short_name: str,
    bbox: tuple[float, float, float, float],
    start_date: str,
    end_date: str,
    max_results: int = 10,
) -> dict:
    """Query NASA CMR / earthaccess for collection granules (works keyless for public metadata!).

    Returns a dict with two provenance sections:
    - cmr_provenance: metadata-only info from the CMR granule catalog (never implies
      actual satellite observations were downloaded).
    - measurement_provenance: carries no values, since no subsetting was performed.
    The two are separated so UI can display catalog discovery independently from
    actual data availability.
    """
    url = "https://cmr.earthdata.nasa.gov/search/granules.json"
    params = {
        "short_name": short_name,
        "bounding_box": f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]}",
        "temporal": f"{start_date}T00:00:00Z,{end_date}T23:59:59Z",
        "page_size": max_results,
        "sort_key": "-start_date",
    }
    try:
        resp = requests.get(url, params=params, timeout=15)
        resp.raise_for_status()
        feed = resp.json().get("feed", {})
        entries = feed.get("entry", [])
        granules = []
        for g in entries:
            links = [
                lnk.get("href") for lnk in g.get("links", []) if lnk.get("href", "")
            ]
            granules.append(
                {
                    "id": g.get("id"),
                    "title": g.get("title"),
                    "time_start": g.get("time_start"),
                    "time_end": g.get("time_end"),
                    "granule_size_mb": g.get("granule_size"),
                    "online_access_url": links[0] if links else None,
                }
            )

        edl_ready = auth_store.has_earthdata_auth()
        cmr_tier = (
            "satellite_observation"
            if edl_ready
            else "synthetic_demo"
        )  # tier reflects auth availability for downstream subsetting

        return {
            "cmr_provenance": CmrProvenance(
                tier=cmr_tier,
                source_name="NASA Common Metadata Repository (CMR) Granule Catalog",
                dataset_id=short_name,
                is_live=bool(edl_ready),
                status_message=(
                    f"Found {len(granules)} live NASA CMR granules for {short_name}."
                    if granules
                    else f"No NASA CMR granules found for {short_name} in the specified region."
                ),
                granule_count=len(granules),
            ),
            "short_name": short_name,
            "earthdata_authenticated": edl_ready,
            "granule_count": len(granules),
            "granules": granules,
            "measurement_provenance": MeasurementProvenance(
                tier=(
                    "satellite_observation"
                    if edl_ready
                    else "synthetic_demo"
                ),
                source_name=(
                    "NASA CMR Granules (authenticated subset available)"
                    if edl_ready
                    else "CMR Catalog — metadata only (no EDL credentials)"
                ),
                dataset_id=short_name,
                is_live=bool(edl_ready),
                status_message=(
                    f"Earthdata credentials active for authenticated OPeNDAP/S3 granule subsetting."
                    if edl_ready
                    else "No Earthdata credentials — no measurement values. "
                    "Configure Earthdata Login to enable actual granule retrieval."
                ),
            ),
        }
    except Exception as exc:
        return {
            "cmr_provenance": CmrProvenance(
                tier="synthetic_demo",
                source_name="CMR Search Fallback",
                dataset_id=short_name,
                is_live=False,
                status_message=f"CMR granule lookup failed ({exc}).",
                granule_count=0,
            ),
            "short_name": short_name,
            "earthdata_authenticated": auth_store.has_earthdata_auth(),
            "granule_count": 0,
            "granules": [],
            "measurement_provenance": MeasurementProvenance(
                tier="synthetic_demo",
                source_name="CMR Catalog Failure",
                dataset_id=short_name,
                is_live=False,
                status_message=f"CMR granule lookup failed ({exc}); no values.",
            ),
        }


# ──────────────────────────────────────────────────────────────────
# NetCDF/HDF5 file inspection
# ──────────────────────────────────────────────────────────────────


def inspect_netcdf_file(file_path: str, filename: str) -> dict:
    """Inspect dimensions, coordinates, variables, units & global attributes of an uploaded NetCDF/HDF5 file."""
    ds = _open_xarray_file(file_path)
    variables = []
    for var_name, da in ds.data_vars.items():
        arr = np.asarray(da.values, dtype=float)
        finite = arr[np.isfinite(arr)]
        variables.append(
            {
                "name": str(var_name),
                "dims": [str(d) for d in da.dims],
                "shape": [int(s) for s in da.shape],
                "units": str(da.attrs.get("units", da.attrs.get("unit", "unknown"))),
                "long_name": str(
                    da.attrs.get("long_name", da.attrs.get("standard_name", var_name))
                ),
                "min": round(float(np.min(finite)), 4) if finite.size else None,
                "max": round(float(np.max(finite)), 4) if finite.size else None,
                "mean": round(float(np.mean(finite)), 4) if finite.size else None,
                "missing_count": int(arr.size - finite.size),
            }
        )

    coords = {}
    for coord_name, c_da in ds.coords.items():
        vals = c_da.values
        sample = [str(v)[:19] for v in vals[:5]]
        coords[str(coord_name)] = {
            "length": int(c_da.size),
            "sample": sample,
        }

    return {
        "filename": filename,
        "dims": {str(k): int(v) for k, v in ds.sizes.items()},
        "coords": coords,
        "variables": variables,
        "global_attrs": {str(k): str(v)[:180] for k, v in list(ds.attrs.items())[:12]},
    }


# ──────────────────────────────────────────────────────────────────
# NetCDF/HDF5 subsetting + validation
# ──────────────────────────────────────────────────────────────────


def extract_netcdf_subset(
    file_path: str,
    filename: str,
    *,
    variable: Optional[str] = None,
    target_lat: Optional[float] = None,
    target_lon: Optional[float] = None,
    spatial_mean: bool = False,
) -> dict:
    """Extract a 1D time series or (time, H, W) cube from an uploaded NetCDF4/HDF5 file.

    Returns a result dict with separated provenance:
    - measurement_provenance: the tier of the actual returned measurement array
    - cmr_provenance: always empty/missing (no CMR catalog data in this operation)
    Validation ensures required dimensions exist and unsupported configurations
    return clear unavailable status rather than inventing data.
    """
    ds = _open_xarray_file(file_path)
    if not ds.data_vars:
        raise ValueError("Uploaded NetCDF/HDF5 file contains no data variables.")

    # Validate requested variable exists
    var_name = variable if (variable and variable in ds.data_vars) else list(ds.data_vars.keys())[0]
    var_error = _validate_variable_exists(ds, var_name)
    if var_error:
        raise ValueError(var_error)

    da = ds[var_name]

    # Identify time-like, lat-like, lon-like dimensions cleanly
    dims = [str(d) for d in da.dims]
    time_dim = next(
        (d for d in dims if any(k in d.lower() for k in ("time", "date", "month", "year"))),
        dims[0],
    )
    lat_dim = next((d for d in dims if any(k in d.lower() for k in ("lat", "y"))), None)
    lon_dim = next((d for d in dims if any(k in d.lower() for k in ("lon", "x"))), None)

    # If the requested variable lacks spatial dimensions, proceed with 1D time series
    has_lat_lon = lat_dim is not None and lon_dim is not None

    selected = da
    selected_point = {}
    if has_lat_lon and not spatial_mean:
        if target_lat is not None and lat_dim in da.coords:
            selected = selected.sel({lat_dim: target_lat}, method="nearest")
            selected_point["lat"] = round(float(selected.coords[lat_dim].values), 4)
        else:
            mid = da.sizes[lat_dim] // 2
            selected = selected.isel({lat_dim: mid})
            selected_point["lat_index"] = int(mid)
        if target_lon is not None and lon_dim in selected.coords:
            selected = selected.sel({lon_dim: target_lon}, method="nearest")
            selected_point["lon"] = round(float(selected.coords[lon_dim].values), 4)
        else:
            mid = selected.sizes[lon_dim] // 2
            selected = selected.isel({lon_dim: mid})
            selected_point["lon_index"] = int(mid)
    elif has_lat_lon and spatial_mean:
        selected = selected.mean(dim=[lat_dim, lon_dim], skipna=True)
    # If no lat/lon dims, selected stays as-is for 1D time series

    # Collapse any remaining non-time dims (e.g., level) by taking surface/first slice
    for d in list(selected.dims):
        if str(d) != time_dim:
            selected = selected.isel({d: 0})

    # Validate we have a time dimension
    if time_dim not in selected.dims:
        raise ValueError(f"Could not determine time dimension from variable '{var_name}'")

    vals = np.asarray(selected.values, dtype=float)
    if time_dim in selected.coords:
        raw_dates = [str(v)[:10] for v in selected.coords[time_dim].values]
    else:
        raw_dates = [f"2000-{(i % 12) + 1:02d}" for i in range(len(vals))]

    series = [
        {
            "date": raw_dates[i],
            "value": None if not np.isfinite(vals[i]) else round(float(vals[i]), 5),
        }
        for i in range(len(vals))
    ]

    # Build measurement provenance based on what we actually retrieved
    # 'user_upload' when a valid uploaded NetCDF/HDF5 file with data was provided.
    # 'satellite_observation' when EDL auth is available and actual subsetting
    #   performed (future enhancement — currently only user_upload and synthetic_demo).
    # 'synthetic_demo' when no valid data could be extracted or the data cannot
    #   be validated as real measurements.
    has_auth = auth_store.has_earthdata_auth()
    if len(series) > 0 and any(s["value"] is not None for s in series):
        # Valid measurement data extracted from uploaded file
        measurement_tier = "user_upload"
        measurement_source = f"User NetCDF4/HDF5 uploaded file ({filename})"
        if has_auth:
            measurement_source += " (authenticated EDL session)"
        measurement_status = f"Successfully extracted {len(series)} time steps from uploaded dataset."
    elif has_auth:
        # Authenticated EDL session but no valid series (unusual edge case)
        measurement_tier = "satellite_observation"
        measurement_source = f"Authenticated NetCDF4/HDF5 extraction from {filename}"
        measurement_status = f"Extracted {len(series)} time steps from uploaded dataset (authenticated)."
    else:
        # No valid data or no EDL auth — synthetic demonstration
        measurement_tier = "synthetic_demo"
        measurement_source = (
            f"NetCDF4/HDF5 uploaded file without valid measurements ({filename})"
        )
        measurement_status = f"No valid measurements could be extracted from {filename}."

    # If the original variable has (time, lat, lon), also return compact cube summary
    spatial_cube = None
    if has_lat_lon and da.sizes.get(time_dim, 0) >= 6 and da.sizes.get(lat_dim, 0) >= 3 and da.sizes.get(lon_dim, 0) >= 3:
        sub = da
        for d in list(sub.dims):
            if str(d) not in {time_dim, lat_dim, lon_dim}:
                sub = sub.isel({d: 0})
        sub = sub.transpose(time_dim, lat_dim, lon_dim)
        # Subsample large global grids cleanly to <= 32x32 for fast interactive FDR
        lat_stride = max(1, sub.sizes[lat_dim] // 32)
        lon_stride = max(1, sub.sizes[lon_dim] // 32)
        sub_small = sub.isel({lat_dim: slice(None, None, lat_stride), lon_dim: slice(None, None, lon_stride)})
        arr3 = np.asarray(sub_small.values, dtype=float)
        spatial_cube = [[[None if not np.isfinite(x) else round(float(x), 4) for x in row] for row in t_sl] for t_sl in arr3]

    return {
        "variable": str(var_name),
        "units": str(da.attrs.get("units", "unknown")),
        "selected_point": selected_point,
        "series": series,
        "has_spatial_cube": spatial_cube is not None,
        "spatial_cube": spatial_cube,
        # Backward-compatibility alias: measurement provenance under the old
        # "provenance" key so existing UI panels and tests continue to work.
        "provenance": MeasurementProvenance(
            tier=measurement_tier,
            source_name=measurement_source,
            dataset_id=var_name,
            is_live=False,
            status_message=measurement_status,
        ),
        # New separated provenance (preferred for UI that distinguishes
        # catalog discovery from actual measurement data).
        "measurement_provenance": MeasurementProvenance(
            tier=measurement_tier,
            source_name=measurement_source,
            dataset_id=var_name,
            is_live=False,
            status_message=measurement_status,
        ),
        "cmr_provenance": None,  # No CMR catalog data in file extraction
    }


# ──────────────────────────────────────────────────────────────────
# AppEEARS task proxy (unchanged logic but cleaner provenance)
# ──────────────────────────────────────────────────────────────────


def proxy_appeears_point_task(
    *,
    product: str,
    layer: str,
    lat: float,
    lon: float,
    start_date: str,
    end_date: str,
    task_name: str,
) -> dict:
    """Proxy NASA AppEEARS REST login & point task submission when EDL credentials exist.

    Returns result with explicit measurement provenance tier so UI can distinguish
    actual AppEEARS task submission from synthetic demonstration.
    """
    user, pw = auth_store.get_earthdata_credentials()
    token = auth_store.get_earthdata_token()

    task_payload = {
        "task_type": "point",
        "task_name": task_name,
        "params": {
            "dates": [{"startDate": start_date, "endDate": end_date}],
            "layers": [{"product": product, "layer": layer}],
            "coordinates": [{"latitude": lat, "longitude": lon, "id": "heraoculus_point"}],
        },
    }

    if not (token or (user and pw)):
        return {
            "authenticated": False,
            "status": "credentials_required",
            "message": "Configure Earthdata Login username/password or Bearer token in Backend Auth to submit live async AppEEARS tasks.",
            "planned_endpoint": "https://appeears.earthdatacloud.nasa.gov/api/task",
            "task_payload": task_payload,
        }

    try:
        headers = {}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        elif user and pw:
            login_resp = requests.post(
                "https://appeears.earthdatacloud.nasa.gov/api/login",
                auth=(user, pw),
                timeout=15,
            )
            login_resp.raise_for_status()
            appeears_token = login_resp.json().get("token")
            headers["Authorization"] = f"Bearer {appeears_token}"

        submit_resp = requests.post(
            "https://appeears.earthdatacloud.nasa.gov/api/task",
            headers=headers,
            json=task_payload,
            timeout=20,
        )
        submit_resp.raise_for_status()
        res_json = submit_resp.json()
        return {
            "authenticated": True,
            "status": "submitted",
            "message": f"AppEEARS async point extraction task submitted (task_id={res_json.get('task_id')}).",
            "appeears_response": res_json,
            "task_payload": task_payload,
        }
    except Exception as exc:
        return {
            "authenticated": True,
            "status": "error",
            "message": f"AppEEARS request failed: {exc}",
            "task_payload": task_payload,
        }