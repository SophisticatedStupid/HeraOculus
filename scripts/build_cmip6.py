"""Distil CMIP6 monthly output into the small files the Projections tab loads.

Source: the public CMIP6 archive on Google Cloud (gs://cmip6, Pangeo/ESGF).
One run per model and one model per centre, so no centre counts twice.

For each model: 20-year means of near-surface temperature (tas) and rainfall (pr)
minus the model's own 1995-2014 mean, for the year and the four seasons, averaged
by area onto a 2.5 degree grid and kept for cells that touch land.

Usage: python scripts/build_cmip6.py CATALOG.csv OUTPUT_DIR
(catalog: https://storage.googleapis.com/cmip6/pangeo-cmip6.csv)
"""

import csv
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cftime
import numcodecs
import numpy as np
import requests
import shapefile
from shapely.geometry import box, shape
from shapely.ops import unary_union
from shapely.prepared import prep

MODELS = [
    "ACCESS-CM2", "BCC-CSM2-MR", "CanESM5", "CESM2-WACCM", "CMCC-ESM2", "CNRM-ESM2-1", "EC-Earth3-Veg",
    "FGOALS-g3", "GFDL-ESM4", "INM-CM5-0", "IPSL-CM6A-LR", "MIROC6", "MPI-ESM1-2-LR", "MRI-ESM2-0",
    "NorESM2-MM", "UKESM1-0-LL",
]
SCENARIOS = ["ssp126", "ssp245", "ssp585"]
BASE = (1995, 2014)
PERIODS = [(2021, 2040), (2041, 2060), (2081, 2100)]
SEASONS = {"annual": range(1, 13), "DJF": (12, 1, 2), "MAM": (3, 4, 5), "JJA": (6, 7, 8), "SON": (9, 10, 11)}
STEP = 2.5
LAT = np.arange(-90 + STEP / 2, 90, STEP)
LON = np.arange(-180 + STEP / 2, 180, STEP)
DAYS = np.array([31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])
SCALE = {"tas": 100, "pr": 100}  # 0.01 degC and 0.01 mm/day
MISSING = -32768

session = requests.Session()


def get(url: str, optional: bool = False) -> bytes | None:
    for attempt in range(5):
        try:
            r = session.get(url, timeout=120)
            if r.status_code == 404 and optional:
                return None
            r.raise_for_status()
            return r.content
        except requests.RequestException:
            if attempt == 4:
                raise
    return None


class Zarr:
    """Just enough of a Zarr v2 reader: whole arrays, or a run of time steps."""

    def __init__(self, store: str):
        self.url = store.replace("gs://", "https://storage.googleapis.com/").rstrip("/")
        self.meta = json.loads(get(f"{self.url}/.zmetadata"))["metadata"]

    def read(self, name: str, first: int = 0, last: int | None = None) -> np.ndarray:
        m = self.meta[f"{name}/.zarray"]
        shape_, chunks = m["shape"], m["chunks"]
        last = shape_[0] if last is None else last
        codec = numcodecs.get_codec(m["compressor"]) if m["compressor"] else None
        out = np.empty([last - first, *shape_[1:]], dtype=m["dtype"])
        grid = [range(first // chunks[0], (last - 1) // chunks[0] + 1)] + [range(-(-s // c)) for s, c in zip(shape_[1:], chunks[1:])]
        for index in np.array(np.meshgrid(*[list(g) for g in grid], indexing="ij")).reshape(len(grid), -1).T:
            raw = get(f"{self.url}/{name}/" + ".".join(map(str, index)))
            block = np.frombuffer(codec.decode(raw) if codec else raw, dtype=m["dtype"]).reshape(chunks, order=m["order"])
            start = index * np.array(chunks)
            stop = np.minimum(start + chunks, shape_)
            a, b = max(start[0], first), min(stop[0], last)
            target = (slice(a - first, b - first), *[slice(s, e) for s, e in zip(start[1:], stop[1:])])
            source = (slice(a - start[0], b - start[0]), *[slice(0, e - s) for s, e in zip(start[1:], stop[1:])])
            out[target] = block[source]
        return out

    def months(self) -> np.ndarray:
        """Year * 12 + month - 1 for every step, decoded one by one: some stores hold their years out of order."""
        attrs = self.meta["time/.zattrs"]
        dates = cftime.num2date(self.read("time"), attrs["units"], attrs.get("calendar", "standard"))
        return np.array([d.year * 12 + d.month - 1 for d in dates])


def edges(centres: np.ndarray, low: float, high: float) -> np.ndarray:
    middle = (centres[1:] + centres[:-1]) / 2
    return np.concatenate([[low], middle, [high]])


def overlap(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Length shared by every target cell (rows) and source cell (columns)."""
    return np.clip(np.minimum(target[1:, None], source[None, 1:]) - np.maximum(target[:-1, None], source[None, :-1]), 0, None)


def regrid(field: np.ndarray, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """Area-weighted mean onto the 2.5 degree grid; `field` is (..., lat, lon)."""
    if lat[0] > lat[-1]:
        lat, field = lat[::-1], field[..., ::-1, :]
    width = np.median(np.diff(lon))
    wy = overlap(np.sin(np.radians(edges(lat, -90, 90))), np.sin(np.radians(np.arange(-90, 90 + STEP, STEP))))
    source = np.concatenate([lon - width / 2, [lon[-1] + width / 2]])
    target = np.arange(-180, 180 + STEP, STEP)
    wx = sum(overlap(source + shift, target) for shift in (-720, -360, 0, 360))
    wy, wx = wy / wy.sum(1, keepdims=True), wx / wx.sum(1, keepdims=True)
    return np.einsum("ij,...jk,lk->...il", wy, field.astype(float), wx, optimize=True)


def climatology(store: str, name: str, spans: list[tuple[int, int]]) -> tuple[np.ndarray, np.ndarray]:
    """(span, season, lat, lon) means and the global annual mean for each span."""
    z = Zarr(store)
    months = z.months()
    lat_name = "lat" if "lat/.zarray" in z.meta else "latitude"
    lon_name = "lon" if "lon/.zarray" in z.meta else "longitude"
    lat, lon = z.read(lat_name).astype(float), z.read(lon_name).astype(float)
    out, world = [], []
    for first, last in spans:
        wanted = np.arange(first * 12, last * 12 + 12)
        steps = [np.flatnonzero(months == m) for m in wanted]
        assert all(len(s) == 1 for s in steps), (store, first, "a month is missing or repeated")
        rows_at = np.concatenate(steps)
        runs = np.split(rows_at, np.flatnonzero(np.diff(rows_at) != 1) + 1)
        values = np.concatenate([z.read(name, int(r[0]), int(r[-1]) + 1) for r in runs]).astype(float)
        monthly = values.reshape(last - first + 1, 12, len(lat), len(lon)).mean(0)
        monthly = monthly - 273.15 if name == "tas" else monthly * 86400
        coarse = regrid(monthly, lat, lon)
        rows = []
        for season in SEASONS.values():
            k = np.array(list(season)) - 1
            rows.append(np.average(coarse[k], axis=0, weights=DAYS[k]))
        out.append(rows)
        world.append(np.average(rows[0].mean(1), weights=np.cos(np.radians(LAT))))
    return np.array(out), np.array(world)


def land_cells(shapefile_path: str) -> np.ndarray:
    land = prep(unary_union([shape(s.__geo_interface__).buffer(0) for s in shapefile.Reader(shapefile_path).shapes()]))
    return np.array([[land.intersects(box(x - STEP / 2, y - STEP / 2, x + STEP / 2, y + STEP / 2)) for x in LON] for y in LAT])


def main() -> None:
    catalog, folder = sys.argv[1], Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    stores: dict = {}
    with open(catalog, newline="") as f:
        for row in csv.DictReader(f):
            if row["table_id"] == "Amon" and row["source_id"] in MODELS and row["variable_id"] in SCALE and row["experiment_id"] in ["historical", *SCENARIOS]:
                key = (row["source_id"], row["member_id"], row["variable_id"], row["experiment_id"])
                if key not in stores or row["version"] > stores[key][1]:
                    stores[key] = (row["zstore"], row["version"])

    def member(model: str) -> str:
        complete = [m for m in {k[1] for k in stores if k[0] == model} if all((model, m, v, e) in stores for v in SCALE for e in ["historical", *SCENARIOS])]
        return min(complete, key=lambda m: [int(s) for s in m.replace("r", " ").replace("i", " ").replace("p", " ").replace("f", " ").split()])

    members = {m: member(m) for m in MODELS}
    mask = land_cells(str(Path(__file__).parent.parent / "public/data/ne_50m_admin_0_countries.zip"))

    def one(job: tuple[str, str]) -> tuple:
        model, name = job
        print("start", model, name, flush=True)
        base, world0 = climatology(stores[(model, members[model], name, "historical")][0], name, [BASE])
        change, world = {}, {}
        for scenario in SCENARIOS:
            future, w = climatology(stores[(model, members[model], name, scenario)][0], name, PERIODS)
            change[scenario], world[scenario] = future - base, (w - world0).round(3).tolist()
        print("done", model, name, world, flush=True)
        return job, base[0], change, world

    with ThreadPoolExecutor(6) as pool:
        done = {r[0]: r[1:] for r in pool.map(one, [(m, v) for m in MODELS for v in SCALE])}

    def pack(values: np.ndarray, scale: int) -> bytes:
        scaled = np.round(values[..., mask] * scale)
        assert np.isfinite(scaled).all() and np.abs(scaled).max() < 32767, np.abs(scaled).max()
        return scaled.astype("<i2").tobytes()

    for name, scale in SCALE.items():
        for scenario in SCENARIOS:
            data = np.stack([done[(m, name)][1][scenario] for m in MODELS])
            (folder / f"{name}_{scenario}.bin").write_bytes(pack(data, scale))
    (folder / "pr_base.bin").write_bytes(pack(np.stack([done[(m, "pr")][0] for m in MODELS]), SCALE["pr"]))
    meta = {
        "source": "CMIP6 monthly output (Amon tas, pr), Google Cloud public dataset gs://cmip6",
        "models": MODELS, "members": members, "scenarios": SCENARIOS, "baseline": BASE, "periods": PERIODS,
        "seasons": list(SEASONS), "step": STEP, "scale": SCALE,
        "layout": "int16 little-endian [model, period, season, cell]; pr_base [model, season, cell]; cells row by row from 90S 180W",
        "cells": [int(i) for i in np.flatnonzero(mask)],
        "global_warming": {s: [done[(m, "tas")][2][s] for m in MODELS] for s in SCENARIOS},
    }
    (folder / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))


if __name__ == "__main__":
    main()
