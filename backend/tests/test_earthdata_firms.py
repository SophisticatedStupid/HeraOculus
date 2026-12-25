"""Tests for NetCDF4 upload inspect/extract, vertical profiles, trace gases & FIRMS resilience."""

from __future__ import annotations

import os
import tempfile

import numpy as np
import requests
import xarray as xr
from fastapi.testclient import TestClient

from app.main import app
from app.schemas import FirmsQueryRequest
from app.services import firms_service

client = TestClient(app)


def test_netcdf_inspect_and_extract_roundtrip():
    dates = [f"2020-{m:02d}-01" for m in range(1, 13)] + [f"2021-{m:02d}-01" for m in range(1, 13)]
    lats = np.array([75.0, 77.5, 80.0])
    lons = np.array([10.0, 15.0, 20.0])
    data = np.linspace(260.0, 275.0, 24 * 3 * 3).reshape(24, 3, 3)

    ds = xr.Dataset(
        {
            "t2m": (
                ("time", "lat", "lon"),
                data,
                {"units": "K", "long_name": "2-meter Air Temperature"},
            )
        },
        coords={"time": dates, "lat": lats, "lon": lons},
        attrs={"title": "HeraOculus NetCDF Test Cube"},
    )

    fd, path = tempfile.mkstemp(suffix=".nc")
    os.close(fd)
    try:
        ds.to_netcdf(path, engine="netcdf4")
        with open(path, "rb") as f:
            nc_bytes = f.read()
    finally:
        if os.path.exists(path):
            os.remove(path)

    insp = client.post(
        "/api/v1/earthdata/netcdf/inspect",
        files={"file": ("svalbard_t2m.nc", nc_bytes, "application/x-netcdf")},
    )
    assert insp.status_code == 200
    meta = insp.json()
    assert meta["dims"]["time"] == 24
    assert meta["variables"][0]["name"] == "t2m"
    assert meta["variables"][0]["units"] == "K"

    ext = client.post(
        "/api/v1/earthdata/netcdf/extract",
        data={"variable": "t2m", "target_lat": "77.5", "target_lon": "15.0"},
        files={"file": ("svalbard_t2m.nc", nc_bytes, "application/x-netcdf")},
    )
    assert ext.status_code == 200
    body = ext.json()
    assert body["provenance"]["tier"] == "user_upload"
    assert len(body["series"]) == 24
    assert body["has_spatial_cube"] is True


def test_vertical_profile_and_trace_gas_endpoints():
    vp = client.post(
        "/api/v1/earthdata/vertical-profile",
        json={"lat": 78.0, "lon": 15.0, "start_year": 2003, "end_year": 2024, "product": "AIRS3STM"},
    )
    assert vp.status_code == 200
    vp_data = vp.json()
    levels = vp_data["profile_by_pressure"]
    assert len(levels) == 12
    # Lower troposphere should show warming trend while upper stratosphere cools
    assert levels[0]["trend_c_per_decade"] > 0
    assert levels[-1]["trend_c_per_decade"] < 0

    tg = client.post(
        "/api/v1/earthdata/trace-gases",
        json={"gas": "CH4", "lat": 68.0, "lon": 25.0, "start_year": 2019, "end_year": 2024},
    )
    assert tg.status_code == 200
    tg_data = tg.json()
    assert tg_data["gas"] == "CH4"
    assert len(tg_data["values"]) == 72


FIRE_BOX = {"west": -125.0, "south": 32.0, "east": -114.0, "north": 42.0, "region_label": "California"}


class _Answer:
    def __init__(self, text: str = "", payload: dict | None = None) -> None:
        self.text, self._payload = text, payload

    def raise_for_status(self) -> None:
        pass

    def json(self) -> dict | None:
        return self._payload


def _fires(monkeypatch, get, key: str | None) -> dict:
    monkeypatch.setattr(firms_service.requests, "get", get)
    monkeypatch.setattr(firms_service.auth_store, "get_firms_map_key", lambda: key)
    resp = client.post("/api/v1/firms/fires", json=FIRE_BOX)
    assert resp.status_code == 200
    return resp.json()


def test_firms_says_no_data_instead_of_inventing_fires(monkeypatch):
    def down(url, **_):
        raise requests.ConnectionError(f"cannot reach {url}")

    for key in (None, "secret-map-key"):
        body = _fires(monkeypatch, down, key)
        assert set(body) == {"status", "message"}
        assert body["status"] == "unavailable"
        assert "does not mean that there are no fires in California" in body["message"]
        assert "secret-map-key" not in str(body)


def test_firms_answer_that_is_no_table_is_not_zero_fires(monkeypatch):
    def get(url, **_):
        return _Answer("<html>maintenance</html>") if "firms" in url else _Answer(payload={"events": []})

    assert _fires(monkeypatch, get, "k")["status"] == "unavailable"


def test_firms_real_answers_stay_available(monkeypatch):
    header = "latitude,longitude,bright_ti4,acq_date,acq_time,satellite,confidence,frp,daynight"
    none = _fires(monkeypatch, lambda url, **_: _Answer(header), "k")
    assert (none["status"], none["summary"]["total_detections"]) == ("available", 0)
    one = _fires(monkeypatch, lambda url, **_: _Answer(f"{header}\n38.5,-120.1,330,2026-12-20,0912,N20,h,12.5,N"), "k")
    assert (one["status"], one["hotspots"][0]["frp_mw"]) == ("available", 12.5)

    event = {"title": "Pine Fire", "geometry": [{"coordinates": [-120, 38], "date": "2026-12-20T09:00:00Z"}]}
    listed = _fires(monkeypatch, lambda url, **_: _Answer(payload={"events": [event]}), None)
    assert (listed["status"], listed["hotspots"][0]["title"]) == ("available", "Pine Fire")


def test_firms_offers_only_satellites_that_still_send_fires():
    box = {"west": -125.0, "south": 32.0, "east": -114.0, "north": 42.0}
    assert FirmsQueryRequest(**box).source == "VIIRS_NOAA20_NRT"
    assert FirmsQueryRequest(**box, source="VIIRS_NOAA21_NRT").source == "VIIRS_NOAA21_NRT"
    assert client.post("/api/v1/firms/fires", json={**box, "source": "VIIRS_SNPP_NRT"}).status_code == 422
