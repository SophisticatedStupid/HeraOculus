"""New flood between two dates from calibrated radar backscatter (Sentinel-1 type, C band).

Smooth water reflects the radar away and looks dark. A pixel is new flood when
it is darker than the water boundary in the second scene, was brighter in the
first, and darkened by at least 3 dB. Pixels dark in both scenes are permanent
water. Averaging away the speckle blurs edges, so water is drawn about one pixel
too small all round.

The boundary is a fixed value for each polarization, chosen on the validation
split of Sen1Floods11 (Bonafilia et al. 2020), 89 hand-labelled scenes from many
countries. On those scenes it did better than Otsu's threshold of each scene and
than a boundary found from tiles with two brightness groups, which often locked
on to fields and forest instead of water. Its error on the test split, never
used for that choice, is in docs/validation-flood.md.
"""

from __future__ import annotations

import base64
import io
from typing import Literal, Optional

import numpy as np
import rasterio
from affine import Affine
from PIL import Image
from rasterio.warp import Resampling, calculate_default_transform, reproject, transform_bounds
from scipy.ndimage import label as connected

from .base import _align_second_raster, _compute_pixel_areas, _determine_area_kind, _pixel_area_metadata, _read_raster_file
from .sar import SarUnits, _mean_speckle_filter, _resolve_sar_units

Polarization = Literal["vh", "vv"]

WATER_DB = {"vh": -22.0, "vv": -15.0}
MIN_DROP_DB = 3.0
WINDOW = 5
MIN_PATCH_PIXELS = 16
MAX_PIXELS = 12_000_000
MAX_PICTURE = 1200
MAX_TIFF_BYTES = 2_000_000

LAND, FLOOD, PERMANENT, NO_DATA = 0, 1, 2, 255
COLOURS = {FLOOD: (57, 135, 229, 215), PERMANENT: (144, 133, 233, 215)}


def _without_specks(mask: np.ndarray) -> np.ndarray:
    """Drops patches too small to tell from speckle."""
    parts, _ = connected(mask)
    keep = np.bincount(parts.ravel()) >= MIN_PATCH_PIXELS
    keep[0] = False
    return keep[parts]


def smooth_db(power: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Speckle averaged in power, where it averages out, then in decibels; NaN without data."""
    with np.errstate(invalid="ignore"):
        return 10 * np.log10(np.maximum(_mean_speckle_filter(np.where(valid, power, 0.0), WINDOW, valid=valid), 1e-6))


def water_mask(db: np.ndarray, boundary: float) -> np.ndarray:
    return _without_specks(np.nan_to_num(db, nan=np.inf) < boundary)


def classify(before_db: np.ndarray, during_db: np.ndarray, boundary: float) -> np.ndarray:
    valid = np.isfinite(before_db) & np.isfinite(during_db)
    before, during = np.where(valid, before_db, 0.0), np.where(valid, during_db, 0.0)
    flood = _without_specks(valid & (during < boundary) & (before >= boundary) & (before - during >= MIN_DROP_DB))
    permanent = _without_specks(valid & (during < boundary) & (before < boundary))
    out = np.full(valid.shape, LAND, np.uint8)
    out[permanent], out[flood], out[~valid] = PERMANENT, FLOOD, NO_DATA
    return out


def _picture(classes: np.ndarray, transform, crs) -> tuple[str, Optional[list[list[float]]]]:
    """PNG for a web map with its south-west and north-east corners, or the plain grid when it has no map position."""
    bounds = None
    if crs is not None and transform is not None:
        height, width = classes.shape
        edges = rasterio.transform.array_bounds(height, width, transform)
        to, w, h = calculate_default_transform(crs, "EPSG:3857", width, height, *edges)
        shrink = max(1.0, max(w, h) / MAX_PICTURE)
        w, h = max(1, int(w / shrink)), max(1, int(h / shrink))
        to = Affine(to.a * shrink, to.b, to.c, to.d, to.e * shrink, to.f)
        warped = np.full((h, w), NO_DATA, np.uint8)
        reproject(classes, warped, src_transform=transform, src_crs=crs, dst_transform=to, dst_crs="EPSG:3857",
                  src_nodata=NO_DATA, dst_nodata=NO_DATA, resampling=Resampling.nearest)
        west, south, east, north = transform_bounds("EPSG:3857", "EPSG:4326", *rasterio.transform.array_bounds(h, w, to))
        classes, bounds = warped, [[south, west], [north, east]]
    else:
        step = max(1, max(classes.shape) // MAX_PICTURE)
        classes = classes[::step, ::step]
    rgba = np.zeros((*classes.shape, 4), np.uint8)
    for value, colour in COLOURS.items():
        rgba[classes == value] = colour
    buffer = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buffer, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"), bounds


def _geotiff(classes: np.ndarray, transform, crs) -> Optional[str]:
    if crs is None or transform is None:
        return None
    with rasterio.MemoryFile() as memory:
        with memory.open(driver="GTiff", height=classes.shape[0], width=classes.shape[1], count=1, dtype="uint8",
                         crs=crs, transform=transform, nodata=NO_DATA, compress="deflate") as out:
            out.write(classes, 1)
            out.update_tags(classes="0 land, 1 new flood, 2 permanent water, 255 no data", software="HeraOculus")
        data = memory.read()
    return base64.b64encode(data).decode("ascii") if len(data) <= MAX_TIFF_BYTES else None


def map_flood(
    before_path: str,
    during_path: str,
    *,
    polarization: Polarization = "vh",
    boundary_db: Optional[float] = None,
    input_units: SarUnits = "auto",
) -> dict:
    before, before_valid, meta = _read_raster_file(before_path)
    if before.size > MAX_PIXELS:
        raise ValueError(f"The images have {before.size / 1e6:.0f} million pixels; at most {MAX_PIXELS / 1e6:.0f} million are possible. Cut out a smaller area or use coarser pixels.")
    during, during_valid, during_meta = _read_raster_file(during_path)
    during, during_valid = _align_second_raster(before, meta, during, during_meta, is_categorical=False, src_valid=during_valid)
    valid = before_valid & during_valid & np.isfinite(before) & np.isfinite(during)
    if valid.sum() < 1000:
        raise ValueError("The two images share fewer than 1,000 pixels with data.")
    units = _resolve_sar_units(before[valid], during[valid], input_units)
    if units == "db":
        before, during = 10 ** (np.where(valid, before, 0) / 10), 10 ** (np.where(valid, during, 0) / 10)
    else:
        # Zero power marks the empty border of many scenes.
        valid &= (before > 0) & (during > 0)
    levels = [10 * np.log10(np.median(image[valid])) for image in (before, during)]
    if not all(-35 < level < 5 for level in levels):
        raise ValueError(
            f"Typical values of {levels[0]:.0f} and {levels[1]:.0f} dB are not calibrated radar backscatter (sigma or gamma nought). "
            "Raw digital numbers must be calibrated first, for example with SNAP, or exported with the Earth Engine script."
        )
    first, second = smooth_db(before, valid), smooth_db(during, valid)
    boundary = WATER_DB[polarization] if boundary_db is None else float(boundary_db)
    classes = classify(first, second, boundary)

    areas = _compute_pixel_areas(before, meta.get("transform"), meta.get("crs"), area_kind=_determine_area_kind(meta.get("crs"))) / 1e6
    km2 = lambda grid, value: float(areas[grid == value].sum())  # noqa: E731
    around = [km2(classify(first, second, boundary + shift), FLOOD) for shift in (-1, 1)]
    flood, permanent = km2(classes, FLOOD), km2(classes, PERMANENT)
    dry = classes == LAND
    offset = float(np.median((second - first)[dry])) if dry.any() else None

    cautions = []
    if offset is not None and abs(offset) > 1.5:
        cautions.append(
            f"Dry land differs by {offset:+.1f} dB between the two images, so they may not be comparable: use the same orbit direction and track, "
            "polarization and processing. Wet soil, frost or harvest can also do this."
        )
    if max(around) > 1.5 * max(flood, 1e-9) or min(around) < 0.5 * flood:
        cautions.append("The flooded area depends strongly on the chosen water boundary. Compare the map with another source before using the number.")
    if meta.get("crs") is None:
        cautions.append("The images have no map position, so the areas assume the pixel size stored in the file and there is no map.")

    png, bounds = _picture(classes, meta.get("transform"), meta.get("crs"))
    total = float(areas[classes != NO_DATA].sum())
    return {
        "polarization": polarization,
        "units": units,
        "boundary_db": boundary,
        "min_drop_db": MIN_DROP_DB,
        "flood_km2": flood,
        "flood_range_km2": [min(around), max(around)],
        "permanent_km2": permanent,
        "mapped_km2": total,
        "flood_pct": 100 * flood / total if total else 0.0,
        "no_data_pct": 100 * float((classes == NO_DATA).mean()),
        "dry_land_offset_db": offset,
        "area_source": _pixel_area_metadata(meta.get("crs"), areas * 1e6),
        "cautions": cautions,
        "picture": png,
        "bounds": bounds,
        "geotiff": _geotiff(classes, meta.get("transform"), meta.get("crs")),
    }
