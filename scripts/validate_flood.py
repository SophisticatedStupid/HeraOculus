"""Scores the water boundary of the flood map on Sen1Floods11 and writes docs/validation-flood.md.

Sen1Floods11 (Bonafilia et al. 2020, CVPR Workshops): real Sentinel-1 scenes of
flood events with water drawn by hand. Usage, from backend/:
    python ../scripts/validate_flood.py FOLDER
FOLDER keeps the downloads (about 300 MB).
"""

from __future__ import annotations

import csv
import io
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.services.raster.flood import WATER_DB, smooth_db, water_mask  # noqa: E402

BASE = "https://storage.googleapis.com/sen1floods11/v1.1"
FOLDER = Path(sys.argv[1])
OUT = Path(__file__).resolve().parents[1] / "docs" / "validation-flood.md"


def get(path: str) -> bytes:
    with urllib.request.urlopen(f"{BASE}/{path}", timeout=60) as r:
        return r.read()


def load(name: str, kind: str) -> np.ndarray:
    file = FOLDER / name
    if not file.exists():
        file.write_bytes(get(f"data/flood_events/HandLabeled/{kind}/{name}"))
    with rasterio.open(file) as src:
        return src.read().astype(float)


def counts(row: list[str]) -> dict:
    radar, label = load(row[0], "S1Hand"), load(row[1], "LabelHand")[0]
    out = {}
    for band, pol in enumerate(("vv", "vh")):
        db = radar[band]
        valid = np.isfinite(db)
        smooth = smooth_db(10 ** (np.where(valid, db, 0) / 10), valid)
        for shift in (-1, 0, 1):
            water = water_mask(smooth, WATER_DB[pol] + shift)
            known, true = (label >= 0) & valid, label == 1
            out[pol, shift] = np.array([(water & true & known).sum(), (water & ~true & known).sum(), (~water & true & known).sum(), (~water & ~true & known).sum()])
    return out


def main() -> None:
    lines = [
        "# Flood mapping: skill on real floods",
        "",
        "Written by `scripts/validate_flood.py`. Do not edit by hand.",
        "",
        "The water step of the flood map, scored against water drawn by hand in Sen1Floods11 (Bonafilia et al. 2020), Sentinel-1 scenes of 512 x 512 pixels from flood events in many countries. "
        "The water boundaries were chosen on the validation split; the test split was only scored.",
        "",
        "| Split | Scenes | Polarization | Boundary | Overlap (IoU) | Mapped water that is water | Real water that is found | Correct pixels |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for split in ("valid", "test"):
        rows = [r for r in csv.reader(io.StringIO(get(f"splits/flood_handlabeled/flood_{split}_data.csv").decode())) if r]
        with ThreadPoolExecutor(8) as pool:
            scenes = list(pool.map(counts, rows))
        for pol in ("vh", "vv"):
            for shift in (-1, 0, 1):
                tp, fp, fn, tn = sum(s[pol, shift] for s in scenes)
                name = "validation" if split == "valid" else "**test**"
                lines.append(f"| {name} | {len(scenes)} | {pol.upper()} | {WATER_DB[pol] + shift:.0f} dB{' (used)' if shift == 0 else ''} | {tp / (tp + fp + fn):.2f} | {tp / (tp + fp):.0%} | {tp / (tp + fn):.0%} | {(tp + tn) / (tp + fp + fn + tn):.0%} |")
    lines += [
        "",
        "What this means: a map from one fixed boundary finds the open, calm water and misses much of the rest, mainly water under plants, in streets and roughened by wind, so the mapped area is usually too small. "
        "The score covers water of any kind. The comparison with a scene from before the flood, which separates new flood from permanent water, was tested only on simulated scenes (`backend/tests/test_flood.py`), because the data set has no such pairs.",
        "",
    ]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[6:]))


if __name__ == "__main__":
    FOLDER.mkdir(parents=True, exist_ok=True)
    main()
