"""Flood mapping on speckled scenes where the truth is known."""

import base64

import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from rasterio.transform import from_origin

from app.main import app
from app.services.raster.flood import FLOOD, NO_DATA, PERMANENT, map_flood

SIZE = 240
rows, cols = np.mgrid[:SIZE, :SIZE]
RIVER = np.abs(cols - 60) < 12
NEW = (rows > 80) & (rows < 200) & (cols > 90) & (cols < 190)


def scene(water, seed, land_db=-14.0, water_db=-27.0):
    looks = np.random.default_rng(seed).gamma(5, 1 / 5, (SIZE, SIZE))
    return 10 ** (np.where(water, water_db, land_db) / 10) * looks


def save(path, image, db=True, crs="EPSG:32646", transform=None):
    data = 10 * np.log10(np.maximum(image, 1e-9)) if db else image
    with rasterio.open(path, "w", driver="GTiff", height=SIZE, width=SIZE, count=1, dtype="float32", crs=crs,
                       transform=transform or from_origin(300000, 2700000, 20, 20), nodata=-9999) as out:
        out.write(data.astype("float32"), 1)
    return str(path)


def classes(result):
    with rasterio.MemoryFile(base64.b64decode(result["geotiff"])) as memory, memory.open() as src:
        return src.read(1), src.crs


@pytest.mark.parametrize("db", [True, False])
def test_finds_the_new_flood_and_keeps_the_river_apart(tmp_path, db):
    r = map_flood(save(tmp_path / "a.tif", scene(RIVER, 1), db), save(tmp_path / "b.tif", scene(RIVER | NEW, 2), db))
    grid, crs = classes(r)
    assert crs.to_epsg() == 32646
    assert np.mean((grid == FLOOD) == NEW) > 0.97
    assert np.mean((grid == PERMANENT) == RIVER) > 0.97
    # Averaging blurs the edge, so the area comes out slightly small.
    truth = NEW.sum() * 400 / 1e6
    assert r["flood_km2"] == pytest.approx(truth, rel=0.1)
    assert r["flood_range_km2"][0] <= r["flood_km2"] <= r["flood_range_km2"][1]
    assert not r["cautions"]


def test_no_flood_gives_no_area(tmp_path):
    r = map_flood(save(tmp_path / "a.tif", scene(RIVER, 1)), save(tmp_path / "b.tif", scene(RIVER, 2)))
    assert r["flood_pct"] < 0.1


def test_the_picture_lies_where_the_flood_is(tmp_path):
    from pyproj import Transformer

    r = map_flood(save(tmp_path / "a.tif", scene(RIVER, 1)), save(tmp_path / "b.tif", scene(RIVER | NEW, 2)))
    (south, west), (north, east) = r["bounds"]
    lon, lat = Transformer.from_crs(32646, 4326, always_xy=True).transform(300000 + 140 * 20, 2700000 - 140 * 20)
    import io

    from PIL import Image

    picture = np.array(Image.open(io.BytesIO(base64.b64decode(r["picture"].split(",")[1]))))
    pixel = picture[int((north - lat) / (north - south) * picture.shape[0]), int((lon - west) / (east - west) * picture.shape[1])]
    assert tuple(pixel) == (57, 135, 229, 215)


def test_missing_data_is_not_flood(tmp_path):
    before, during = scene(RIVER, 1), scene(RIVER | NEW, 2)
    path = save(tmp_path / "b.tif", during)
    with rasterio.open(path, "r+") as out:
        data = out.read(1)
        data[150:, :] = -9999
        out.write(data, 1)
    r = map_flood(save(tmp_path / "a.tif", before), path)
    grid, _ = classes(r)
    assert (grid[150:] == NO_DATA).all()
    assert r["flood_km2"] == pytest.approx(NEW[:150].sum() * 400 / 1e6, rel=0.1)


def test_warns_about_scenes_that_do_not_match(tmp_path):
    r = map_flood(save(tmp_path / "a.tif", scene(RIVER, 1)), save(tmp_path / "b.tif", scene(RIVER, 2, land_db=-17)))
    assert any("may not be comparable" in c for c in r["cautions"])


def test_refuses_uncalibrated_numbers(tmp_path):
    a, b = (save(tmp_path / f"{n}.tif", scene(RIVER, n) * 1e6, db=False) for n in (1, 2))
    with pytest.raises(ValueError, match="calibrated"):
        map_flood(a, b)


def test_endpoint(tmp_path):
    a, b = save(tmp_path / "a.tif", scene(RIVER, 1)), save(tmp_path / "b.tif", scene(RIVER | NEW, 2))
    client = TestClient(app)
    with open(a, "rb") as fa, open(b, "rb") as fb:
        r = client.post("/api/v1/rasters/flood", files={"before_file": ("a.tif", fa), "during_file": ("b.tif", fb)}, data={"polarization": "vh"})
    assert r.status_code == 200, r.text
    assert r.json()["flood_km2"] > 1
    bad = client.post("/api/v1/rasters/flood", files={"before_file": ("a.tif", b"x" * 100), "during_file": ("b.tif", b"y" * 100)})
    assert 400 <= bad.status_code < 500
