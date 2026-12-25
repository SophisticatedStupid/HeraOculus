#!/usr/bin/env python3
"""Build the states/provinces and districts files that the map loads one country at a time.

    pip install pyshp shapely duckdb requests
    python scripts/build_regions.py ne_10m_admin_1_states_provinces.zip WORK_DIR

States: Natural Earth 1:10m admin-1 (public domain), from
https://naturalearth.s3.amazonaws.com/10m_cultural/ne_10m_admin_1_states_provinces.zip
Districts: geoBoundaries gbOpen ADM2 (Runfola et al. 2020), each layer under the
licence of its own source, read from
https://huggingface.co/datasets/museado/geoboundaries-duckdb
Outlines are simplified to about 1 km, far finer than the 50 km climate grid.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import duckdb
import requests
import shapefile
from build_countries import DATA, ring_area_km2
from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.validation import make_valid

HF = "https://huggingface.co/datasets/museado/geoboundaries-duckdb/resolve/main"
NATURAL_EARTH = {"source": "Natural Earth 1:10m admin-1 states and provinces", "licence": "Public domain"}


def polygons_of(geometry, tolerance: float) -> list:
    geometry = make_valid(geometry.simplify(tolerance)) if geometry.area > 25 * tolerance**2 else geometry
    parts = [g for g in getattr(geometry, "geoms", [geometry]) if isinstance(g, (Polygon, MultiPolygon))]
    parts = [p for g in parts for p in getattr(g, "geoms", [g])]
    out = []
    for part in parts:
        rings = [[[round(x, 3), round(y, 3)] for x, y in ring.coords] for ring in (part.exterior, *part.interiors)]
        rings = [r for r in rings if len({tuple(p) for p in r}) >= 3 and ring_area_km2(r) > 0]
        if rings and len({tuple(p) for p in [[round(x, 3), round(y, 3)] for x, y in part.exterior.coords]}) >= 3:
            out.append(rings)
    size = lambda p: ring_area_km2(p[0]) - sum(ring_area_km2(h) for h in p[1:])
    out.sort(key=size, reverse=True)
    if not out:
        return []
    # Specks far smaller than a grid cell add bytes, not information.
    total = sum(map(size, out))
    return [p for i, p in enumerate(out) if i == 0 or size(p) > max(1, total * 0.0005)]


def area(ident: str, name: str, geometry, tolerance: float) -> dict | None:
    polygons = polygons_of(geometry, tolerance)
    if not polygons:
        return None
    point = Polygon(polygons[0][0]).buffer(0).representative_point()
    km2 = sum(ring_area_km2(p[0]) - sum(ring_area_km2(h) for h in p[1:]) for p in polygons)
    return {"id": ident, "name": name, "label": [round(point.y, 3), round(point.x, 3)], "areaKm2": round(km2, 1), "polygons": polygons}


def write(folder: str, country: str, meta: dict, areas: list) -> int:
    names: dict[str, int] = {}
    for a in areas:
        names[a["name"]] = names.get(a["name"], 0) + 1
    areas.sort(key=lambda a: a["name"])
    assert len({a["id"] for a in areas}) == len(areas), (country, "ids repeat")
    target = DATA / folder / f"{country}.json"
    target.parent.mkdir(exist_ok=True)
    return target.write_text(json.dumps({**meta, "areas": areas}, ensure_ascii=False, separators=(",", ":")))


def states(zip_path: str) -> dict:
    groups: dict[str, list] = {}
    with shapefile.Reader(zip_path, encoding="utf-8") as reader:
        for item in reader.iterShapeRecords():
            rec = item.record.as_dict()
            if item.shape.shapeType == 0 or not (rec["name"] or rec["name_en"]):
                continue
            found = area(f"{rec['adm0_a3']}.{rec['adm1_code']}", rec["name"] or rec["name_en"], shape(item.shape.__geo_interface__), 0.005)
            if found:
                groups.setdefault(rec["adm0_a3"], []).append(found)
    for country, areas in groups.items():
        write("admin1", country, NATURAL_EARTH, areas)
    return {c: len(a) for c, a in groups.items()}


def districts(work: Path, wanted: list[str]) -> dict:
    listing = requests.get(HF.replace("/datasets/", "/api/datasets/").replace("/resolve/main", "/tree/main"), params={"recursive": "true"}, timeout=60).json()
    files = {f["path"][:3].upper(): f for f in listing if f["path"].endswith(".duckdb") and len(f["path"]) == 10}
    world = work / "world.duckdb"
    if not world.exists():
        world.write_bytes(requests.get(f"{HF}/world.duckdb", timeout=600).content)
    db = duckdb.connect(str(world), read_only=True)
    columns = [c[0] for c in db.execute("select * from release limit 0").description]
    releases = [dict(zip(columns, row)) for row in db.execute("select * from release").fetchall()]
    out = {}
    for country in wanted:
        if country not in files:
            continue
        path = work / f"{country}.duckdb"
        if not path.exists() or path.stat().st_size != files[country]["size"]:
            path.write_bytes(requests.get(f"{HF}/{files[country]['path']}", timeout=600).content)
        con = duckdb.connect(str(path), read_only=True)
        names = [c[0] for c in con.execute("select * from boundary limit 0").description]
        rows = [dict(zip(names, r)) for r in con.execute("select * from boundary where level = 2").fetchall()]
        release = next((r for r in releases if country in map(str, r.values()) and str(r.get("level")) in ("2", "ADM2")), None)
        if len(rows) < 2 or release is None:
            continue
        areas = []
        for i, row in enumerate(rows):
            shapes = [Polygon(p[0], p[1:]) for p in row["coordinates"] if len(p[0]) >= 4]
            if shapes and (found := area(f"{country}.d{i + 1}", row["name"] or f"Unnamed {i + 1}", MultiPolygon(shapes) if len(shapes) > 1 else shapes[0], 0.01)):
                areas.append(found)
        meta = {
            "source": f"geoBoundaries gbOpen ADM2 ({release.get('source') or 'source not stated'}), as redistributed by museado/geoboundaries-duckdb",
            "licence": str(release.get("license") or "not stated"),
            "year": str(release.get("year") or release.get("year_represented") or ""),
        }
        size = write("admin2", country, meta, areas)
        out[country] = len(areas)
        print(country, len(areas), size, meta["licence"], meta["year"], flush=True)
    return out


def main() -> None:
    work = Path(sys.argv[2])
    work.mkdir(parents=True, exist_ok=True)
    known = {f["properties"]["id"] for f in json.loads((DATA / "countries.geojson").read_text())["features"]}
    first = {c: n for c, n in states(sys.argv[1]).items() if c in known}
    second = districts(work, sys.argv[3].split(",") if len(sys.argv) > 3 else sorted(known))
    (DATA / "regions.json").write_text(json.dumps({"admin1": first, "admin2": second}, separators=(",", ":")))


if __name__ == "__main__":
    main()
