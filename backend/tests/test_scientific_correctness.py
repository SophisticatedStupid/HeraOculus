"""Results that must hold whatever the sampling interval, units or class scheme."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from sklearn.metrics import cohen_kappa_score

from app.schemas import SpatialFdrRequest
from app.services import raster_service as rs
from app.services.bayesian_service import run_bayesian_mcmc
from app.services.spatial_fdr_service import run_spatial_fdr_analysis

TRUE_SLOPE = 0.1  # units per year


def _trend(freq: str, periods: int, seasonal: bool) -> tuple[list[str], list[float]]:
    index = pd.date_range("1960-01-01", periods=periods, freq=freq)
    years = (index - index[0]).days.to_numpy() / 365.25
    y = TRUE_SLOPE * years + np.random.default_rng(4).normal(0, 0.2, periods)
    if seasonal:
        y = y + 3 * np.sin(2 * np.pi * years)
    return index.strftime("%Y-%m-%d").tolist(), y.tolist()


@pytest.mark.parametrize(
    ("freq", "periods", "seasonal"), [("YS", 50, False), ("MS", 240, True), ("QS", 120, True), ("7D", 400, True)]
)
def test_bayesian_slope_is_per_calendar_year(freq, periods, seasonal):
    dates, values = _trend(freq, periods, seasonal)
    res = run_bayesian_mcmc(dates, values, chains=2, draws=400, burn_in=300)
    slope = res["parameters"]["slope_per_year"]
    assert abs(slope["mean"] - TRUE_SLOPE) < 0.02
    assert slope["hdi_95_low"] < TRUE_SLOPE + 0.01 and slope["hdi_95_high"] > TRUE_SLOPE - 0.01


def test_bayesian_gaps_are_measured_from_the_dates():
    """Dropping rows must not compress time, even when they are absent entirely."""
    dates, values = _trend("YS", 60, False)
    keep = [i for i in range(60) if not 15 <= i < 40]
    res = run_bayesian_mcmc([dates[i] for i in keep], [values[i] for i in keep], chains=2, draws=400, burn_in=300)
    assert abs(res["parameters"]["slope_per_year"]["mean"] - TRUE_SLOPE) < 0.02


def test_changepoint_date_uses_time_not_row_number():
    """Dense early sampling must not pull the reported date towards the start."""
    index = pd.DatetimeIndex(
        list(pd.date_range("1960-01-01", "1979-12-01", freq="MS")) + list(pd.date_range("1980-01-01", "2019-01-01", freq="YS"))
    )
    years = index.year + (index.month - 1) / 12
    y = np.where(years > 1995, (years - 1995) * 0.5, 0.0) + np.random.default_rng(1).normal(0, 0.1, len(index))
    res = run_bayesian_mcmc(
        index.strftime("%Y-%m").tolist(), y.tolist(), model_type="changepoint", chains=2, draws=600, burn_in=400
    )
    # Row fractions would report the 1970s. The slope priors pull a sharp break
    # slightly early, hence the tolerance.
    assert abs(int(res["estimated_changepoint_date"][:4]) - 1995) <= 4


def test_bayesian_rejects_duplicate_and_unreadable_dates():
    dates, values = _trend("MS", 24, False)
    with pytest.raises(ValueError, match="only once"):
        run_bayesian_mcmc([dates[0], *dates[:-1]], values)
    with pytest.raises(ValueError, match="Could not read date"):
        run_bayesian_mcmc(["spring", *dates[1:]], values)


def _sar_pair() -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(0)
    before = 0.08 * rng.gamma(8, 1 / 8, (80, 80))
    after = 0.08 * rng.gamma(8, 1 / 8, (80, 80))
    after[:, :40] *= 0.1  # a 10 dB drop over half the scene
    return before, after


def test_sar_result_is_the_same_in_decibels_and_linear_power():
    before, after = _sar_pair()
    linear = rs.compute_sar_change_detection(img_before=before, img_after=after)
    db = rs.compute_sar_change_detection(img_before=10 * np.log10(before), img_after=10 * np.log10(after))
    assert (linear["input_units"], db["input_units"]) == ("linear", "db")
    assert linear["summary"] == db["summary"]
    assert 45 < db["summary"]["pct_changed"] < 56


def test_sar_mixed_units_are_refused():
    before, after = _sar_pair()
    with pytest.raises(ValueError, match="same units"):
        rs.compute_sar_change_detection(img_before=before, img_after=10 * np.log10(after))
    with pytest.raises(ValueError, match="Choose decibels"):
        rs.compute_sar_change_detection(
            img_before=10 * np.log10(before), img_after=10 * np.log10(after), input_units="linear"
        )


def test_lulc_uses_every_class():
    rng = np.random.default_rng(2)
    before = rng.integers(1, 18, (120, 120)).astype(float)  # 17 IGBP classes
    after = np.where(rng.random(before.shape) < 0.5, rng.integers(1, 18, before.shape), before).astype(float)
    res = rs.compute_lulc_transitions(lulc_before=before, lulc_after=after, is_upload=True, pixel_area_km2=1.0)
    assert len(res["classes"]) == 17
    assert res["pct_changed"] == pytest.approx(100 * np.mean(before != after), abs=0.01)
    assert res["cohen_kappa"] == pytest.approx(cohen_kappa_score(before.ravel(), after.ravel()), abs=1e-4)
    assert np.sum(res["transition_matrix"]["area_km2"]) == pytest.approx(before.size, rel=1e-3)


def test_lulc_refuses_continuous_rasters():
    ramp = np.arange(400.0).reshape(20, 20)
    with pytest.raises(ValueError, match="classified maps"):
        rs.compute_lulc_transitions(lulc_before=ramp, lulc_after=ramp, is_upload=True)


def test_uploaded_cube_gets_no_invented_coordinates():
    cube = np.random.default_rng(0).normal(size=(15, 3, 4)).tolist()
    res = run_spatial_fdr_analysis(cube_input=cube, time_step_years=1.0)
    assert res["grid"]["latitudes"] is None and res["grid"]["longitudes"] is None
    assert res["autocorrelation"]["temporal_correction"] == "ar1"
    assert SpatialFdrRequest().temporal_autocorr_correction == "ar1"


def test_gev_intervals_follow_scale_and_skew():
    from app.services.extreme_service import run_extreme_value_analysis
    from app.services.gev_intervals import gev_profile_intervals

    x = np.random.default_rng(5).gumbel(30, 4, 35)
    start = (float(x.mean()), float(x.std()), 0.05)
    base = np.array(gev_profile_intervals(x, start, [0.1, 0.01]), dtype=float)
    # Changing units must change the interval by exactly the same rule.
    scaled = gev_profile_intervals(1000 * x - 7, (1000 * start[0] - 7, 1000 * start[1], 0.05), [0.1, 0.01])
    np.testing.assert_allclose(np.array(scaled, dtype=float), 1000 * base - 7, rtol=1e-3)

    out = run_extreme_value_analysis(list(x), dates=[str(1980 + i) for i in range(35)], return_periods=[1.0, 10.0, 100.0])
    assert out["ci_method"] == "profile_likelihood"
    never, ten, hundred = out["return_levels"]
    assert never["ci95_low"] is None and never["ci95_high"] is None  # exceeded every year: not a level
    assert ten["ci95_low"] < ten["return_level"] < ten["ci95_high"]
    # The upper side is the uncertain one.
    assert hundred["ci95_high"] - hundred["return_level"] > hundred["return_level"] - hundred["ci95_low"]
    assert gev_profile_intervals(np.ones(20), (1.0, 1.0, 0.0), [0.1]) == [(None, None)]
