#!/usr/bin/env python3
"""Compute monthly climate-cycle indices from NASA POWER (MERRA-2) for the Climate cycles tab.

    pip install numpy requests shapely
    python scripts/build_climate_cycles.py

Run it again to add recent months. Definitions:
  nino34  skin temperature, 5S-5N 170W-120W
  dmi     Indian Ocean Dipole: 10S-10N 50E-70E minus 10S-0 90E-110E (Saji et al. 1999)
  tna     tropical North Atlantic, 5N-25N 55W-15W
  soi     surface pressure, Tahiti minus Darwin, each standardized, difference standardized
  nao     surface pressure, Azores minus Reykjavik, each standardized (Hurrell 1995, station form)
Anomalies are from the 1991-2020 mean of each calendar month. Land cells are left out of ocean means.
"""

from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import requests
from shapely.geometry import Point, shape
from shapely.ops import unary_union
from shapely.prepared import prep

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
API = "https://power.larc.nasa.gov/api/temporal/monthly"
FIRST, LAST = 1981, date.today().year
BASE = (1991, 2020)
MONTHS = [f"{y}{m:02d}" for y in range(FIRST, LAST + 1) for m in range(1, 13)]


def get(url: str, params: dict) -> dict:
    for attempt in range(5):
        r = requests.get(url, params={**params, "community": "RE", "start": FIRST, "end": LAST, "format": "JSON"}, timeout=180)
        if r.ok:
            return r.json()
        time.sleep(5 * (attempt + 1))
    r.raise_for_status()
    raise RuntimeError(url)


def series(values: dict) -> np.ndarray:
    v = np.array([values.get(m, -999.0) for m in MONTHS], float)
    return np.where(v > -900, v, np.nan)


def ocean_mean(south: float, north: float, west: float, east: float, land) -> np.ndarray:
    tiles = [(s, min(s + 10, north), w, min(w + 10, east)) for s in np.arange(south, north, 10) for w in np.arange(west, east, 10)]
    fetch = lambda t: get(f"{API}/regional", {"parameters": "TS", "latitude-min": t[0], "latitude-max": t[1], "longitude-min": t[2], "longitude-max": t[3]})
    with ThreadPoolExecutor(3) as pool:
        answers = list(pool.map(fetch, tiles))
    cells = {}
    for answer in answers:
        for f in answer["features"]:
            lon, lat = f["geometry"]["coordinates"][:2]
            if south <= lat <= north and west <= lon <= east and not land.contains(Point(lon, lat)):
                cells[(lat, lon)] = series(f["properties"]["parameter"]["TS"])
    print(south, north, west, east, len(cells), "ocean cells", flush=True)
    return np.average(np.array(list(cells.values())), axis=0, weights=[np.cos(np.radians(lat)) for lat, _ in cells])


def pressure(lat: float, lon: float) -> np.ndarray:
    return series(get(f"{API}/point", {"parameters": "PS", "latitude": lat, "longitude": lon})["properties"]["parameter"]["PS"])


def anomaly(v: np.ndarray, standardize: bool = False) -> np.ndarray:
    table = v.reshape(-1, 12)
    base = table[BASE[0] - FIRST : BASE[1] - FIRST + 1]
    out = table - base.mean(0)
    return (out / base.std(0, ddof=1) if standardize else out).ravel()


def main() -> None:
    land = prep(unary_union([shape(f["geometry"]).buffer(0.3) for f in json.loads((DATA / "countries.geojson").read_text())["features"]]))
    sst = lambda *box: anomaly(ocean_mean(*box, land))
    result = {
        "nino34": sst(-5, 5, -170, -120),
        "dmi": sst(-10, 10, 50, 70) - sst(-10, 0, 90, 110),
        "tna": sst(5, 25, -55, -15),
        "soi": anomaly(anomaly(pressure(-17.55, -149.6), True) - anomaly(pressure(-12.4, 130.9), True), True),
        "nao": anomaly(pressure(37.7, -25.7), True) - anomaly(pressure(64.1, -21.9), True),
    }
    good = np.isfinite(np.array(list(result.values()))).all(0)
    last = int(np.flatnonzero(good)[-1]) + 1
    assert good[:last].all()
    (DATA / "climate_cycles.json").write_text(json.dumps({
        "source": "NASA POWER monthly (MERRA-2 reanalysis): skin temperature over open sea and surface pressure",
        "base": BASE,
        "downloadedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "first": f"{FIRST}-01",
        "indices": {k: [round(float(x), 3) for x in v[:last]] for k, v in result.items()},
    }, separators=(",", ":")))
    n = result["nino34"][:last]
    print("months", last, "to", MONTHS[last - 1])
    for label, m in (("1997-11", "199711"), ("2015-11", "201511"), ("1988-11", "198811"), ("2010-11", "201011"), ("2023-12", "202312")):
        i = MONTHS.index(m)
        print(label, {k: round(float(v[i - 1 : i + 2].mean()), 2) for k, v in result.items()})
    print("corr nino34/soi", np.corrcoef(n, result["soi"][:last])[0, 1].round(2))


if __name__ == "__main__":
    main()
