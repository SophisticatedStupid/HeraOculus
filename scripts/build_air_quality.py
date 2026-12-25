#!/usr/bin/env python3
"""Build the PM2.5 and population tiles of the air quality map.

    pip install xarray netCDF4 rasterio
    python scripts/build_air_quality.py WORK_DIR SSP2_2020.tif

PM2.5: SatPM2.5 V6.GL.02.02 yearly means at 0.1 degrees (Shen et al. 2024,
ACS ES&T Air, doi:10.1021/acsestair.3c00054; CC BY 4.0), read from its public bucket.
People: SSP2_2020.tif with its .tfw from SSP2.zip of Wang, Meng & Long (2022),
Scientific Data 9, 563, https://doi.org/10.6084/m9.figshare.19608594 (CC BY 4.0).

Both are put on a 0.2 degree grid. Each 10 degree tile is a gzip file of
little-endian numbers, row by row from the south-west corner: people per cell
(uint32), then PM2.5 of each year in 0.1 ug/m3 (uint16, 65535 without data).
"""

from __future__ import annotations

import gzip
import json
import sys
import urllib.request
import warnings
from pathlib import Path

import numpy as np
import rasterio
import xarray as xr
from rasterio.features import rasterize
from rasterio.transform import from_origin
from scipy.ndimage import binary_dilation

BUCKET = "https://s3.us-west-2.amazonaws.com/v6.pm25.global/V6.02.02/GL/CoarseResolution/Annual/V6GL02.02.0p10.CNNPM25.GL.{0}01-{0}12.nc"
YEARS = range(1998, 2023)
OUT = Path(__file__).resolve().parents[1] / "public" / "data" / "air"
SOUTH, ROWS, COLUMNS = -60, 650, 1800


def yearly(work: Path, year: int) -> np.ndarray:
    file = work / f"{year}.nc"
    if not file.exists():
        urllib.request.urlretrieve(BUCKET.format(year), file)
    with xr.open_dataset(file) as data:
        assert abs(float(data.lat[0]) + 59.95) < 1e-3 and abs(float(data.lon[0]) + 179.95) < 1e-3 and data["PM25"].attrs["units"] == "ug/m3"
        return data["PM25"].values.astype(float)


def halve(grid: np.ndarray, reduce) -> np.ndarray:
    return reduce(grid.reshape(ROWS, 2, COLUMNS, 2), axis=(1, 3))


def people(path: str) -> np.ndarray:
    """People per 0.1 degree cell on the grid of the PM2.5 data."""
    a, _, _, e, x, y = (float(v) for v in Path(path).with_suffix(".tfw").read_text().split())
    out = np.zeros((2 * ROWS, 2 * COLUMNS))
    with rasterio.open(path) as src:
        lon = x + a * np.arange(src.width)
        column = np.clip(((lon + 180) / 0.1).astype(int), 0, 2 * COLUMNS - 1)
        for _, window in src.block_windows(1):
            block = src.read(1, window=window).astype(float)
            block[~np.isfinite(block) | (block < 0) | (block == src.nodata)] = 0
            lat = y + e * (window.row_off + np.arange(window.height))
            row = np.floor((lat - SOUTH) / 0.1).astype(int)
            keep = (row >= 0) & (row < 2 * ROWS)
            if keep.any() and block.any():
                c = column[window.col_off:window.col_off + window.width]
                np.add.at(out, (np.repeat(row[keep], len(c)), np.tile(c, keep.sum())), block[keep].ravel())
    return out


def main() -> None:
    work = Path(sys.argv[1])
    work.mkdir(parents=True, exist_ok=True)
    count = people(sys.argv[2])
    print(f"people: {count.sum() / 1e9:.2f} billion")
    np.seterr(all="ignore")
    warnings.filterwarnings("ignore", message="Mean of empty slice")
    cube = np.empty((len(YEARS), ROWS, COLUMNS))
    for i, year in enumerate(YEARS):
        cube[i] = halve(yearly(work, year), np.nanmean)
    pop = halve(count, np.sum)
    # The sea is not shown and would double the size of the files.
    outlines = [f["geometry"] for f in json.loads((OUT.parent / "countries.geojson").read_text())["features"]]
    land = rasterize(outlines, (ROWS, COLUMNS), transform=from_origin(-180, 70, 0.2, 0.2), all_touched=True)[::-1].astype(bool)
    cube[:, ~(binary_dilation(land) | (pop >= 1))] = np.nan
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.iterdir():
        old.unlink()
    tiles, size = [], 0
    for r in range(0, ROWS, 50):
        for c in range(0, COLUMNS, 50):
            part = cube[:, r:r + 50, c:c + 50]
            if not np.isfinite(part).any():
                continue
            coded = np.where(np.isfinite(part), np.clip(np.round(part * 10), 0, 65534), 65535).astype("<u2")
            name = f"{SOUTH + r // 5}_{-180 + c // 5}"
            data = gzip.compress(np.round(pop[r:r + 50, c:c + 50]).astype("<u4").tobytes() + coded.tobytes(), 9, mtime=0)
            (OUT / f"{name}.bin").write_bytes(data)
            tiles.append(name)
            size += len(data)
    lat = SOUTH + 0.1 + 0.2 * np.arange(ROWS)
    known = np.isfinite(cube[-1])
    mean = float((cube[-1] * pop)[known].sum() / pop[known].sum())
    (OUT / "meta.json").write_text(json.dumps({"years": [YEARS[0], YEARS[-1]], "step": 0.2, "tile": 10, "tiles": tiles, "worldMean2022": round(mean, 1), "version": "V6.GL.02.02"}, separators=(",", ":")))
    print(f"{len(tiles)} tiles, {size / 1e6:.1f} MB, world mean per person 2022: {mean:.1f}, people without PM2.5: {pop[~known].sum() / pop.sum():.2%}, latitudes {lat[0]:.1f} to {lat[-1]:.1f}")


if __name__ == "__main__":
    main()
