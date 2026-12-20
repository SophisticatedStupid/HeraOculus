"""Gridded climate / reanalysis rainfall routes.

Endpoints
---------
POST /api/v1/gridded/{dataset}

Returns a normalized monthly precipitation time series for a point (nearest
cell) or area-mean (mean of valid cells in a bounding box) from a public
gridded product.

Datasets
--------
* ``chirps``   — CHIRPS v3 (Climate Hazards Center), keyless, 0.05°, mm/month
* ``imerg``    — GPM IMERG Final V07B (GES DISC), NASA Earthdata login, 0.1°
* ``era5-land``— ERA5-Land (Copernicus CDS / ARCO Zarr mirror), CDS key, 0.1°
* ``smap``     — SMAP L4 SPL4SMGP V008 (NSIDC / Earthdata Cloud), NASA
                 Earthdata login, 9 km EASE-Grid 2.0, m³/m³
* ``modis-lst-night`` — MODIS/Terra MOD11A1 V061 (LAADS), NASA Earthdata
                        login, 1 km, Kelvin (LST_Night_1km)

Missing credentials or an out-of-coverage query yield an explicit
``status: "unavailable"`` response — never synthetic data.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Path, Request

from ..schemas import (
    GRIDDED_DATASET_VARIABLES,
    GriddedSeriesRequest,
    GriddedSeriesResponse,
)
from ..security import LIMIT_UPSTREAM, limiter, require_api_key
from ..services.auth_store import auth_store
from ..services.gridded_climate_service import (
    GriddedUnavailable,
    GriddedUpstreamError,
    fetch_chirps_monthly,
    fetch_era5_land_monthly,
    fetch_imerg_monthly,
    fetch_lst_night_monthly,
    fetch_smap_monthly,
)

router = APIRouter(
    prefix="/api/v1/gridded",
    tags=["Gridded Climate / Reanalysis Rainfall"],
    dependencies=[Depends(require_api_key)],
)


def _require_credentials(configured: bool, dataset: str, what: str) -> None:
    """Raise 400 (configured as unavailable) when a dataset needs credentials
    that are not set in the environment.  The router returns a clean
    'unavailable' series rather than a 5xx so callers can degrade gracefully."""
    if not configured:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{dataset.upper()} requires {what} credentials which are not "
                f"configured on this backend. Set them via environment variables "
                f"and redeploy, or choose a keyless dataset."
            ),
        )


@router.post("/{dataset}", response_model=GriddedSeriesResponse)
@limiter.limit(LIMIT_UPSTREAM)
def gridded_series(
    request: Request,
    dataset: str = Path(
        ...,
        description="Gridded dataset: chirps | imerg | era5-land | smap | modis-lst-night",
    ),
    payload: GriddedSeriesRequest = ...,
) -> GriddedSeriesResponse:
    """Return a normalized monthly series for the dataset's variable."""
    if dataset not in ("chirps", "imerg", "era5-land", "smap", "modis-lst-night"):
        raise HTTPException(
            status_code=400,
            detail=(
                f"Unknown dataset '{dataset}'. "
                f"Allowed: {', '.join(['chirps', 'imerg', 'era5-land', 'smap', 'modis-lst-night'])}."
            ),
        )

    # Each dataset serves specific variables.  An omitted ``variable`` means
    # the dataset's default; an explicit mismatch (e.g. lst_night from CHIRPS)
    # is rejected instead of silently returning a different quantity.
    allowed_vars = GRIDDED_DATASET_VARIABLES[dataset]
    if "variable" not in payload.model_fields_set:
        payload = payload.model_copy(update={"variable": allowed_vars[0]})
    elif payload.variable not in allowed_vars:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Variable '{payload.variable}' is not available from '{dataset}'. "
                f"Allowed: {', '.join(allowed_vars)}."
            ),
        )

    # Resolve start / end year/month from validated 'YYYY-MM' strings.
    sy, sm = [int(x) for x in payload.start_date.split("-")]
    ey, em = [int(x) for x in payload.end_date.split("-")]

    if dataset == "chirps":
        # Keyless — no credentials required.
        try:
            series = fetch_chirps_monthly(
                lat=payload.lat,
                lon=payload.lon,
                start_year=sy,
                start_month=sm,
                end_year=ey,
                end_month=em,
                area_mean=payload.area_mean,
                bbox=tuple(payload.bbox) if payload.bbox else None,
            )
        except GriddedUnavailable as exc:
            return GriddedSeriesResponse(
                status="unavailable",
                message=str(exc),
                series=None,
            )
        except GriddedUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return GriddedSeriesResponse(
            status="available",
            message=(
                f"Retrieved {series.valid_count} valid month(s) of CHIRPS v3 "
                f"({series.missing_count} missing) for {payload.start_date}.."
                f"{payload.end_date}."
            ),
            series=series.to_dict(),
        )

    # IMERG and ERA5-Land require credentials; check before touching upstream.
    if dataset == "imerg":
        _require_credentials(
            auth_store.has_earthdata_auth(), "imerg", "NASA Earthdata"
        )
        try:
            series = fetch_imerg_monthly(
                lat=payload.lat,
                lon=payload.lon,
                start_year=sy,
                start_month=sm,
                end_year=ey,
                end_month=em,
                area_mean=payload.area_mean,
                bbox=tuple(payload.bbox) if payload.bbox else None,
            )
        except GriddedUnavailable as exc:
            return GriddedSeriesResponse(
                status="unavailable",
                message=str(exc),
                series=None,
            )
        except GriddedUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return GriddedSeriesResponse(
            status="available",
            message=(
                f"Retrieved {series.valid_count} valid month(s) of IMERG Final "
                f"({series.missing_count} missing) for {payload.start_date}.."
                f"{payload.end_date}."
            ),
            series=series.to_dict(),
        )
    if dataset == "era5-land":
        _require_credentials(
            bool(auth_store.get_cds_credentials()),
            "era5-land",
            "Copernicus CDS API key",
        )
        try:
            series = fetch_era5_land_monthly(
                lat=payload.lat,
                lon=payload.lon,
                start_year=sy,
                start_month=sm,
                end_year=ey,
                end_month=em,
                area_mean=payload.area_mean,
                bbox=tuple(payload.bbox) if payload.bbox else None,
            )
        except GriddedUnavailable as exc:
            return GriddedSeriesResponse(
                status="unavailable",
                message=str(exc),
                series=None,
            )
        except GriddedUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return GriddedSeriesResponse(
            status="available",
            message=(
                f"Retrieved {series.valid_count} valid month(s) of ERA5-Land "
                f"({series.missing_count} missing) for {payload.start_date}.."
                f"{payload.end_date}."
            ),
            series=series.to_dict(),
        )
    if dataset == "smap":
        _require_credentials(
            auth_store.has_earthdata_auth(), "smap", "NASA Earthdata"
        )
        smap_var = "sm_surface" if payload.variable == "sm_surface" else "sm_rootzone"
        try:
            series = fetch_smap_monthly(
                lat=payload.lat,
                lon=payload.lon,
                start_year=sy,
                start_month=sm,
                end_year=ey,
                end_month=em,
                variable=smap_var,
                area_mean=payload.area_mean,
                bbox=tuple(payload.bbox) if payload.bbox else None,
            )
        except GriddedUnavailable as exc:
            return GriddedSeriesResponse(
                status="unavailable",
                message=str(exc),
                series=None,
            )
        except GriddedUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return GriddedSeriesResponse(
            status="available",
            message=(
                f"Retrieved {series.valid_count} valid month(s) of SMAP L4 "
                f"({series.missing_count} missing) for {payload.start_date}.."
                f"{payload.end_date}."
            ),
            series=series.to_dict(),
        )
    if dataset == "modis-lst-night":
        _require_credentials(
            auth_store.has_earthdata_auth(), "modis-lst-night", "NASA Earthdata"
        )
        try:
            series = fetch_lst_night_monthly(
                lat=payload.lat,
                lon=payload.lon,
                start_year=sy,
                start_month=sm,
                end_year=ey,
                end_month=em,
                area_mean=payload.area_mean,
                bbox=tuple(payload.bbox) if payload.bbox else None,
            )
        except GriddedUnavailable as exc:
            return GriddedSeriesResponse(
                status="unavailable",
                message=str(exc),
                series=None,
            )
        except GriddedUpstreamError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return GriddedSeriesResponse(
            status="available",
            message=(
                f"Retrieved {series.valid_count} valid month(s) of MODIS LST "
                f"({series.missing_count} missing) for {payload.start_date}.."
                f"{payload.end_date}."
            ),
            series=series.to_dict(),
        )

    raise HTTPException(status_code=400, detail=f"Unknown dataset '{dataset}'.")
