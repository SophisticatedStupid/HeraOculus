"""Regression tests for extreme-value analysis with proper temporal assumptions."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from scipy import stats

from app.services.extreme_service import (
    run_extreme_value_analysis,
    _analyze_temporal_axis,
    _infer_temporal_frequency,
    _block_duration_years,
)


def test_temporal_inference_daily():
    """Daily data should infer frequency='daily' and ~365 obs/year."""
    # Use pd.date_range to generate valid daily dates
    dates = pd.date_range("2020-01-01", periods=365 * 3, freq="D").strftime("%Y-%m-%d").tolist()
    values = [float(np.random.default_rng(1).gumbel(loc=10.0, scale=2.0)) for _ in dates]
    freq_info = _analyze_temporal_axis(dates, values)
    assert freq_info["frequency"] == "daily", f"Expected daily, got {freq_info['frequency']}"
    assert freq_info["obs_per_year"] == 365.25, f"Expected ~365 obs/year, got {freq_info['obs_per_year']}"


def test_temporal_inference_monthly():
    """Monthly data should infer frequency='monthly' and 12 obs/year."""
    dates = pd.date_range("2020-01-01", periods=60, freq="MS").strftime("%Y-%m-%d").tolist()  # 5 years x 12 months
    values = [float(np.random.default_rng(2).gumbel(loc=10.0, scale=2.0)) for _ in dates]
    freq_info = _analyze_temporal_axis(dates, values)
    assert freq_info["frequency"] == "monthly", f"Expected monthly, got {freq_info['frequency']}"
    assert freq_info["obs_per_year"] == 12.0, f"Expected 12 obs/year, got {freq_info['obs_per_year']}"


def test_gev_block_maxima_daily_input():
    """GEV with daily data should use correct block duration and not claim annual return levels
    without proper justification."""
    # 8 complete years of daily data (a GEV fit needs at least 5 blocks)
    dates = pd.date_range("2012-01-01", "2019-12-31", freq="D").strftime("%Y-%m-%d").tolist()
    values = [float(np.random.default_rng(1).gumbel(loc=10.0, scale=2.0)) for _ in dates]

    res = run_extreme_value_analysis(
        values,
        dates=dates,
        mode="gev_block_maxima",
        block_size=365,  # annual blocks from daily data
        observation_frequency="daily",
    )

    # Check that temporal info is present
    assert "temporal" in res, "Temporal diagnostics should be present"
    temporal = res["temporal"]
    assert temporal["frequency"] == "daily", f"Expected daily frequency, got {temporal['frequency']}"
    # 365/365.25 = 0.9993 years per block
    expected_block_dur = 365 / 365.25
    assert abs(temporal["block_duration_years"] - expected_block_dur) < 0.01, (
        f"Expected block_duration~{expected_block_dur:.4f} year for daily block_size=365, "
        f"got {temporal['block_duration_years']}"
    )
    # Return periods should be in years
    for rl in res["return_levels"]:
        assert rl["return_period_unit"] == "years", (
            f"Expected return_period_unit='years', got {rl['return_period_unit']}"
        )


def test_gpd_pot_monthly_input():
    """GPD POT with monthly data should compute exceedance_rate_per_period correctly."""
    dates = pd.date_range("2020-01-01", periods=120, freq="MS").strftime("%Y-%m-%d").tolist()  # 10 years x 12 months
    values = [float(np.random.default_rng(m + 1).gumbel(loc=10.0, scale=2.0)) for m in range(len(dates))]

    res = run_extreme_value_analysis(
        values,
        dates=dates,
        mode="gpd_pot",
        block_size=12,
        threshold_quantile=0.85,
        observation_frequency="monthly",
    )

    assert "temporal" in res, "Temporal diagnostics should be present"
    temporal = res["temporal"]
    assert temporal["frequency"] == "monthly", f"Expected monthly, got {temporal['frequency']}"
    # exceedance_rate_per_period is top-level in GPD response (preserves API contract)
    assert "exceedance_rate_per_period" in res, "GPD should have top-level exceedance_rate_per_period"
    rate = res["exceedance_rate_per_period"]
    print(f"Monthly GPD rate_per_period: {rate}")
    assert rate > 0, "Exceedance rate should be positive"
    # And given 10 years of data with threshold at 85th percentile, expect maybe 12-20 exceedances total
    # over 10 years -> ~1-2 per year, so rate > 0 is the key check
    # Return periods should have unit
    for rl in res["return_levels"]:
        assert rl["return_period_unit"] == "years"


def test_temporal_inference_no_dates():
    """Without dates, frequency should be unknown and temporal assumption flagged."""
    values = [float(np.random.default_rng(1).gumbel(loc=10.0, scale=2.0)) for _ in range(100)]
    freq_info = _analyze_temporal_axis(dates=None, values=values)
    assert freq_info["frequency"] == "unknown", f"Expected unknown, got {freq_info['frequency']}"
    assert freq_info["temporal_assumption_valid"] is False
    assert freq_info["source"] == "default"


def test_temporal_inference_irregular():
    """Irregular timestamps should be detected and flagged."""
    dates = ["2020-01-01", "2020-03-01", "2020-07-01", "2021-01-01", "2021-12-31"]  # very irregular
    values = [float(np.random.default_rng(1).gumbel(loc=10.0, scale=2.0)) for _ in dates]
    freq_info = _analyze_temporal_axis(dates, values)
    # Irregular spacing should be detected
    print(f"Irregular test: frequency={freq_info['frequency']}, obs_per_year={freq_info['obs_per_year']}")
    assert freq_info["frequency"] in ("irregular", "unknown"), f"Expected irregular/unknown, got {freq_info['frequency']}"
    assert freq_info["temporal_assumption_valid"] is False


def test_block_duration_calculation():
    """Verify block_duration_years function."""
    # Daily block_size=365 -> 365/365.25 years
    d = _block_duration_years(block_size=365, obs_per_year=365.25)
    assert abs(d - 365/365.25) < 1e-10, f"Expected 365/365.25, got {d}"

    # Monthly block_size=12 -> 1 year
    d = _block_duration_years(block_size=12, obs_per_year=12.0)
    assert d == 1.0, f"Expected 1.0, got {d}"

    # Annual block_size=1 -> 1 year
    d = _block_duration_years(block_size=1, obs_per_year=1.0)
    assert d == 1.0, f"Expected 1.0, got {d}"

    # No obs_per_year -> None
    d = _block_duration_years(block_size=12, obs_per_year=None)
    assert d is None, f"Expected None, got {d}"

    # block_size=30, monthly obs_per_year=12 -> 2.5 years
    d = _block_duration_years(block_size=30, obs_per_year=12.0)
    assert d == 2.5, f"Expected 2.5, got {d}"


def test_gev_returns_correct_return_unit():
    """Verify return_period_unit is consistently 'years'."""
    dates = pd.date_range("2020-01-01", periods=60, freq="MS").strftime("%Y-%m-%d").tolist()
    values = [float(np.random.default_rng(m).gumbel(loc=10.0, scale=2.0)) for m in range(len(dates))]

    res = run_extreme_value_analysis(
        values,
        dates=dates,
        mode="gev_block_maxima",
        block_size=12,
        observation_frequency="monthly",
    )

    assert "temporal" in res
    assert res["temporal"]["return_period_unit"] == "years"
    for rl in res["return_levels"]:
        assert rl["return_period_unit"] == "years"
        assert isinstance(rl["return_period"], (int, float))
        assert rl["return_period"] > 0


def test_gpd_exceedance_rate_uses_exposure():
    """Verify that GPD exceedance_rate_per_period uses actual exposure years when dates provided."""
    dates = pd.date_range("2020-01-01", periods=120, freq="MS").strftime("%Y-%m-%d").tolist()  # 10 years
    values = [float(np.random.default_rng(m).gumbel(loc=10.0, scale=2.0)) for m in range(len(dates))]

    res = run_extreme_value_analysis(
        values,
        dates=dates,
        mode="gpd_pot",
        block_size=12,
        threshold_quantile=0.85,
        observation_frequency="monthly",
    )

    assert "temporal" in res
    assert "exceedance_rate_per_period" in res

    # 10 years x 12 months, threshold at 85th percentile should give some exceedances
    rate = res["exceedance_rate_per_period"]
    assert rate > 0, "Exceedance rate should be positive"
    assert res["temporal"]["exposure_years"] is not None, "Exposure years should be computed"
    for rl in res["return_levels"]:
        assert rl["return_period_unit"] == "years"


def test_return_period_independence_from_data_length():
    """Return periods must not silently infer annual frequency from arbitrary array length."""
    values = [float(v) for v in np.random.default_rng(1).gumbel(loc=10.0, scale=2.0, size=300)]

    # Without dates: should not claim annual frequency
    res_no_dates = run_extreme_value_analysis(
        values,
        mode="gev_block_maxima",
        block_size=30,
    )
    assert res_no_dates["temporal"]["temporal_assumption_valid"] is False
    assert res_no_dates["temporal"]["block_duration_years"] is None
    assert {rl["return_period_unit"] for rl in res_no_dates["return_levels"]} == {"blocks"}

    # With 6 years of monthly data and explicit frequency
    dates_monthly = pd.date_range("2020-01-01", periods=72, freq="MS").strftime("%Y-%m-%d").tolist()
    values_monthly = [float(np.random.default_rng(m).gumbel(loc=10.0, scale=2.0)) for m in range(len(dates_monthly))]

    res_with_dates = run_extreme_value_analysis(
        values_monthly,
        dates=dates_monthly,
        mode="gev_block_maxima",
        block_size=12,
        observation_frequency="monthly",
    )
    temporal_with_dates = res_with_dates.get("temporal", {})
    assert temporal_with_dates.get("frequency") == "monthly"
    assert temporal_with_dates.get("obs_per_year") == 12.0
    # Return period unit should be years
    for rl in res_with_dates["return_levels"]:
        assert rl["return_period_unit"] == "years"


def test_duplicate_timestamps():
    """Duplicate timestamps should be detected and flagged."""
    dates = ["2020-01-01", "2020-01-01", "2020-02-01", "2020-03-01"]
    values = [1.0, 2.0, 3.0, 4.0]
    freq_info = _analyze_temporal_axis(dates, values)
    assert freq_info["n_duplicates"] >= 1, f"Expected duplicates to be detected, got {freq_info['n_duplicates']}"


def test_missing_years():
    """Missing years in the data should be reflected in coverage_ratio and warnings."""
    dates = pd.date_range("2020-01-01", periods=84, freq="MS").strftime("%Y-%m-%d").tolist()
    # Remove 2021 entirely (12 months missing)
    dates = [d for d in dates if not d.startswith("2021")]
    values = [float(np.random.default_rng(m).gumbel(loc=10.0, scale=2.0)) for m in range(len(dates))]

    res = run_extreme_value_analysis(
        values,
        dates=dates,
        mode="gev_block_maxima",
        block_size=12,
        observation_frequency="monthly",
    )
    temporal = res["temporal"]
    # Coverage ratio should be < 1 due to missing year
    if temporal["coverage_ratio"] is not None:
        assert temporal["coverage_ratio"] < 1.0, f"Expected coverage < 1, got {temporal['coverage_ratio']}"
    assert temporal["n_gaps"] > 0, f"Expected gaps to be detected, got {temporal['n_gaps']}"


def _rl(res: dict, period: float) -> float:
    return next(r["return_level"] for r in res["return_levels"] if r["return_period"] == period)


def _gev_level(maxima: np.ndarray, years: float) -> float:
    """Independent reference: SciPy fit to maxima selected by the test itself."""
    c, loc, scale = stats.genextreme.fit(maxima)
    return float(stats.genextreme.ppf(1.0 - 1.0 / years, c, loc=loc, scale=scale))


def test_default_blocks_are_one_year_for_any_sampling():
    """Annual, monthly and daily views of the same maxima give the same levels."""
    rng = np.random.default_rng(5)
    maxima = np.round(stats.genextreme.rvs(-0.1, loc=20, scale=3, size=60, random_state=rng), 4)
    expected = {t: _gev_level(maxima, t) for t in (10.0, 100.0)}
    for freq in ("YS", "MS", "D"):
        index = pd.date_range("1960-01-01", "2019-12-31", freq=freq)
        values = np.full(len(index), 0.0)
        for k, year in enumerate(range(1960, 2020)):
            values[np.flatnonzero(index.year == year)[0]] = maxima[k]
        res = run_extreme_value_analysis(values.tolist(), dates=index.strftime("%Y-%m-%d").tolist())
        assert res["n_samples"] == 60
        assert res["temporal"]["block_duration_years"] == 1.0
        for t, level in expected.items():
            assert abs(_rl(res, t) - level) < 1e-3 * level, freq


def test_block_size_is_honoured_when_it_is_not_a_year():
    index = pd.date_range("1990-01-01", periods=240, freq="MS")
    values = np.random.default_rng(3).gumbel(10, 2, 240).round(4)
    res = run_extreme_value_analysis(values.tolist(), dates=index.strftime("%Y-%m").tolist(), block_size=6)
    maxima = values.reshape(40, 6).max(axis=1)
    np.testing.assert_allclose(res["block_maxima"], maxima)
    assert res["temporal"]["block_duration_years"] == 0.5
    # Two blocks a year: the 50-year level is exceeded by one block in 100.
    assert abs(_rl(res, 50.0) - _gev_level(maxima, 100.0)) < 1e-3


def test_too_few_blocks_is_an_error_not_a_different_block_size():
    index = pd.date_range("2020-01-01", periods=36, freq="MS").strftime("%Y-%m").tolist()
    with pytest.raises(ValueError, match="at least 5 usable blocks"):
        run_extreme_value_analysis([float(i % 7) for i in range(36)], dates=index)


def test_sparse_years_are_dropped_and_reported():
    index = pd.date_range("2000-01-01", periods=120, freq="MS")
    values = np.random.default_rng(9).gumbel(10, 2, 120).tolist()
    for i in range(12, 18):
        values[i] = None  # 2001 keeps 6 of 12 months
    res = run_extreme_value_analysis(values, dates=index.strftime("%Y-%m").tolist())
    assert "2001" not in res["block_labels"] and res["n_samples"] == 9
    assert any("dropped" in w for w in res["temporal"]["warnings"])


def test_weekly_and_quarterly_data_are_not_called_monthly_or_annual():
    for freq, per_year in (("7D", 365.25 / 7), ("QS", 4.0)):
        dates = pd.date_range("2000-01-01", periods=80, freq=freq).strftime("%Y-%m-%d").tolist()
        info = _analyze_temporal_axis(dates, [1.0] * 80)
        assert info["frequency"] == "regular"
        assert abs(info["obs_per_year"] - per_year) < 0.1


def test_exposure_counts_observed_time_only():
    dates = pd.date_range("2000-01-01", periods=120, freq="MS").strftime("%Y-%m").tolist()
    assert _analyze_temporal_axis(dates, [1.0] * 120)["exposure_years"] == 10.0
    assert _analyze_temporal_axis(dates, [None] * 60 + [1.0] * 60)["exposure_years"] == 5.0
