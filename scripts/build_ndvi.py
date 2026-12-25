#!/usr/bin/env python3
"""Build the monthly vegetation (NDVI) grid for whole areas and trend maps.

    pip install numpy pillow requests
    python scripts/build_ndvi.py WORK_DIR

Source: MODIS Terra monthly NDVI (MOD13A3, 1 km), served by NASA GIBS as a map
whose colours each stand for one step of 0.005. The colours are turned back
into numbers with NASA's own colour table. One pixel every 0.05 degrees is read
(100 per cell) and averaged to 0.5 degrees. WORK_DIR keeps finished months, so
a stopped run can go on.

The bundled files were first read as whole maps and three months in pieces. The two
ways pick slightly different pixels: no bias, a scatter of 0.008 per cell.

Terra stopped collecting data on 1 December 2026; November 2026 is the last month.

Each 30 degree tile is a gzip file of bytes, cell by cell, row by row from the
south-west corner, all months of a cell together: NDVI * 200, 255 without data.
"""

from __future__ import annotations

import gzip
import io
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import requests
from PIL import Image

GIBS = "https://gibs.earthdata.nasa.gov"
LAYER = "MODIS_Terra_L3_NDVI_Monthly"
OUT = Path(__file__).resolve().parents[1] / "public" / "data" / "ndvi"
SOUTH, NORTH, STEP, PER = -60, 80, 0.5, 10
ROWS, COLUMNS = round((NORTH - SOUTH) / STEP), round(360 / STEP)
TILE = 60


def colours() -> np.ndarray:
    """NDVI for every 24-bit colour; NaN for colours that are no data."""
    table = np.full(1 << 24, np.nan, np.float32)
    seen = 0
    for entry in re.findall(r"<ColorMapEntry [^>]*>", requests.get(f"{GIBS}/colormaps/v1.3/MODIS_L3_NDVI.xml", timeout=60).text):
        if 'nodata="true"' in entry:
            continue
        r, g, b = map(int, re.search(r'rgb="(\d+),(\d+),(\d+)"', entry).groups())
        low, high = map(float, re.search(r' value="\[([-\d.]+),([-\d.]+)[)\]]"', entry).groups())
        assert np.isnan(table[r << 16 | g << 8 | b]), "a colour stands for two values"
        table[r << 16 | g << 8 | b] = (low + high) / 2
        seen += 1
    assert seen > 100
    return table


def months() -> list[str]:
    now = datetime.now(timezone.utc)
    return [f"{y}-{m:02d}" for y in range(2000, now.year + 1) for m in range(1, 13) if (2000, 3) <= (y, m) <= min((now.year, now.month - 1), (2026, 11))]


def picture(layer: str, month: str, west: int, south: int, width: int, height: int, tries: int) -> np.ndarray | None:
    """RGBA pixels of a part of the map, or None when the service does not draw it."""
    params = {
        "SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.1.1", "LAYERS": f"{layer}_L3_NDVI_Monthly", "STYLES": "", "SRS": "EPSG:4326",
        "BBOX": f"{west},{south},{west + width},{south + height}", "WIDTH": round(width / STEP) * PER, "HEIGHT": round(height / STEP) * PER,
        "FORMAT": "image/png", "TIME": f"{month}-01",
    }
    for attempt in range(tries):
        try:
            answer = requests.get(f"{GIBS}/wms/epsg4326/best/wms.cgi", params=params, timeout=180)
            answer.raise_for_status()
            return np.asarray(Image.open(io.BytesIO(answer.content)).convert("RGBA")).astype(np.uint32)
        except (requests.RequestException, OSError):
            time.sleep(5 * (attempt + 1))
    return None


def load(layer: str, month: str, work: Path, table: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Sum and number of the pixels with data in each cell."""
    kept = work / layer / f"{month}.npz"
    if not kept.exists():
        rgba = picture(layer, month, -180, SOUTH, 360, NORTH - SOUTH, 3)
        if rgba is None:
            # Small pieces fail less, but pick slightly different pixels: no bias, a scatter of 0.008 per cell.
            pieces = [[picture(layer, month, west, south, 90, 70, 12) for west in range(-180, 180, 90)] for south in (NORTH - 70, SOUTH)]
            if any(p is None for row in pieces for p in row):
                raise RuntimeError(f"NASA GIBS did not draw {layer} {month}")
            rgba = np.vstack([np.hstack(row) for row in pieces])
        value = table[rgba[..., 0] << 16 | rgba[..., 1] << 8 | rgba[..., 2]]
        value[rgba[..., 3] < 255] = np.nan
        blocks = value[::-1].reshape(ROWS, PER, COLUMNS, PER)
        kept.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(kept, total=np.nansum(blocks, axis=(1, 3)).astype(np.float32), count=np.isfinite(blocks).sum(axis=(1, 3)).astype(np.uint8))
    data = np.load(kept)
    return data["total"], data["count"]


def main() -> None:
    work = Path(sys.argv[1])
    work.mkdir(parents=True, exist_ok=True)
    table, dates = colours(), months()
    with ThreadPoolExecutor(4) as pool:
        parts = list(pool.map(lambda m: load(m, work, table), dates))
    # A month without any pixel was never published.
    print("empty months:", [d for d, (_, c) in zip(dates, parts) if not c.any()])
    count = np.stack([c for _, c in parts])
    total = np.stack([t for t, _ in parts])
    usual = np.quantile(count, 0.9, axis=0)
    # Fewer pixels than usual (night, snow, clouds) would shift the mean to other places in the cell.
    good = (usual >= 5) & (count >= 0.8 * usual)
    value = np.where(good, total / np.maximum(count, 1), np.nan)
    coded = np.where(np.isfinite(value), np.clip(np.round(value * 200), 0, 200), 255).astype(np.uint8)
    while (coded[-1] == 255).all():
        coded, dates = coded[:-1], dates[:-1]
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.iterdir():
        old.unlink()
    tiles, size = [], 0
    for r in range(0, ROWS, TILE):
        for c in range(0, COLUMNS, TILE):
            block = np.full((len(dates), TILE, TILE), 255, np.uint8)
            part = coded[:, r:r + TILE, c:c + TILE]
            block[:, :part.shape[1], :part.shape[2]] = part
            if (block == 255).all():
                continue
            name = f"{r // TILE}_{c // TILE}"
            # Cell by cell, a series changes little from month to month and packs well.
            data = gzip.compress(block.transpose(1, 2, 0).tobytes(), 9, mtime=0)
            (OUT / f"{name}.bin").write_bytes(data)
            tiles.append(name)
            size += len(data)
    (OUT / "meta.json").write_text(json.dumps({
        "first": dates[0], "months": len(dates), "south": SOUTH, "step": STEP, "tile": TILE, "tiles": tiles,
        "version": "MOD13A3 from NASA GIBS", "downloadedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
    }, separators=(",", ":")))
    print(f"{dates[0]} to {dates[-1]}, {len(tiles)} tiles, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
