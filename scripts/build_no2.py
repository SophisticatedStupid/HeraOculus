#!/usr/bin/env python3
"""Build the monthly nitrogen dioxide (NO2) grid from daily maps of the OMI instrument.

    pip install numpy pillow requests
    python scripts/build_no2.py WORK_DIR

Source: OMNO2d v004, tropospheric column at 0.25 degrees without cloudy scenes, which NASA GIBS
serves as a map whose colours each stand for one step of about 1e14 molecules/cm2. The colours are
turned back into numbers with NASA's own colour table.

The map ends at 0 and at 2e16 molecules/cm2, so a mean would be wrong for clean and for very
polluted places. The median is not affected as long as it lies between the two: each value here is
the median of all pixels and days of a month in a cell of 0.5 degrees. A month needs 10 of them,
and a month whose median lies above the end of the scale has no value.

WORK_DIR keeps finished months, so a later run only adds new ones.

Each 30 degree tile is a gzip file of bytes, cell by cell, row by row from the south-west corner,
all months of a cell together: 17.8 * sqrt(NO2 / 1e14), 254 above the end of
the scale, 255 without data. Only cells with land or next to it.
"""

from __future__ import annotations

import calendar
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
from PIL import Image, ImageDraw

GIBS = "https://gibs.earthdata.nasa.gov"
ROOT = Path(__file__).resolve().parents[1] / "public" / "data"
SOUTH, NORTH, STEP, PER = -60, 75, 0.5, 2
ROWS, COLUMNS = round((NORTH - SOUTH) / STEP), round(360 / STEP)
TILE, FIRST, LEAST = 60, "2004-10", 10
NONE, OVER = -1.0, 1e9


def colours() -> np.ndarray:
    """NO2 in 1e14 molecules/cm2 for every 24-bit colour; NONE for no data, 0 and OVER beyond the ends."""
    table = np.full(1 << 24, NONE, np.float32)
    seen = 0
    for entry in re.findall(r"<ColorMapEntry [^>]*>", requests.get(f"{GIBS}/colormaps/v1.3/OMI_Nitrogen_Dioxide_Tropo_Column.xml", timeout=60).text):
        if 'nodata="true"' in entry:
            continue
        r, g, b = map(int, re.search(r'rgb="(\d+),(\d+),(\d+)"', entry).groups())
        low, high = re.search(r' value="\[([^,]+),([^)\]]+)[)\]]"', entry).groups()
        table[r << 16 | g << 8 | b] = 0 if "INF" in low else OVER if "INF" in high else (float(low) + float(high)) / 2e14
        seen += 1
    assert seen > 150
    return table


def day(date: str, table: np.ndarray) -> np.ndarray | None:
    """Pixels of one day, north first; None when the service does not draw them."""
    params = {
        "SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.1.1", "LAYERS": "OMI_Nitrogen_Dioxide_Tropo_Column", "STYLES": "", "SRS": "EPSG:4326",
        "BBOX": f"-180,{SOUTH},180,{NORTH}", "WIDTH": COLUMNS * PER, "HEIGHT": ROWS * PER, "FORMAT": "image/png", "TIME": date,
    }
    for attempt in range(5):
        try:
            answer = requests.get(f"{GIBS}/wms/epsg4326/best/wms.cgi", params=params, timeout=90)
            answer.raise_for_status()
            rgba = np.asarray(Image.open(io.BytesIO(answer.content)).convert("RGBA")).astype(np.uint32)
            value = table[rgba[..., 0] << 16 | rgba[..., 1] << 8 | rgba[..., 2]]
            return np.where(rgba[..., 3] < 255, NONE, value)
        except (requests.RequestException, OSError):
            time.sleep(2 * (attempt + 1))
    return None


def load(month: str, work: Path, table: np.ndarray, pool: ThreadPoolExecutor) -> tuple[np.ndarray, np.ndarray]:
    """Median and number of the pixels with data in each cell, south first."""
    kept = work / f"{month}.npz"
    if not kept.exists():
        year, m = map(int, month.split("-"))
        dates = [f"{month}-{d:02d}" for d in range(1, calendar.monthrange(year, m)[1] + 1)]
        maps = list(pool.map(lambda d: day(d, table), dates))
        lost = [d for d, v in zip(dates, maps) if v is None]
        if len(lost) > 3:
            raise RuntimeError(f"NASA GIBS did not draw {lost}")
        if lost:
            print("days left out:", lost, flush=True)
        cube = np.stack([v[::-1] for v in maps if v is not None])
        cells = cube.reshape(len(cube), ROWS, PER, COLUMNS, PER).transpose(1, 3, 0, 2, 4).reshape(ROWS, COLUMNS, -1)
        cells = np.sort(np.where(cells == NONE, np.inf, cells), axis=2)
        count = np.isfinite(cells).sum(axis=2)
        pick = lambda i: np.take_along_axis(cells, np.maximum(i, 0)[..., None], axis=2)[..., 0]
        median = np.where(count > 0, (pick((count - 1) // 2) + pick(count // 2)) / 2, np.nan).astype(np.float32)
        if not (count >= LEAST).any():
            return median, count  # Not published, perhaps not yet: ask again next time.
        work.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(kept, median=median, count=count.astype(np.int16))
        print(month, flush=True)
    data = np.load(kept)
    return data["median"], data["count"]


def months() -> list[str]:
    now = datetime.now(timezone.utc)
    y, m = map(int, FIRST.split("-"))
    return [f"{k // 12}-{k % 12 + 1:02d}" for k in range(y * 12 + m - 1, now.year * 12 + now.month - 1)]


def land() -> np.ndarray:
    """Cells that touch land, or lie next to one."""
    fine = 4
    picture = Image.new("L", (COLUMNS * fine, ROWS * fine))
    draw = ImageDraw.Draw(picture)
    for feature in json.loads((ROOT / "countries.geojson").read_text())["features"]:
        shape = feature["geometry"]
        for polygon in [shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]:
            draw.polygon([((x + 180) / STEP * fine, (y - SOUTH) / STEP * fine) for x, y, *_ in polygon[0]], fill=1, outline=1)
    cells = np.asarray(picture).reshape(ROWS, fine, COLUMNS, fine).any(axis=(1, 3))
    wide = np.pad(cells, 1, mode="edge")
    return np.any([np.roll(wide, (r, c), (0, 1)) for r in (-1, 0, 1) for c in (-1, 0, 1)], axis=0)[1:-1, 1:-1]


def main() -> None:
    work, table, dates = Path(sys.argv[1]), colours(), months()
    with ThreadPoolExecutor(8) as pool:
        parts = [load(m, work, table, pool) for m in dates]
    median, count = np.stack([p[0] for p in parts]), np.stack([p[1] for p in parts])
    coded = np.where(median > 200, 254, np.round(17.8 * np.sqrt(np.clip(median, 0, 200))))
    coded = np.where(np.isfinite(median) & (count >= LEAST) & land(), coded, 255).astype(np.uint8)
    while (coded[-1] == 255).all():
        coded, dates = coded[:-1], dates[:-1]
    out = ROOT / "no2"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.iterdir():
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
            data = gzip.compress(block.transpose(1, 2, 0).tobytes(), 9, mtime=0)
            (out / f"{name}.bin").write_bytes(data)
            tiles.append(name)
            size += len(data)
    (out / "meta.json").write_text(json.dumps({
        "first": dates[0], "months": len(dates), "south": SOUTH, "step": STEP, "tile": TILE, "tiles": tiles,
        "version": "OMNO2d v004 from NASA GIBS", "downloadedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
    }, separators=(",", ":")))
    print(f"{dates[0]} to {dates[-1]}, {len(tiles)} tiles, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
