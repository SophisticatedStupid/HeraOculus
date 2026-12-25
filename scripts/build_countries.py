#!/usr/bin/env python3
"""Convert the Natural Earth country shapefile to the GeoJSON the map loads.

    pip install pyshp shapely
    python scripts/build_countries.py

The shapefile is public/data/ne_50m_admin_0_countries.zip, version 5.1.1, from
https://naturalearth.s3.amazonaws.com/50m_cultural/ne_50m_admin_0_countries.zip
(public domain, https://www.naturalearthdata.com/about/terms-of-use/).
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import shapefile
from shapely.geometry import MultiPolygon, shape

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
EARTH_RADIUS_KM = 6371.0


def ring_area_km2(ring) -> float:
    """Unsigned area on a sphere: exact for edges that are straight in longitude and sin(latitude)."""
    total = 0.0
    for (x1, y1), (x2, y2) in zip(ring[:-1], ring[1:]):
        total += math.radians(x2 - x1) * (math.sin(math.radians(y1)) + math.sin(math.radians(y2))) / 2
    return abs(total) * EARTH_RADIUS_KM**2


def main() -> None:
    features = []
    with shapefile.Reader(str(DATA / "ne_50m_admin_0_countries.zip"), encoding="utf-8") as reader:
        for item in reader.iterShapeRecords():
            rec = item.record.as_dict()
            geometry = shape(item.shape.__geo_interface__)
            parts = list(geometry.geoms) if isinstance(geometry, MultiPolygon) else [geometry]
            polygons = []
            for part in parts:
                rings = [[[round(x, 3), round(y, 3)] for x, y in ring.coords] for ring in (part.exterior, *part.interiors)]
                polygons.append([r for r in rings if len({tuple(p) for p in r}) >= 3])
            polygons = [p for p in polygons if p]
            size = lambda p: ring_area_km2(p[0]) - sum(ring_area_km2(h) for h in p[1:])
            polygons.sort(key=size, reverse=True)  # the map zooms to the first one
            features.append({
                "type": "Feature",
                "properties": {
                    "id": rec["ADM0_A3"],
                    "name": rec["NAME_LONG"],
                    "label": [round(rec["LABEL_Y"], 3), round(rec["LABEL_X"], 3)],
                    "areaKm2": round(sum(size(p) for p in polygons), 1),
                },
                "geometry": {"type": "MultiPolygon", "coordinates": polygons},
            })
    features.sort(key=lambda f: f["properties"]["name"])
    assert len({f["properties"]["id"] for f in features}) == len(features)
    target = DATA / "countries.geojson"
    target.write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(features)} countries and territories, {target.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
