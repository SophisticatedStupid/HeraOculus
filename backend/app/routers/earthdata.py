"""Earthdata, AppEEARS, Vertical Sounding Profiles, Trace Gases & NetCDF4/HDF5 routes."""

from __future__ import annotations

from typing import Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from ..schemas import (
    AppeearsPointRequest,
    EarthdataGranuleRequest,
    TraceGasRequest,
    VerticalProfileRequest,
)
from ..security import LIMIT_HEAVY, LIMIT_UPSTREAM, limiter, require_api_key
from ..services.earthdata_service import (
    extract_netcdf_subset,
    get_trace_gas_analytics,
    get_vertical_pressure_profile,
    inspect_netcdf_file,
    proxy_appeears_point_task,
    search_earthdata_granules,
)
from .utils import (
    cleanup_temp_file,
    read_checked_upload,
    run_heavy_task,
    validate_upload_signature,
)

router = APIRouter(
    prefix="/api/v1/earthdata",
    tags=["Earthdata & NetCDF4"],
    dependencies=[Depends(require_api_key)],
)

# Processing timeout for NetCDF/HDF5 uploads (seconds).
NETCDF_PROCESS_TIMEOUT = 120.0


@router.post("/granules")
@limiter.limit(LIMIT_UPSTREAM)
def search_granules(request: Request, payload: EarthdataGranuleRequest) -> dict:
    return search_earthdata_granules(
        short_name=payload.short_name,
        bbox=payload.bbox,
        start_date=payload.start_date,
        end_date=payload.end_date,
        max_results=payload.max_results,
    )


@router.post("/appeears-point")
@limiter.limit(LIMIT_UPSTREAM)
def submit_appeears_point(request: Request, payload: AppeearsPointRequest) -> dict:
    return proxy_appeears_point_task(
        product=payload.product,
        layer=payload.layer,
        lat=payload.lat,
        lon=payload.lon,
        start_date=payload.start_date,
        end_date=payload.end_date,
        task_name=payload.task_name,
    )


@router.post("/vertical-profile")
@limiter.limit(LIMIT_UPSTREAM)
def vertical_profile(request: Request, payload: VerticalProfileRequest) -> dict:
    return get_vertical_pressure_profile(
        lat=payload.lat,
        lon=payload.lon,
        start_year=payload.start_year,
        end_year=payload.end_year,
        product=payload.product,
    )


@router.post("/trace-gases")
@limiter.limit(LIMIT_UPSTREAM)
def trace_gases(request: Request, payload: TraceGasRequest) -> dict:
    return get_trace_gas_analytics(
        gas=payload.gas,
        lat=payload.lat,
        lon=payload.lon,
        region_label=payload.region_label or f"({payload.lat:.1f}, {payload.lon:.1f})",
        start_year=payload.start_year,
        end_year=payload.end_year,
    )


@router.post("/netcdf/inspect")
@limiter.limit(LIMIT_HEAVY)
async def inspect_netcdf(request: Request, file: UploadFile = File(...)) -> dict:
    path, filename = await read_checked_upload(file)
    try:
        validate_upload_signature(path, "netcdf_hdf5")
        return await run_heavy_task(
            inspect_netcdf_file,
            (path, filename),
            timeout=NETCDF_PROCESS_TIMEOUT,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        cleanup_temp_file(path)


@router.post("/netcdf/extract")
@limiter.limit(LIMIT_HEAVY)
async def extract_netcdf(
    request: Request,
    file: UploadFile = File(...),
    variable: Optional[str] = Form(default=None),
    target_lat: Optional[float] = Form(default=None),
    target_lon: Optional[float] = Form(default=None),
    spatial_mean: bool = Form(default=False),
) -> dict:
    path, filename = await read_checked_upload(file)
    try:
        validate_upload_signature(path, "netcdf_hdf5")
        return await run_heavy_task(
            extract_netcdf_subset,
            (path, filename),
            kwargs={
                "variable": variable,
                "target_lat": target_lat,
                "target_lon": target_lon,
                "spatial_mean": spatial_mean,
            },
            timeout=NETCDF_PROCESS_TIMEOUT,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        cleanup_temp_file(path)
