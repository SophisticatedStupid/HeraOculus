"""SAR Change Detection, DEM Differencing (DoD), LULC Transitions,
NASA ASF, and Raster Interpolation & Gap-Filling routes."""

from __future__ import annotations

import os
import tempfile
import uuid
from typing import Literal, Optional

import numpy as np
import rasterio
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from rasterio.transform import Affine

from ..security import LIMIT_HEAVY, LIMIT_UPSTREAM, limiter, require_api_key

from ..schemas import (
    AsfSearchRequest,
    CompatibleMethodsResponse,
    DemDiffPresetRequest,
    ExportRequest,
    InterpolateRequest,
    InterpolateResponse,
    LulcPresetRequest,
    RasterInspectRequest,
    RasterInspectResponse,
    SarChangePresetRequest,
    ValidateRequest,
    ValidateResponse,
)
from ..services.interpolation_provenance_service import (
    build_provenance_mask,
    compute_quality_raster,
    save_provenance_geotiff,
)
from ..services.interpolation_validation_service import (
    get_compatible_methods,
    validate_interpolation,
)
from ..services.raster_interpolation_service import (
    INTERPOLATION_METHODS,
    InterpolationResult,
    run_interpolation,
    run_temporal_interpolation,
    TemporalInterpolationResult,
)
from ..services.raster_inspection_service import (
    RasterInspectionResult,
    inspect_raster_from_file,
)
from ..services.raster.flood import map_flood
from ..services.raster_service import (
    compute_dem_differencing,
    compute_dem_differencing_from_paths,
    compute_lulc_from_paths,
    compute_lulc_transitions,
    compute_sar_change_detection,
    compute_sar_change_from_paths,
    search_asf_sar_granules,
)
from .utils import (
    cleanup_temp_file,
    read_checked_upload,
    run_heavy_task,
    validate_upload_signature,
)

router = APIRouter(
    prefix="/api/v1/rasters",
    tags=["SAR, DEM & LULC Rasters"],
    dependencies=[Depends(require_api_key)],
)

# Processing timeout for raster uploads (seconds).  Prevents a single large
# upload from monopolizing worker threads indefinitely.
RASTER_PROCESS_TIMEOUT = 120.0

# ---------------------------------------------------------------------------
# Export directory security
# ---------------------------------------------------------------------------
# All generated export artifacts live in a dedicated subdirectory of the
# system temp directory.  Using a dedicated directory (rather than the shared
# temp root) keeps exports isolated from other temp files and lets us verify
# that every resolved output path stays inside it, defeating path traversal.
EXPORT_DIR = os.path.join(tempfile.gettempdir(), "heraoculus_exports")


def _ensure_export_dir() -> str:
    """Create and return the dedicated export directory."""
    os.makedirs(EXPORT_DIR, exist_ok=True)
    return EXPORT_DIR


def _safe_export_path(stored_name: str) -> str:
    """Return a resolved export path guaranteed to stay inside EXPORT_DIR.

    ``stored_name`` is always server-generated (a UUID), but we verify the
    resolved path anyway as defense-in-depth: even if a future caller passes a
    client-controlled name, path traversal cannot escape the export directory.
    """
    export_dir = os.path.realpath(_ensure_export_dir())
    output_path = os.path.realpath(os.path.join(export_dir, stored_name))
    inside = (
        output_path == export_dir
        or output_path.startswith(export_dir + os.sep)
    )
    if not inside:
        raise HTTPException(
            status_code=400, detail="Unsafe export path requested."
        )
    return output_path


# ---------------------------------------------------------------------------
# Raster Inspection
# ---------------------------------------------------------------------------

@router.post("/inspect")
@limiter.limit(LIMIT_HEAVY)
async def inspect_raster(
    request: Request,
    file: UploadFile = File(...),
    band_index: int = Form(default=1, ge=1),
    user_confirmed_type: Optional[str] = Form(default=None),
) -> dict:
    """Inspect an uploaded raster for NoData and missing-data diagnostics.

    Returns dimensions, CRS, transform, valid/missing counts, per-band stats,
    connected missing-region analysis, and distance-to-valid statistics.
    """
    path, _name = await read_checked_upload(file)
    try:
        validate_upload_signature(path, "geotiff")
        result: RasterInspectionResult = await run_heavy_task(
            inspect_raster_from_file,
            kwargs={
                "file_path": path,
                "band_index": band_index,
                "user_confirmed_type": user_confirmed_type if user_confirmed_type else None,
            },
            timeout=RASTER_PROCESS_TIMEOUT,
        )
        return _inspection_result_to_dict(result)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to inspect raster: {exc}") from exc
    finally:
        cleanup_temp_file(path)


def _inspection_result_to_dict(result: RasterInspectionResult) -> dict:
    return {
        "width": result.width,
        "height": result.height,
        "bands": result.bands,
        "crs": result.crs,
        "transform": result.transform,
        "pixel_size_x": result.pixel_size_x,
        "pixel_size_y": result.pixel_size_y,
        "extent": result.extent,
        "data_type": result.data_type,
        "nodata_value": result.nodata_value,
        "has_alpha_band": result.has_alpha_band,
        "band_index": result.band_index,
        "valid_pixel_count": result.valid_pixel_count,
        "missing_pixel_count": result.missing_pixel_count,
        "missing_percentage": result.missing_percentage,
        "valid_percentage": result.valid_percentage,
        "band_stats": result.band_stats,
        "raster_type": result.raster_type,
        "missing_region_count": result.missing_region_count,
        "missing_region_stats": [
            {
                "id": s.id,
                "pixel_count": s.pixel_count,
                "area_map_units": s.area_map_units,
                "bbox": s.bbox,
                "centroid": s.centroid,
                "is_edge": s.is_edge,
                "surrounded_by_valid": s.surrounded_by_valid,
                "min_distance_to_valid": s.min_distance_to_valid,
                "mean_distance_to_valid": s.mean_distance_to_valid,
            }
            for s in result.missing_region_stats
        ],
        "largest_missing_region_pixels": result.largest_missing_region_pixels,
        "average_missing_region_size": result.average_missing_region_size,
        "missing_region_size_distribution": result.missing_region_size_distribution,
        "isolated_missing_pixels": result.isolated_missing_pixels,
        "edge_gaps": result.edge_gaps,
        "interior_gaps": result.interior_gaps,
        "distance_to_valid_stats": result.distance_to_valid_stats,
        "missing_spatial_distribution": result.missing_spatial_distribution,
        "processing_duration_ms": result.processing_duration_ms,
        "inspected_at": result.inspected_at,
    }


# ---------------------------------------------------------------------------
# Compatible Methods
# ---------------------------------------------------------------------------

@router.get("/interpolate/compatible-methods")
@limiter.limit(LIMIT_HEAVY)
def compatible_methods(
    request: Request,
    raster_type: str = "continuous",
) -> CompatibleMethodsResponse:
    """Return interpolation methods compatible with a given raster type."""
    methods = get_compatible_methods(raster_type)
    return CompatibleMethodsResponse(raster_type=raster_type, methods=methods)


# ---------------------------------------------------------------------------
# Interpolation
# ---------------------------------------------------------------------------

@router.post("/interpolate")
@limiter.limit(LIMIT_HEAVY)
def interpolate_raster(request: Request, payload: InterpolateRequest) -> dict:
    """Interpolate missing values in a raster band.

    Accepts a 2D array as nested lists with metadata (transform, CRS, nodata).
    Returns reconstructed array, provenance mask, quality raster, and statistics.
    """
    import numpy as np

    try:
        array = np.array(payload.data, dtype=float)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid `data` array: {exc}") from exc

    is_temporal = payload.method.startswith("temporal_")

    if is_temporal:
        if array.ndim != 3:
            raise HTTPException(
                status_code=400,
                detail=f"Temporal interpolation requires a 3D cube (T, H, W), got {array.ndim}D.",
            )
    else:
        if array.ndim != 2:
            raise HTTPException(
                status_code=400,
                detail=f"Spatial interpolation requires a 2D array, got {array.ndim}D.",
            )

    try:
        if is_temporal:
            if payload.times is None:
                raise ValueError("`times` is required for temporal interpolation methods.")
            times = np.array(payload.times, dtype=float)
            result: TemporalInterpolationResult = run_temporal_interpolation(
                cube=array,
                method=payload.method,
                times=times,
                max_gap_steps=payload.max_gap_steps,
                allow_extrapolation=payload.allow_extrapolation,
                band_index=payload.band_index,
            )
            return _temporal_result_to_dict(result)
        else:
            result: InterpolationResult = run_interpolation(
                array=array,
                method=payload.method,
                band_index=payload.band_index,
                raster_type=payload.raster_type,
                max_distance_pixels=payload.max_distance_pixels,
                geographic_crs=payload.geographic_crs,
                pixel_size_x=payload.pixel_size_x,
                pixel_size_y=payload.pixel_size_y,
                neighborhood=payload.neighborhood,
                edge_handling=payload.edge_handling,
                clip_to_observed_range=payload.clip_to_observed_range,
                window_size=payload.window_size,
                min_valid_neighbors=payload.min_valid_neighbors,
                neighborhood_shape=payload.neighborhood_shape,
                power=payload.power,
                search_radius_pixels=payload.search_radius_pixels,
                max_neighbors=payload.max_neighbors,
                min_neighbors=payload.min_neighbors,
                variogram_model=payload.variogram_model,
                variogram_nugget=payload.variogram_nugget,
                variogram_sill=payload.variogram_sill,
                variogram_range=payload.variogram_range,
            )
            return _interpolation_result_to_dict(result)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Interpolation failed: {exc}") from exc


# ---------------------------------------------------------------------------
# Export endpoint
# ---------------------------------------------------------------------------

@router.post("/interpolate/export")
@limiter.limit(LIMIT_HEAVY)
def export_interpolation(
    request: Request,
    payload: ExportRequest,
    background_tasks: BackgroundTasks,
):
    """Export reconstructed raster as a downloadable GeoTIFF.

    Writes a real GeoTIFF (reconstructed values + provenance band +
    optional quality band), preserves CRS/geotransform/dimensions/nodata,
    and streams it back as an HTTP download.  The generated file lives in a
    server-generated path inside a dedicated export directory (never exposed
    to the client) and is removed after the response is sent.

    Band layout (full export):
      Band 1: Reconstructed values (NaN -> nodata)
      Band 2: Provenance class (integer: 1=observed, 2=interpolated, 3=nodata, 4=excluded)
      Band 3: Quality score (0-1, NaN -> nodata) when available/requested
    """
    # Server-generated stored filename: never trust or echo the client path.
    stored_name = f"heraoculus_export_{uuid.uuid4().hex}.tif"
    output_path = _safe_export_path(stored_name)

    # Convert transform dict to Affine
    affine_transform = None
    if payload.transform:
        try:
            affine_transform = Affine(
                payload.transform["a"], payload.transform["b"], payload.transform["c"],
                payload.transform["d"], payload.transform["e"], payload.transform["f"],
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=400, detail=f"Invalid transform: {exc}"
            ) from exc

    quality_raster = None
    if payload.include_quality_band and payload.quality_mask is not None:
        try:
            quality_raster = np.array(payload.quality_mask, dtype=float)
        except Exception:
            quality_raster = None

    if payload.export_type == "full" and payload.reconstructed_array is None:
        raise HTTPException(
            status_code=400,
            detail="`reconstructed_array` is required for a 'full' export.",
        )

    try:
        if payload.export_type == "provenance":
            _write_standalone_provenance_geotiff(
                output_path=output_path,
                provenance_mask=payload.provenance_mask,
                crs=payload.crs,
                transform=affine_transform,
                nodata=payload.nodata,
            )
            band_count = 1
        else:
            save_provenance_geotiff(
                output_path=output_path,
                reconstructed_array=np.array(payload.reconstructed_array, dtype=float),
                provenance_mask=np.array(payload.provenance_mask, dtype=object),
                quality_raster=quality_raster,
                crs=payload.crs,
                transform=affine_transform,
                nodata=payload.nodata,
                input_metadata={},
                processing_metadata={"method": payload.method, "export": True},
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Export failed: {exc}") from exc

    download_name = _safe_download_filename(payload.output_filename)
    background_tasks.add_task(cleanup_temp_file, output_path)
    return FileResponse(
        path=output_path,
        media_type="image/tiff",
        filename=download_name,
        background=background_tasks,
    )


def _safe_download_filename(filename: Optional[str]) -> str:
    """Return a safe download (Content-Disposition) filename.

    The client-supplied ``output_filename`` is used *only* for the
    ``Content-Disposition`` download name, never as a filesystem path.  Path
    separators and ``..`` traversal components are rejected outright (HTTP 400)
    rather than silently rewritten, so callers cannot confuse the download
    name with a server path.  A ``.tif`` extension is ensured.

    The actual stored file always uses a server-generated UUID name inside the
    dedicated export directory, so no server path is ever exposed to the client
    and arbitrary filesystem overwrites are impossible.
    """
    default = "heraoculus_export.tif"
    if not filename:
        return default
    name = str(filename).strip()
    if not name:
        return default
    # Reject any path separator or traversal component.
    if "/" in name or "\\" in name or ".." in name.split("/") or ".." in name.split("\\"):
        raise HTTPException(
            status_code=400,
            detail="Unsafe export filename: path separators and '..' are not allowed.",
        )
    # Reduce to basename for the download label.
    name = os.path.basename(name).strip()
    if not name or name in (".", ".."):
        return default
    if not name.lower().endswith((".tif", ".tiff")):
        name += ".tif"
    return name or default


def _write_standalone_provenance_geotiff(
    *,
    output_path: str,
    provenance_mask: list[list[str]],
    crs: Optional[str],
    transform,
    nodata: float = -9999.0,
) -> None:
    """Write a standalone provenance-mask GeoTIFF (1 band, codes 1/2/3/4)."""
    import numpy as np

    prov_encoding = {"observed": 1, "interpolated": 2, "nodata": 3, "excluded": 4}
    arr = np.asarray(provenance_mask, dtype=object)
    if arr.ndim != 2:
        raise ValueError("provenance_mask must be a 2D array")
    h, w = arr.shape
    band = np.full((h, w), 3, dtype=np.float32)  # default = nodata
    for cls, code in prov_encoding.items():
        band[arr == cls] = code

    profile = {
        "driver": "GTiff",
        "height": h,
        "width": w,
        "count": 1,
        "dtype": "float32",
        "crs": crs,
        "transform": transform,
        "nodata": nodata,
        "compress": "lzw",
    }

    fd, tmp_path = tempfile.mkstemp(
        suffix=".tif", dir=os.path.dirname(output_path) or "."
    )
    os.close(fd)
    try:
        with rasterio.open(tmp_path, "w", **profile) as dst:
            dst.write(band, 1)
            dst.set_band_description(1, "provenance_mask")
            dst.update_tags(
                SOURCE="HeraOculus Raster Interpolation Laboratory",
                PROVENANCE_ENCODING=str(prov_encoding),
            )
        os.replace(tmp_path, output_path)
    except Exception:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise


# ---------------------------------------------------------------------------
# Existing helper functions
# ---------------------------------------------------------------------------


def _array_from_payload(payload: InterpolateRequest) -> np.ndarray:
    """Extract the 2D array from the request payload.

    The frontend sends the array as `data` field (nested lists).
    """
    import numpy as np
    if payload.data is None:
        raise ValueError("`data` (2D array as nested lists) is required.")
    arr = np.array(payload.data, dtype=float)
    if arr.ndim != 2:
        raise ValueError(f"`data` must be a 2D array, got {arr.ndim}D.")
    return arr


def _interpolation_result_to_dict(result: InterpolationResult) -> dict:
    import numpy as np

    def to_list(arr: Optional[np.ndarray]) -> Optional[list]:
        if arr is None:
            return None
        out = np.asarray(arr, dtype=object)
        result_list = []
        for row in out:
            result_row = []
            for v in row:
                if isinstance(v, float) and (np.isnan(v) if isinstance(v, float) else False):
                    result_row.append(None)
                elif isinstance(v, np.floating) and np.isnan(v):
                    result_row.append(None)
                else:
                    result_row.append(v.item() if hasattr(v, 'item') else v)
            result_list.append(result_row)
        return result_list

    return {
        "method": result.method,
        "band_index": result.band_index,
        "raster_type": result.raster_type,
        "config": result.config,
        "observed_pixel_count": result.observed_pixel_count,
        "interpolated_pixel_count": result.interpolated_pixel_count,
        "remaining_nodata_count": result.remaining_nodata_count,
        "excluded_pixel_count": result.excluded_pixel_count,
        "processing_duration_ms": result.processing_duration_ms,
        "provenance_mask": to_list(result.provenance_mask),
        "reconstructed": to_list(result.reconstructed),
        "quality_mask": to_list(result.quality_mask),
        "distance_to_observation": to_list(result.distance_to_observation),
        "kriging_variance": (
            to_list(result.quality_mask)
            if result.method == "ordinary_kriging"
            else None
        ),  # quality_mask IS kriging variance for kriging
        "variogram_fit": result.config.get("variogram_fit"),
    }


def _temporal_result_to_dict(result: TemporalInterpolationResult) -> dict:
    import numpy as np

    def to_list(arr: Optional[np.ndarray]) -> Optional[list]:
        if arr is None:
            return None
        if arr.ndim == 3:
            return [[[None if (isinstance(v, (float, np.floating)) and np.isnan(v)) else v.item() if hasattr(v, 'item') else v for v in row] for row in slice_2d] for slice_2d in arr]
        out = np.asarray(arr, dtype=object)
        result_list = []
        for row in out:
            result_row = []
            for v in row:
                if isinstance(v, float) and np.isnan(v):
                    result_row.append(None)
                elif isinstance(v, np.floating) and np.isnan(v):
                    result_row.append(None)
                else:
                    result_row.append(v.item() if hasattr(v, 'item') else v)
            result_list.append(result_row)
        return result_list

    return {
        "method": result.method,
        "band_index": 1,
        "raster_type": "temporal",
        "config": result.config,
        "observed_pixel_count": result.valid_observation_count,
        "interpolated_pixel_count": result.interpolated_count,
        "remaining_nodata_count": result.remaining_nodata_count,
        "excluded_pixel_count": result.excluded_count,
        "processing_duration_ms": result.processing_duration_ms,
        "provenance_mask": to_list(result.provenance_cube),
        "reconstructed": to_list(result.reconstructed_cube),
        "quality_mask": None,
        "distance_to_observation": None,
        "kriging_variance": None,
        "variogram_fit": None,
        "extrapolated_pixels": result.extrapolated_pixels,
    }


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

@router.post("/interpolate/validate")
@limiter.limit(LIMIT_HEAVY)
def validate_interpolation_endpoint(
    request: Request, payload: ValidateRequest
) -> dict:
    """Cross-validate an interpolation method using withheld observations.

    Runs random holdout or spatial block validation and returns error metrics
    (MAE, RMSE, bias, R² when appropriate) plus per-pixel residuals.
    """
    import numpy as np

    array = np.array(payload.data, dtype=float)
    if array.ndim != 2:
        raise HTTPException(status_code=400, detail="`data` must be a 2D array.")

    try:
        result = validate_interpolation(
            array=array,
            method=payload.method,
            raster_type=payload.raster_type,
            validation_strategy=payload.validation_strategy,
            sample_fraction=payload.sample_fraction,
            n_blocks=payload.n_blocks,
            block_index=payload.block_index,
            seed=payload.seed,
            max_distance_pixels=payload.max_distance_pixels,
            neighborhood=payload.neighborhood,
            edge_handling=payload.edge_handling,
            clip_to_observed_range=payload.clip_to_observed_range,
            window_size=payload.window_size,
            min_valid_neighbors=payload.min_valid_neighbors,
            neighborhood_shape=payload.neighborhood_shape,
            power=payload.power,
            search_radius_pixels=payload.search_radius_pixels,
            max_neighbors=payload.max_neighbors,
            min_neighbors=payload.min_neighbors,
            variogram_model=payload.variogram_model,
            variogram_nugget=payload.variogram_nugget,
            variogram_sill=payload.variogram_sill,
            variogram_range=payload.variogram_range,
        )
        return _validation_result_to_dict(result)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Validation failed: {exc}") from exc


def _validation_result_to_dict(result) -> dict:
    return {
        "method": result.method,
        "config": result.config,
        "validation_strategy": result.validation_strategy,
        "validation_sample_count": result.validation_sample_count,
        "n_excluded_from_validation": result.n_excluded_from_validation,
        "mae": result.mae,
        "rmse": result.rmse,
        "bias": result.bias,
        "median_absolute_error": result.median_absolute_error,
        "mape": result.mape,
        "r_squared": result.r_squared,
        "reconstruction_percentage": result.reconstruction_percentage,
        "remaining_nodata_percentage": result.remaining_nodata_percentage,
        "excluded_percentage": result.excluded_percentage,
        "processing_duration_ms": result.processing_duration_ms,
        "warnings": result.warnings,
        "limitations": result.limitations,
        "validation_predicted": result.validation_predicted,
        "validation_observed": result.validation_observed,
        "validation_residuals": result.validation_residuals,
        "validation_coords": result.validation_coords,
    }


# ---------------------------------------------------------------------------
# Existing routes continue below (unchanged)
# ---------------------------------------------------------------------------

@router.post("/dem-diff")
@limiter.limit(LIMIT_HEAVY)
def dem_diff_preset(request: Request, payload: DemDiffPresetRequest) -> dict:
    return compute_dem_differencing(
        scenario=payload.scenario,
        lod_threshold_m=payload.lod_threshold_m,
        pixel_size_m=payload.pixel_size_m,
    )


@router.post("/dem-diff/upload")
@limiter.limit(LIMIT_HEAVY)
async def dem_diff_upload(
    request: Request,
    before_file: UploadFile = File(...),
    after_file: UploadFile = File(...),
    lod_threshold_m: float = Form(default=0.75),
    pixel_grid_only: bool = Form(default=False),
) -> dict:
    b1_path: Optional[str] = None
    b2_path: Optional[str] = None
    try:
        b1_path, n1 = await read_checked_upload(before_file)
        b2_path, n2 = await read_checked_upload(after_file)
        validate_upload_signature(b1_path, "geotiff")
        validate_upload_signature(b2_path, "geotiff")
        return await run_heavy_task(
            compute_dem_differencing_from_paths,
            (b1_path, n1, b2_path, n2),
            kwargs={
                "lod_threshold_m": lod_threshold_m,
                "pixel_grid_only": pixel_grid_only,
            },
            timeout=RASTER_PROCESS_TIMEOUT,
        )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to compute DEM DoD: {exc}") from exc
    finally:
        cleanup_temp_file(b1_path)
        cleanup_temp_file(b2_path)


@router.post("/sar-change")
@limiter.limit(LIMIT_HEAVY)
def sar_change_preset(request: Request, payload: SarChangePresetRequest) -> dict:
    return compute_sar_change_detection(
        scenario=payload.scenario,
        speckle_filter=payload.speckle_filter,
        window_size=payload.window_size,
        threshold_db=payload.threshold_db,
        threshold_mode=payload.threshold_mode,
        pixel_size_m=payload.pixel_size_m,
    )


@router.post("/sar-change/upload")
@limiter.limit(LIMIT_HEAVY)
async def sar_change_upload(
    request: Request,
    before_file: UploadFile = File(...),
    after_file: UploadFile = File(...),
    speckle_filter: str = Form(default="lee"),
    window_size: int = Form(default=5),
    threshold_db: float = Form(default=3.0),
    threshold_mode: str = Form(default="fixed"),
    pixel_grid_only: bool = Form(default=False),
    input_units: Literal["auto", "linear", "db"] = Form(default="auto"),
) -> dict:
    b1_path: Optional[str] = None
    b2_path: Optional[str] = None
    filt = speckle_filter if speckle_filter in {"none", "lee", "mean"} else "lee"
    mode = threshold_mode if threshold_mode in {"fixed", "otsu"} else "fixed"
    try:
        b1_path, n1 = await read_checked_upload(before_file)
        b2_path, n2 = await read_checked_upload(after_file)
        validate_upload_signature(b1_path, "geotiff")
        validate_upload_signature(b2_path, "geotiff")
        return await run_heavy_task(
            compute_sar_change_from_paths,
            (b1_path, n1, b2_path, n2),
            kwargs={
                "speckle_filter": filt,
                "window_size": window_size,
                "threshold_db": threshold_db,
                "threshold_mode": mode,
                "pixel_grid_only": pixel_grid_only,
                "input_units": input_units,
            },
            timeout=RASTER_PROCESS_TIMEOUT,
        )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to compute SAR change: {exc}") from exc
    finally:
        cleanup_temp_file(b1_path)
        cleanup_temp_file(b2_path)


@router.post("/flood")
@limiter.limit(LIMIT_HEAVY)
async def flood_map(
    request: Request,
    before_file: UploadFile = File(...),
    during_file: UploadFile = File(...),
    polarization: Literal["vh", "vv"] = Form(default="vh"),
    boundary_db: Optional[float] = Form(default=None, ge=-35, le=-5),
    input_units: Literal["auto", "linear", "db"] = Form(default="auto"),
) -> dict:
    """New flood and permanent water from a dry-season and a flood image."""
    paths: list[Optional[str]] = [None, None]
    try:
        for i, file in enumerate((before_file, during_file)):
            paths[i], _ = await read_checked_upload(file)
            validate_upload_signature(paths[i], "geotiff")
        return await run_heavy_task(
            map_flood, (paths[0], paths[1]),
            kwargs={"polarization": polarization, "boundary_db": boundary_db, "input_units": input_units},
            timeout=RASTER_PROCESS_TIMEOUT,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except rasterio.errors.RasterioError as exc:
        raise HTTPException(status_code=400, detail="One of the images could not be read as a GeoTIFF.") from exc
    finally:
        for path in paths:
            cleanup_temp_file(path)


@router.post("/asf-search")
@limiter.limit(LIMIT_UPSTREAM)
def asf_sar_search(request: Request, payload: AsfSearchRequest) -> dict:
    return search_asf_sar_granules(
        lat=payload.lat,
        lon=payload.lon,
        radius_deg=payload.radius_deg,
        platform=payload.platform,
        start_date=payload.start_date,
        end_date=payload.end_date,
        max_results=payload.max_results,
    )


@router.post("/lulc-transitions")
@limiter.limit(LIMIT_HEAVY)
def lulc_preset(request: Request, payload: LulcPresetRequest) -> dict:
    return compute_lulc_transitions(scenario=payload.scenario)


@router.post("/lulc-transitions/upload")
@limiter.limit(LIMIT_HEAVY)
async def lulc_upload(
    request: Request,
    before_file: UploadFile = File(...),
    after_file: UploadFile = File(...),
    pixel_grid_only: bool = Form(default=False),
) -> dict:
    b1_path: Optional[str] = None
    b2_path: Optional[str] = None
    try:
        b1_path, n1 = await read_checked_upload(before_file)
        b2_path, n2 = await read_checked_upload(after_file)
        validate_upload_signature(b1_path, "geotiff")
        validate_upload_signature(b2_path, "geotiff")
        return await run_heavy_task(
            compute_lulc_from_paths,
            (b1_path, n1, b2_path, n2),
            kwargs={"pixel_grid_only": pixel_grid_only},
            timeout=RASTER_PROCESS_TIMEOUT,
        )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to compute LULC matrix: {exc}") from exc
    finally:
        cleanup_temp_file(b1_path)
        cleanup_temp_file(b2_path)
