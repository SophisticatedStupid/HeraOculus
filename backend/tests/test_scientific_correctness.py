"""Results that must hold whatever the sampling interval, units or class scheme."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from scipy import stats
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
    from app.services.return_level_intervals import gev_profile_intervals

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


def test_threshold_intervals_follow_scale_and_do_not_depend_on_chance():
    from app.services.extreme_service import run_extreme_value_analysis
    from app.services.return_level_intervals import gpd_profile_intervals

    y = np.random.default_rng(8).exponential(3, 120)
    base = np.array(gpd_profile_intervals(y, (3.0, 0.0), [20.0, 1000.0]), dtype=float)
    scaled = np.array(gpd_profile_intervals(1000 * y, (3000.0, 0.0), [20.0, 1000.0]), dtype=float)
    np.testing.assert_allclose(scaled, 1000 * base, rtol=1e-4)
    # At or below one event per exceedance the level is the threshold itself.
    assert gpd_profile_intervals(y, (3.0, 0.0), [1.0, 0.5]) == [(None, None)] * 2
    assert gpd_profile_intervals(np.zeros(10), (1.0, 0.0), [20.0]) == [(None, None)]

    x = np.random.default_rng(9).exponential(size=2000)
    dates = [str(d) for d in np.datetime64("2000-01-01") + np.arange(2000)]
    out = run_extreme_value_analysis(list(x), dates=dates, mode="gpd_pot", return_periods=[10.0, 100.0, 1e6])
    assert out["ci_method"] == "profile_likelihood"
    ten, hundred, rare = out["return_levels"]
    for level in (ten, hundred, rare):
        assert out["threshold"] < level["ci95_low"] < level["return_level"] < level["ci95_high"]
    assert hundred["ci95_high"] - hundred["return_level"] > hundred["return_level"] - hundred["ci95_low"]


def test_invalid_extreme_value_shape_is_flagged():
    from app.services.extreme_service import run_extreme_value_analysis

    y = stats.genpareto.rvs(0.1, size=8, random_state=np.random.default_rng(40))
    x = np.zeros(160)
    x[10::20] = y  # the top 5% are these eight values, well apart
    dates = [str(d) for d in np.datetime64("2000-01-01") + np.arange(x.size)]
    out = run_extreme_value_analysis(list(x), dates=dates, mode="gpd_pot", return_periods=[10.0])
    assert out["parameters"]["shape_xi"] < -1
    assert out["return_levels"][0]["ci95_high"] is None
    assert any("not valid" in w for w in out["temporal"]["warnings"])

    steep = run_extreme_value_analysis(
        list(stats.genpareto.rvs(-0.7, size=3650, random_state=np.random.default_rng(3))), mode="gpd_pot", return_periods=[10.0],
        dates=[str(d) for d in np.datetime64("2000-01-01") + np.arange(3650)],
    )
    assert -1 < steep["parameters"]["shape_xi"] <= -0.5
    assert any("-0.5" in w for w in steep["temporal"]["warnings"])


def test_runs_of_extremes_count_as_one_event():
    from app.services.extreme_service import _event_maxima, run_extreme_value_analysis

    nan = np.nan
    x = np.array([0, 9, 7, 8, 0, 6, 0, 0, 5, nan, 9, 0, 0, 7], dtype=float)
    assert _event_maxima(x, None, 4.0).tolist() == [9, 6, 9, 7]  # a missing value does not end an event
    dates = [f"2020-01-{d:02d}" for d in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21, 22, 23)]
    assert _event_maxima(x, dates, 4.0).tolist() == [9, 6, 5, 9, 7]  # ... but a long gap does
    assert _event_maxima(np.array([7.0, 0, 9, 8]), ["2020-01-04", "2020-01-01", "2020-01-02", "2020-01-03"], 4.0).tolist() == [9]

    rng = np.random.default_rng(12)
    dates = [str(d) for d in np.datetime64("2000-01-01") + np.arange(3650)]
    clustered = [0.0]
    for e in rng.normal(size=3649):
        clustered.append(0.9 * clustered[-1] + e)
    clustered = np.array(clustered)

    def fit(x, order=np.arange(3650), **options):
        return run_extreme_value_analysis(
            list(x[order]), dates=[dates[i] for i in order], mode="gpd_pot", return_periods=[20.0], **options
        )

    independent = fit(rng.normal(size=3650))
    assert not independent["declustered"] and independent["n_samples"] == independent["n_exceedances"]
    grouped = fit(clustered)
    assert grouped["declustered"] and grouped["n_samples"] < grouped["n_exceedances"] / 2
    assert any("counted as one event" in w for w in grouped["temporal"]["warnings"])
    # Rows out of date order give the same answer.
    assert fit(clustered, rng.permutation(3650))["return_levels"] == grouped["return_levels"]
    raw = fit(clustered, decluster=False)
    assert not raw["declustered"] and any("turn on declustering" in w for w in raw["temporal"]["warnings"])

    with pytest.raises(ValueError, match="separate event"):
        run_extreme_value_analysis([0.0] * 90 + list(range(1, 11)), mode="gpd_pot", threshold_quantile=0.9)
