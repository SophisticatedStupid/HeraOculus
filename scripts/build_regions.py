#!/usr/bin/env python3
"""Build the states, districts and river basins that the map loads one country or continent at a time.

    pip install pyshp shapely pyarrow
    python scripts/build_regions.py ne_10m_admin_1_states_provinces.zip WORK_DIR BasinATLAS_v10_lev05.shp ne_10m_rivers_lake_centerlines.zip

States and river names: Natural Earth 1:10m (public domain), from
https://naturalearth.s3.amazonaws.com/10m_cultural/ and .../10m_physical/
Districts: Overture Maps divisions of subtype "county", the level under the
region (ODbL 1.0), read from its public bucket; about 5 GB are streamed once.
Basins: BasinATLAS 1.0 (CC BY 4.0), file 20087237 of
https://doi.org/10.6084/m9.figshare.9890531 (only level 5 is needed).
Outlines are simplified to 1-2 km, far finer than the 50 km climate grid.
"""

from __future__ import annotations

import json
import os
import pickle
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pyarrow.fs as fs
import pyarrow.parquet as pq
import shapefile
from build_countries import DATA, ring_area_km2
from shapely import STRtree, wkb
from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

OVERTURE = "2026-12-16.0"
CONTINENTS = {"1": "af", "2": "eu", "3": "si", "4": "as", "5": "au", "6": "sa", "7": "na", "8": "ar", "9": "gr"}
# Codes that Natural Earth states give differently.
EXTRA_CODES = {"FR": "FRA", "NO": "NOR", "XK": "KOS", "GB": "GBR", "PS": "PSX", "SS": "SDS", "EH": "SAH", "TW": "TWN"}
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


def overture_rows(work: Path) -> list[tuple]:
    """(country, name, id, shape) of every second-level division on land, kept in WORK_DIR after the first run."""
    kept = work / "districts.pickle"
    if kept.exists():
        return pickle.loads(kept.read_bytes())
    s3 = fs.S3FileSystem(anonymous=True, region="us-west-2", proxy_options=os.environ.get("HTTPS_PROXY"))
    base = f"overturemaps-us-west-2/release/{OVERTURE}/theme=divisions/type=division_area/"
    jobs = [(f.path, i) for f in s3.get_file_info(fs.FileSelector(base)) for i in range(pq.ParquetFile(s3.open_input_file(f.path)).num_row_groups)]

    def read(job: tuple[str, int]) -> list[tuple]:
        path, group = job
        file = pq.ParquetFile(s3.open_input_file(path))
        wanted = [i for i, (kind, land) in enumerate(zip(*(c.to_pylist() for c in file.read_row_group(group, columns=["subtype", "is_land"]).columns))) if kind == "county" and land]
        if not wanted:
            return []
        rows = file.read_row_group(group, columns=["country", "names", "division_id", "geometry"]).take(wanted).to_pylist()
        out = []
        for row in rows:
            names = row["names"] or {}
            english = dict(names.get("common") or []).get("en")
            geometry = wkb.loads(row["geometry"])
            # Two hundred metres here only saves memory; `area` simplifies further.
            out.append((row["country"], english or names.get("primary"), row["division_id"], geometry.simplify(0.002)))
        return out

    with ThreadPoolExecutor(4) as pool:
        rows = [r for part in pool.map(read, jobs) for r in part]
    kept.write_bytes(pickle.dumps(rows))
    return rows


def districts(work: Path, iso3: dict[str, str]) -> dict:
    groups: dict[str, list] = {}
    for country, name, ident, geometry in overture_rows(work):
        code = iso3.get(country)
        tolerance = min(0.02, max(0.003, 0.03 * geometry.area**0.5))
        found = area(ident, name or "Unnamed", geometry, tolerance) if code else None
        if found:
            groups.setdefault(code, []).append(found)
    for old in (DATA / "admin2").glob("*.json"):
        old.unlink()
    out = {}
    for code, areas in sorted(groups.items()):
        if len(areas) < 2:
            continue
        # The number follows the permanent Overture id, so a link keeps its meaning while the set of districts stays the same.
        areas.sort(key=lambda a: a["id"])
        for i, a in enumerate(areas):
            a["id"] = f"{code}.d{i + 1}"
        write("admin2", code, {"source": f"Overture Maps divisions {OVERTURE} (OpenStreetMap contributors and others), second level", "licence": "ODbL 1.0"}, areas)
        out[code] = len(areas)
    return out


def basins(atlas: str, rivers: str) -> dict:
    """Whole river basins and level-5 sub-basins, named after the longest named river in them.

    A whole basin first gets the river of its outlet, so the Missouri does not name the Mississippi."""
    lines, names = [], []
    with shapefile.Reader(rivers, encoding="utf-8") as reader:
        for item in reader.iterShapeRecords():
            rec = {k.lower(): v for k, v in item.record.as_dict().items()}
            if item.shape.points and rec.get("name"):
                lines.append(shape(item.shape.__geo_interface__))
                names.append(rec.get("name_en") or rec["name"])
    tree = STRtree(lines)

    def river(geometry) -> str | None:
        length: dict[str, float] = {}
        for i in tree.query(geometry, predicate="intersects"):
            length[names[i]] = length.get(names[i], 0) + lines[i].intersection(geometry).length
        return max(length, key=length.get) if length and max(length.values()) > 0.2 else None

    parts: dict[str, list] = {}
    with shapefile.Reader(atlas) as reader:
        for item in reader.iterShapeRecords(fields=["HYBAS_ID", "MAIN_BAS", "SUB_AREA", "ORDER_"]):
            rec = item.record.as_dict()
            geometry = make_valid(shape(item.shape.__geo_interface__).simplify(0.01))
            parts.setdefault(CONTINENTS[str(rec["HYBAS_ID"])[0]], []).append((rec["HYBAS_ID"], rec["MAIN_BAS"], geometry))
    out = {}
    for old in (DATA / "basin").glob("*.json"):
        old.unlink()
    for code, items in parts.items():
        whole: dict[int, list] = {}
        outlet = {}
        for ident, main, geometry in items:
            whole.setdefault(main, []).append(geometry)
            if ident == main:
                outlet[main] = river(geometry)
        areas = []
        for main, shapes in whole.items():
            if len(shapes) > 1:
                joined = unary_union([s.buffer(0.01) for s in shapes]).buffer(-0.01)
                rivers_of = [r for r in dict.fromkeys((outlet.get(main), river(joined))) if r]
                found = area(f"basin.{code}.{main}w", f"{' / '.join(rivers_of) or f'Basin {main}'} (whole basin)", joined, 0.03)
                if found:
                    areas.append(found)
        for ident, main, geometry in items:
            if found := area(f"basin.{code}.{ident}", f"{name}, part {ident}" if (name := river(geometry)) else f"Basin {ident}", geometry, 0.02):
                areas.append(found)
        write("basin", code, {"source": "HydroBASINS level 5 in BasinATLAS 1.0 (Lehner & Grill 2013; Linke et al. 2019), named with Natural Earth rivers", "licence": "CC BY 4.0"}, areas)
        out[code] = len(areas)
    return out


def main() -> None:
    work = Path(sys.argv[2])
    work.mkdir(parents=True, exist_ok=True)
    known = {f["properties"]["id"] for f in json.loads((DATA / "countries.geojson").read_text())["features"]}
    first = {c: n for c, n in states(sys.argv[1]).items() if c in known}
    for file in (DATA / "admin1").glob("*.json"):
        if file.stem not in first:
            file.unlink()
    iso3 = {}
    with shapefile.Reader(sys.argv[1], encoding="utf-8") as reader:
        for rec in reader.iterRecords(fields=["iso_a2", "adm0_a3"]):
            iso3.setdefault(rec["iso_a2"], rec["adm0_a3"])
    iso3 = {two: three for two, three in iso3.items() if three in known} | {k: v for k, v in EXTRA_CODES.items() if v in known}
    second = {c: n for c, n in districts(work, iso3).items() if c in known}
    index = {"admin1": first, "admin2": second, "basin": basins(sys.argv[3], sys.argv[4])}
    (DATA / "regions.json").write_text(json.dumps(index, separators=(",", ":")))
    print({k: (len(v), sum(v.values())) for k, v in index.items()})


if __name__ == "__main__":
    main()
