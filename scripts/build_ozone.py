#!/usr/bin/env python3
"""Pack NASA Goddard's monthly tropospheric column ozone (OMI/MLS, 1 degree) for the app.

    pip install numpy xarray scipy requests
    python scripts/build_ozone.py [FILE.nc]

Source: J. R. Ziemke, "Tropospheric ozone satellite datasets from NASA Goddard Space Flight Center
Code 614", https://doi.org/10.5281/zenodo.14872260, CC BY 4.0. Without FILE.nc it is downloaded (63 MB).

Each 30 degree tile is a gzip file of bytes, cell by cell, row by row from the south-west corner,
all months of a cell together: 3 * ozone in Dobson units, 255 without data.
"""

from __future__ import annotations

import gzip
import io
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import requests
import xarray as xr

RECORD = "14872260"
FILE = "tco_omimls_oct2004_to_dec2024_1by1.nc"
FIRST, TILE, NONE = "2004-10", 30, 255
OUT = Path(__file__).resolve().parents[1] / "public" / "data" / "ozone"


def main() -> None:
    if len(sys.argv) > 1:
        data = xr.open_dataset(sys.argv[1], decode_times=False)
    else:
        answer = requests.get(f"https://zenodo.org/api/records/{RECORD}/files/{FILE}/content", timeout=900)
        answer.raise_for_status()
        data = xr.open_dataset(io.BytesIO(answer.content), decode_times=False)
    ozone = data["TropoO3"].values
    assert ozone.shape[1:] == (180, 360) and data["TropoO3"].units == "Dobson Units"
    good = np.isfinite(ozone) & (ozone >= 0)
    assert ozone[good].max() < 84.6, ozone[good].max()
    coded = np.where(good, np.round(3 * np.where(good, ozone, 0)), NONE).astype(np.uint8)

    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.iterdir():
        old.unlink()
    tiles, size = [], 0
    for r in range(0, 180, TILE):
        for c in range(0, 360, TILE):
            block = coded[:, r:r + TILE, c:c + TILE]
            if (block == NONE).all():
                continue
            packed = gzip.compress(block.transpose(1, 2, 0).tobytes(), 9, mtime=0)
            tiles.append(f"{r // TILE}_{c // TILE}")
            (OUT / f"{tiles[-1]}.bin").write_bytes(packed)
            size += len(packed)
    (OUT / "meta.json").write_text(json.dumps({
        "first": FIRST, "months": len(coded), "south": -90, "step": 1, "tile": TILE, "tiles": tiles,
        "version": f"OMI/MLS tropospheric column ozone 1x1, doi:10.5281/zenodo.{RECORD}",
        "downloadedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
    }, separators=(",", ":")))
    print(f"{len(coded)} months, {len(tiles)} tiles, {size / 1e6:.1f} MB, {good.mean():.0%} with data, up to {ozone[good].max():.1f} DU")


if __name__ == "__main__":
    main()
