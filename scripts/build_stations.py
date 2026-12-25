#!/usr/bin/env python3
"""List the GHCN-Daily weather stations offered in "Data check": long, recent and at most four per 0.5° cell.

    python scripts/build_stations.py

The app downloads the measurements themselves from NOAA's public bucket when a station is chosen.
"""

import json
from collections import defaultdict
from datetime import date
from pathlib import Path

import requests

BASE = "https://noaa-ghcn-pds.s3.amazonaws.com/"
MIN_YEARS, LAST_YEAR = 25, date.today().year - 4
get = lambda name: requests.get(BASE + name, timeout=300).text.splitlines()

spans: dict[str, dict[str, tuple[int, int]]] = defaultdict(dict)
for line in get("ghcnd-inventory.txt"):
    element = line[31:35]
    if element in ("TMAX", "TMIN", "TAVG", "PRCP"):
        spans[line[:11]][element] = (int(line[36:40]), int(line[41:45]))

cells: dict[tuple[int, int], list] = defaultdict(list)
for line in get("ghcnd-stations.txt"):
    station = line[:11]
    # Years before 1981 do not overlap with the reanalysis.
    years = {e: max(0, b - max(a, 1981) + 1) for e, (a, b) in spans[station].items() if b >= LAST_YEAR}
    if max(years.values(), default=0) < MIN_YEARS:
        continue
    lat, lon, height = float(line[12:20]), float(line[21:30]), float(line[31:37])
    flags = sum(bit for bit, e in ((1, "TMAX"), (2, "PRCP"), (4, "TAVG")) if years.get(e, 0) >= MIN_YEARS)
    if not flags:
        continue
    score = 100 * bool(flags & 1) + 50 * bool(flags & 2) + 50 * bool(flags & 4) + max(years.values())
    row = [station, line[41:71].strip().title(), round(lat, 3), round(lon, 3), None if height < -900 else round(height), flags]
    cells[(int(lat // 0.5), int(lon // 0.5))].append((score, row))

rows = sorted(r for group in cells.values() for _, r in sorted(group, key=lambda g: -g[0])[:4])
target = Path(__file__).resolve().parent.parent / "public" / "data" / "stations.json"
target.write_text(json.dumps({
    "source": "NOAA Global Historical Climatology Network daily (Menne et al. 2012, doi:10.1175/JTECH-D-11-00103.1)",
    "listed": date.today().isoformat(),
    "columns": ["id", "name", "lat", "lon", "elevation", "1 = maximum and minimum temperature, 2 = rain, 4 = mean temperature"],
    "stations": rows,
}, separators=(",", ":"), ensure_ascii=False))
print(len(rows), target.stat().st_size, [r for r in rows if r[0].startswith("BG")])
