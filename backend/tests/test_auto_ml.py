"""Automatic machine learning: fair splits, honest verdicts, clear errors."""

import json

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services import auto_ml_service as ml
from app.services.auto_ml_service import run_auto_ml


def monthly(n, start=1990):
    return [f"{start + i // 12}-{i % 12 + 1:02d}" for i in range(n)]


def ar1(rng, n, phi):
    x = np.zeros(n + 100)
    for i in range(1, n + 100):
        x[i] = phi * x[i - 1] + rng.standard_normal() * np.sqrt(1 - phi**2)
    return x[100:]


@pytest.fixture
def signal():
    rng = np.random.default_rng(1)
    a, b = rng.standard_normal((2, 240))
    return {"a": a.tolist(), "b": b.tolist(), "y": (3 * a + 0.5 * rng.standard_normal(240)).tolist()}


def test_finds_a_real_relationship(signal):
    r = run_auto_ml(signal, "y")
    assert (r["task"], r["split"], r["verdict"]) == ("regression", "random", "better")
    assert r["metrics"]["r2"] > 0.9
    assert r["importance"][0]["feature"] == "a"
    assert r["n_train"] + r["n_test"] == 240


def test_reported_scores_match_the_reported_predictions(signal):
    r = run_auto_ml(signal, "y")
    actual, predicted = (np.array([p[k] for p in r["test_predictions"]]) for k in ("actual", "predicted"))
    assert r["metrics"]["rmse"] == pytest.approx(np.sqrt(np.mean((actual - predicted) ** 2)))
    assert r["metrics"]["r2"] == pytest.approx(1 - np.mean((actual - predicted) ** 2) / np.var(actual))

    signal["y"] = ["high" if v > 0 else "low" for v in signal["y"]]
    r = run_auto_ml(signal, "y")
    right = np.mean([p["actual"] == p["predicted"] for p in r["test_predictions"]])
    assert r["metrics"]["accuracy_pct"] == pytest.approx(100 * right)
    counts = np.array(r["confusion"]["counts"])
    assert np.trace(counts) / counts.sum() == pytest.approx(right)
    recall = np.diag(counts) / counts.sum(axis=1)
    assert r["metrics"]["balanced_accuracy_pct"] == pytest.approx(100 * recall.mean())


def test_dates_put_the_test_after_all_training(signal):
    dates = monthly(240)
    order = np.random.default_rng(0).permutation(240)  # file order must not matter
    shuffled = {k: [v[i] for i in order] for k, v in signal.items()}
    r = run_auto_ml(shuffled, "y", dates=[dates[i] for i in order])
    assert r["split"] == "time"
    assert sorted(p["date"] for p in r["test_predictions"]) == dates[192:]
    assert ml.SEASON_LABEL in r["features"]


@pytest.mark.parametrize("kind", ["time", "spatial", "group"])
def test_folds_never_share_a_date_area_or_group(kind):
    rng = np.random.default_rng(0)
    units = rng.integers(0, 40, 400).astype(float)
    y = rng.standard_normal(400)
    for train, test in [ml._hold_out(kind, y, units, "regression"), *ml._folds(kind, y, units, "regression", 4)]:
        assert not set(units[train]) & set(units[test])
        if kind == "time":
            assert units[train].max() < units[test].min()


def test_area_split_exposes_a_model_that_only_memorised_places():
    """A smooth random map is easy to copy from neighbours and hard to predict elsewhere."""
    rng = np.random.default_rng(3)
    lat, lon = rng.uniform(0, 10, (2, 500))
    distance = np.hypot(lat[:, None] - lat, lon[:, None] - lon)
    y = np.linalg.cholesky(np.exp(-((distance / 1.0) ** 2)) + 1e-6 * np.eye(500)) @ rng.standard_normal(500)
    table = {"lat": lat.tolist(), "lon": lon.tolist(), "y": y.tolist()}
    fair = run_auto_ml(table, "y", latitude="lat", longitude="lon")
    naive = run_auto_ml(table, "y", latitude="lat", longitude="lon", split="random")
    assert fair["split"] == "spatial"
    assert naive["metrics"]["r2"] > fair["metrics"]["r2"] + 0.3


def test_noise_is_rarely_called_a_success():
    """Unrelated, persistent series: the verdict must hold up although neighbouring months are alike."""
    verdicts = []
    for seed in range(16):
        rng = np.random.default_rng(seed)
        table = {name: ar1(rng, 240, 0.7).tolist() for name in ("a", "b", "y")}
        verdicts.append(run_auto_ml(table, "y", dates=monthly(240))["verdict"])
    assert verdicts.count("better") <= 2


def test_a_seasonal_target_must_beat_the_seasonal_guess():
    rng = np.random.default_rng(5)
    season = 10 * np.sin(2 * np.pi * np.arange(360) / 12)
    r = run_auto_ml({"noise": rng.standard_normal(360).tolist(), "y": (season + rng.standard_normal(360)).tolist()}, "y", dates=monthly(360))
    assert r["baseline"] == "The usual value for the month"
    assert r["metrics"]["r2"] > 0.9  # impressive, yet no better than knowing the month
    assert r["verdict"] != "better"


def test_warns_when_a_predictor_gives_the_answer_away(signal):
    signal["y_in_other_units"] = [1.8 * v + 32 for v in signal["y"]]
    assert "y_in_other_units almost gives the answer away" in run_auto_ml(signal, "y")["cautions"][0]
    signal["class"] = ["high" if v > 0 else "low" for v in signal["y"]]
    assert any("y, y_in_other_units almost" in c for c in run_auto_ml(signal, "class")["cautions"])


def test_uneven_classes_are_flagged(signal):
    rng = np.random.default_rng(2)
    signal["rare"] = np.where(rng.uniform(size=240) < 0.1, "flood", "no flood").tolist()
    r = run_auto_ml(signal, "rare", ["a", "b"])
    assert any("balanced accuracy" in c for c in r["cautions"])
    assert r["metrics"]["balanced_accuracy_pct"] < 60 < r["metrics"]["accuracy_pct"]


def test_predicts_rows_with_a_blank_target(signal):
    a = signal["a"]
    signal["y"][:5] = [None] * 5
    r = run_auto_ml(signal, "y")
    assert [p["row"] for p in r["new_predictions"]] == [1, 2, 3, 4, 5]
    assert all(p["row"] > 5 for p in r["test_predictions"])
    assert [p["predicted"] for p in r["new_predictions"]] == pytest.approx([3 * v for v in a[:5]], abs=1.5)


def test_handles_text_missing_cells_and_ids(signal):
    rng = np.random.default_rng(0)
    signal["soil"] = rng.choice(["clay", "sand", None], 240).tolist()
    signal["station"] = [f"S{i}" for i in range(240)]
    signal["b"][3] = None
    r = run_auto_ml(signal, "y")
    assert "soil" in r["features"] and "station" not in r["features"]
    assert any("station" in n for n in r["notes"])


def test_same_input_same_answer(signal):
    assert run_auto_ml(signal, "y") == run_auto_ml(signal, "y")


@pytest.mark.parametrize(
    ("change", "kwargs", "message"),
    [
        ({"y": [1.0] * 240}, {"task": "regression"}, "never changes"),
        ({"y": ["a"] * 240}, {}, "only one category"),
        ({"y": ["a"] * 235 + ["b"] * 5}, {}, "at least 10 rows"),
        ({"y": [None] * 200 + [1.0] * 40}, {}, "At least 50 rows"),
        ({"y": ["a", "b"] * 120}, {"task": "regression"}, "contains text"),
        ({"y": ["a"] * 200 + ["b"] * 40}, {"dates": monthly(240)}, "only in the test rows"),
        ({}, {"split": "time"}, "needs a date column"),
        ({}, {"dates": ["2020-13"] * 240}, "Dates must be written"),
        ({"g": ["x", "y"] * 120}, {"group": "g"}, "at least 5 are needed"),
        ({}, {"features": ["nope"]}, "not in the data"),
    ],
)
def test_clear_errors(signal, change, kwargs, message):
    with pytest.raises(ValueError, match=message):
        run_auto_ml({**signal, **change}, "y", **kwargs)


def test_endpoint(signal):
    client = TestClient(app)
    signal["kind"] = [1 if v > 0 else 0 for v in signal["y"]]
    response = client.post("/api/v1/ml/auto", json={"columns": signal, "target": "kind", "features": ["a", "b"], "dates": monthly(240)})
    assert response.status_code == 200, response.text
    body = json.loads(response.text, parse_constant=lambda c: pytest.fail(f"invalid JSON number {c}"))
    assert body["confusion"]["labels"] == ["0", "1"]
    bad = client.post("/api/v1/ml/auto", json={"columns": signal, "target": "missing"})
    assert bad.status_code == 400 and "not in the data" in bad.json()["detail"]


# ---------------------------------------------------------------- past values, ranges, trust, background jobs


@pytest.fixture
def persistent():
    rng = np.random.default_rng(3)
    y = ar1(rng, 360, 0.8)
    return {"y": y.tolist(), "noise": rng.standard_normal(360).tolist()}


def test_past_values_make_a_persistent_series_predictable(persistent):
    dates = monthly(360)
    without = run_auto_ml(persistent, "y", dates=dates)
    with_past = run_auto_ml(persistent, "y", dates=dates, past_steps=2, only_past=True)
    assert with_past["metrics"]["r2"] > without["metrics"]["r2"] + 0.3
    assert with_past["importance"][0]["feature"] == "y, 1 month earlier"
    assert "noise" not in with_past["features"]  # a forecast uses nothing from the same date
    assert ml.LAST_VALUE in [m["name"] for m in with_past["models"]]


def test_a_random_walk_does_not_beat_the_last_value():
    """Without this comparison every slowly changing series looks predictable."""
    better = 0
    for seed in range(12):
        y = np.cumsum(np.random.default_rng(seed).standard_normal(240))
        better += run_auto_ml({"y": y.tolist()}, "y", dates=monthly(240), past_steps=3, only_past=True)["verdict"] == "better"
    assert better <= 1


def test_past_values_follow_dates_not_rows():
    dates = [d for i, d in enumerate(monthly(120)) if i != 60]
    when = ml._parse_dates(dates)
    values = pd.Series(np.arange(120, dtype=float)[np.arange(120) != 60])
    past, unit = ml._past_values({"v": values}, when, None, [1, 12])
    assert unit == "month"
    assert past["v, 1 month earlier"].iloc[5] == 4
    assert np.isnan(past["v, 1 month earlier"].iloc[60])  # the month before is missing: no value, not a wrong one
    assert past["v, 12 months earlier"].iloc[100] == values.iloc[100] - 12
    two = pd.Series(list(range(119)) * 2, dtype=float)
    with pytest.raises(ValueError, match="share a date"):
        ml._past_values({"v": two}, ml._parse_dates(dates * 2), None, [1])
    past, _ = ml._past_values({"v": two}, ml._parse_dates(dates * 2), np.repeat([0, 1], 119), [1])
    assert np.isnan(past.iloc[119, 0]) and past.iloc[120, 0] == 0  # a station never sees another station's past


def test_past_values_refuse_a_leaking_split(persistent):
    with pytest.raises(ValueError, match="would give the answer away"):
        run_auto_ml(persistent, "y", dates=monthly(360), past_steps=1, split="random")
    with pytest.raises(ValueError, match="date column"):
        run_auto_ml(persistent, "y", past_steps=1)


def test_ranges_hold_about_nine_times_in_ten():
    held = []
    for seed in range(12):
        rng = np.random.default_rng(seed)
        a = rng.standard_normal(300)
        held.append(run_auto_ml({"a": a.tolist(), "y": (a + rng.standard_normal(300)).tolist()}, "y")["ranges"]["held_pct"])
    assert 86 < np.mean(held) < 95


def test_ranges_belong_to_the_predictions(signal):
    r = run_auto_ml(signal, "y")
    inside = [p["low"] <= p["actual"] <= p["high"] for p in r["test_predictions"]]
    assert 100 * np.mean(inside) == pytest.approx(r["ranges"]["held_pct"])
    signal["y"] = ["high" if v > 0 else "low" for v in signal["y"]]
    r = run_auto_ml(signal, "y")
    inside = [p["actual"] in p["possible"] for p in r["test_predictions"]]
    assert 100 * np.mean(inside) == pytest.approx(r["ranges"]["held_pct"], abs=3)


def test_flags_rows_unlike_the_training_rows(signal):
    rng = np.random.default_rng(0)
    signal["place"] = rng.choice(["a", "a_b", "c"], 240).tolist()
    signal["a"] += [0.1, 40.0]
    signal["b"] += [0.1, 0.0]
    signal["place"] += ["a", "a"]
    signal["y"] += [None, None]
    r = run_auto_ml(signal, "y")
    assert [p["unfamiliar"] for p in r["new_predictions"]] == [False, True]
    assert r["trust"]["test_outside_pct"] < 15


def wait_for(client, job, seconds=90):
    import time

    for _ in range(seconds * 5):
        state = client.get(f"/api/v1/ml/jobs/{job}").json()
        if state["state"] not in ("queued", "running"):
            return state
        time.sleep(0.2)
    raise AssertionError(f"job did not finish: {state}")


def test_background_job(signal, tmp_path, monkeypatch):
    import gzip

    from app.services import jobs

    monkeypatch.setattr(jobs, "ROOT", tmp_path / "jobs")
    client = TestClient(app)
    body = json.dumps({"columns": signal, "target": "y"}).encode()
    started = client.post("/api/v1/ml/jobs", content=gzip.compress(body), headers={"content-type": "application/gzip"})
    assert started.status_code == 202
    state = wait_for(client, started.json()["job"])
    assert state["state"] == "done", state
    assert state["result"]["metrics"] == json.loads(json.dumps(run_auto_ml(signal, "y")))["metrics"]

    failed = client.post("/api/v1/ml/jobs", content=json.dumps({"columns": signal, "target": "nope"}))
    assert wait_for(client, failed.json()["job"])["message"] == 'The target column "nope" is not in the data.'

    second = client.post("/api/v1/ml/jobs", content=body).json()["job"]
    assert client.post(f"/api/v1/ml/jobs/{second}/cancel").json() == {"cancelled": True}
    assert wait_for(client, second)["state"] == "cancelled"

    assert client.get("/api/v1/ml/jobs/unknown").status_code == 404
    assert client.get("/api/v1/ml/jobs/" + "a" * 32).status_code == 404
    assert client.post("/api/v1/ml/jobs", content=b"nonsense", headers={"content-type": "application/gzip"}).status_code == 400


def test_a_small_file_cannot_unpack_into_a_huge_one(monkeypatch):
    import gzip

    from app.routers import auto_ml

    monkeypatch.setattr(auto_ml, "MAX_UNCOMPRESSED", 1_000_000)
    bomb = gzip.compress(b"0" * 20_000_000)
    assert len(bomb) < 100_000
    answer = TestClient(app).post("/api/v1/ml/jobs", content=bomb, headers={"content-type": "application/gzip"})
    assert answer.status_code == 413
