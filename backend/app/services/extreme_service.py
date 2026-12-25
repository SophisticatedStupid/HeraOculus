"""Extreme Value Analysis (GEV block maxima & GPD Peaks-Over-Threshold).

The previous implementation silently assumed monthly observations (12 steps/year)
when computing annual exceedance rates and annual return levels. That produces
incorrect return-period interpretations when input data has a different temporal
frequency (daily, annual, irregular) or incomplete coverage.

This version:
  * Parses and validates supplied timestamps (ordering, duplicates, gaps, coverage).
  * Infers the actual temporal frequency (daily / monthly / annual / irregular).
  * Computes exposure duration from the *actual observation period*, not from an
    assumed number of observations per year.
  * Computes GEV return levels using the actual block duration in years
    (annual blocks: p = 1 - 1/T; monthly blocks: p = 1 - 1/(12*T), etc.).
  * Computes GPD exceedance rates as exceedances / exposure_years.
  * Reports explicit temporal assumptions and return_period units so that an
    annual recurrence estimate is never presented without justification.
"""

from __future__ import annotations

from typing import Literal, Optional
import warnings

import numpy as np
import pandas as pd
from scipy import stats

from app.services.return_level_intervals import gev_profile_intervals, gpd_profile_intervals


def _parse_date_strings(dates: list[str]) -> tuple[np.ndarray, list[str]]:
    """Parse a list of date strings into numpy datetime64[ns] values.

    Supports "YYYY-MM-DD", "YYYY-MM", "YYYY", ISO-8601 datetimes, and common
    pandas-recognizable formats. Returns (array of np.datetime64, list of originals).
    Raises ValueError if any value cannot be parsed.
    """
    parsed: list[np.datetime64] = []
    for d in dates:
        try:
            ts = pd.Timestamp(d)
            parsed.append(np.datetime64(ts.to_datetime64(), "ns"))
        except Exception as exc:
            raise ValueError(f"Could not parse date '{d}': {exc}") from exc
    return np.array(parsed, dtype="datetime64[ns]"), list(dates)


def _infer_temporal_frequency(
    dates_arr: np.ndarray,
    explicit_freq: Optional[str] = None,
) -> dict:
    """Infer temporal frequency from timestamps or explicit metadata.

    Returns a dict describing:
      frequency: one of "daily", "monthly", "annual", "regular" (any other
                 constant spacing), "irregular", "unknown"
      source: "metadata", "inferred", or "default"
      obs_per_year: expected observations per year
      median_spacing_days: median gap between consecutive points
      cv_spacing: coefficient of variation of spacings (for regularity check)
    """
    n = len(dates_arr)

    if explicit_freq is not None:
        freq_map = {
            "daily": {"obs_per_year": 365.25, "median_days": 1.0},
            "monthly": {"obs_per_year": 12.0, "median_days": 30.44},
            "annual": {"obs_per_year": 1.0, "median_days": 365.25},
            "irregular": {"obs_per_year": None, "median_days": None},
        }
        if explicit_freq not in freq_map:
            raise ValueError(f"Unknown observation_frequency '{explicit_freq}'")
        info = freq_map[explicit_freq]
        return {
            "frequency": explicit_freq,
            "source": "metadata",
            "obs_per_year": info["obs_per_year"],
            "median_spacing_days": info["median_days"],
            "cv_spacing": None,
        }

    if n < 2:
        return {
            "frequency": "unknown",
            "source": "default",
            "obs_per_year": None,
            "median_spacing_days": None,
            "cv_spacing": None,
        }

    # Compute spacings between consecutive timestamps
    dts = dates_arr.astype("datetime64[ns]").astype("float64")
    spacings_days = np.diff(dts) / (24 * 3600 * 1e9)  # nanoseconds -> days

    if len(spacings_days) == 0:
        return {
            "frequency": "unknown",
            "source": "default",
            "obs_per_year": None,
            "median_spacing_days": None,
            "cv_spacing": None,
        }

    median_spacing = float(np.median(spacings_days))
    mean_spacing = float(np.mean(spacings_days))
    std_spacing = float(np.std(spacings_days))
    cv = std_spacing / mean_spacing if mean_spacing > 0 else float("inf")

    # Regularity threshold: CV < 0.3 means "regular enough" to classify
    if cv < 0.3:
        if 0.9 <= median_spacing <= 1.5:
            frequency = "daily"
            obs_per_year = 365.25
        elif 25.0 <= median_spacing <= 35.0:
            frequency = "monthly"
            obs_per_year = 12.0
        elif 330.0 <= median_spacing <= 400.0:
            frequency = "annual"
            obs_per_year = 1.0
        else:  # hourly, weekly, quarterly, ...: regular, without a name
            frequency = "regular"
            obs_per_year = 365.25 / median_spacing
    else:
        frequency = "irregular"
        obs_per_year = None

    return {
        "frequency": frequency,
        "source": "inferred",
        "obs_per_year": obs_per_year,
        "median_spacing_days": median_spacing,
        "cv_spacing": cv,
    }


def _analyze_temporal_axis(
    dates: Optional[list[str]],
    values: list[Optional[float]],
    observation_frequency: Optional[str] = None,
) -> dict:
    """Analyze the temporal axis of an extreme-value input series.

    Returns:
      frequency: str ("daily" | "monthly" | "annual" | "irregular" | "unknown")
      source: str ("metadata" | "inferred" | "default")
      obs_per_year: float | None
      span_years: float | None (first to last timestamp span, in years)
      exposure_years: float | None (actual observation-duration in years)
      n_observations: int
      n_valid: int
      n_duplicates: int
      n_gaps: int
      is_monotonic: bool
      coverage_ratio: float | None (observed density over expected span)
      return_period_unit: str ("years")
      temporal_assumption_valid: bool
      notes: list[str]
    """
    notes: list[str] = []
    warnings_list: list[str] = []
    n_observations = len(values)
    arr = np.array([np.nan if v is None else float(v) for v in values], dtype=float)
    valid = arr[np.isfinite(arr)]
    n_valid = len(valid)

    result: dict = {
        "frequency": "unknown",
        "source": "default",
        "obs_per_year": None,
        "span_years": None,
        "exposure_years": None,
        "n_observations": n_observations,
        "n_valid": n_valid,
        "n_duplicates": 0,
        "n_gaps": 0,
        "is_monotonic": True,
        "coverage_ratio": None,
        "return_period_unit": "years",
        "temporal_assumption_valid": False,
        "notes": notes,
        "warnings": warnings_list,
    }

    if dates is None or len(dates) == 0:
        if observation_frequency is not None and observation_frequency != "irregular":
            info = _infer_temporal_frequency(np.array([]), explicit_freq=observation_frequency)
            result["frequency"] = info["frequency"]
            result["source"] = "metadata"
            result["obs_per_year"] = info["obs_per_year"]
            result["exposure_years"] = round(n_valid / info["obs_per_year"], 4)
            notes.append(f"No timestamps supplied; spacing taken as {observation_frequency} from the request.")
            return result
        result["return_period_unit"] = "blocks"
        notes.append("No timestamps supplied; cannot determine temporal frequency.")
        notes.append("Return periods are counted in blocks, not years.")
        return result

    # Parse dates
    try:
        dates_arr, _ = _parse_date_strings(dates)
    except ValueError as exc:
        notes.append(f"Date parsing failed: {exc}; treating as unknown frequency.")
        return result

    if len(dates_arr) != n_observations:
        notes.append("Dates length mismatch with values; temporal analysis degraded.")

    # Sort & check ordering
    order = np.argsort(dates_arr, kind="stable")
    dates_sorted = dates_arr[order]
    is_monotonic = bool(np.all(np.diff(dates_arr.astype("float64")) >= 0))
    result["is_monotonic"] = is_monotonic

    if not is_monotonic:
        notes.append("Timestamps were not monotonically increasing; sorted internally.")

    # Duplicates
    _, unique_idx, counts = np.unique(dates_sorted, return_index=True, return_counts=True)
    n_duplicates = int(np.sum(counts > 1))
    result["n_duplicates"] = n_duplicates
    if n_duplicates > 0:
        notes.append(f"{n_duplicates} duplicate timestamp(s) found; deduplicated.")

    # Frequency inference
    freq_info = _infer_temporal_frequency(dates_sorted[unique_idx], explicit_freq=observation_frequency)
    result["frequency"] = freq_info["frequency"]
    result["source"] = freq_info["source"]
    result["obs_per_year"] = freq_info["obs_per_year"]

    if freq_info["median_spacing_days"] is not None:
        result["median_spacing_days"] = round(freq_info["median_spacing_days"], 2)

    # Span (first to last timestamp)
    span_days = float((dates_sorted[-1] - dates_sorted[0]) / np.timedelta64(1, "D"))
    result["span_years"] = round(span_days / 365.25, 4) if span_days > 0 else None

    # Expected number of periods over the span
    if freq_info["obs_per_year"] is not None and freq_info["obs_per_year"] > 0:
        expected_count = span_days / 365.25 * freq_info["obs_per_year"]
        coverage = min(1.0, n_valid / max(expected_count, 1))
        result["coverage_ratio"] = round(coverage, 4)
    else:
        result["coverage_ratio"] = None

    # Exposure: time actually observed. Each valid value of a regular series
    # stands for one sampling interval, so gaps do not count as observed time.
    if freq_info["obs_per_year"]:
        result["exposure_years"] = round(n_valid / freq_info["obs_per_year"], 4)
    elif result["span_years"] is not None:
        result["exposure_years"] = result["span_years"]

    # Gap detection for regular frequencies
    n_gaps = 0
    if freq_info["obs_per_year"] is not None and freq_info["obs_per_year"] > 0:
        # Expected spacing in days
        expected_spacing_days = 365.25 / freq_info["obs_per_year"]
        if len(dates_sorted[unique_idx]) > 1:
            spacings_days = np.diff(dates_sorted[unique_idx].astype("float64")) / (
                24 * 3600 * 1e9
            )
            # A gap is a spacing > 1.5x expected
            gap_mask = spacings_days > 1.5 * expected_spacing_days
            n_gaps = int(np.sum(gap_mask))
    result["n_gaps"] = n_gaps

    # Validity of temporal assumption
    temporal_valid = (
        freq_info["frequency"] != "unknown"
        and freq_info["frequency"] != "irregular"
        and result["span_years"] is not None
        and result["span_years"] > 0
        and n_valid >= 10
    )
    result["temporal_assumption_valid"] = temporal_valid

    if result["source"] == "default":
        notes.append("No timestamps supplied; assuming annual return-period unit without verification.")
    elif not temporal_valid:
        notes.append("Temporal assumptions insufficient for a defensible annual return period.")
        if freq_info["frequency"] == "irregular":
            notes.append("Irregular sampling detected; return periods carry additional uncertainty.")
        if n_gaps > 0:
            notes.append(f"{n_gaps} gap(s) detected in the observation period.")

    return result


def _block_duration_years(
    block_size: int,
    obs_per_year: Optional[float],
) -> Optional[float]:
    """Duration of a single block in years.

    block_size = number of observations per block.
    obs_per_year   = number of observations per year (from frequency inference).
    Returns block_size / obs_per_year years, or None if obs_per_year unavailable.
    """
    if obs_per_year is None or obs_per_year <= 0:
        return None
    return block_size / obs_per_year


def _block_maxima(
    arr: np.ndarray,
    dates: Optional[list[str]],
    block_size: int,
    obs_per_year: Optional[float],
) -> tuple[list[float], list[str], float, int]:
    """Split a series into blocks: (maxima, labels, block length, blocks dropped).

    With dates, a block length of about one year (or irregular sampling) means
    calendar years; any other length means consecutive time windows of
    ``block_size`` sampling intervals. Block length is in years, or 1.0 (one
    block) when no time basis is known. Blocks with fewer than two thirds of
    their expected values are dropped, since their maximum is biased low.
    """
    duration = _block_duration_years(block_size, obs_per_year)
    groups: dict[int, list[int]] = {}
    if dates is not None and len(dates) == len(arr):
        dates_arr, _ = _parse_date_strings(dates)
        index = pd.DatetimeIndex(dates_arr)
        if duration is None or abs(duration - 1.0) < 0.05:
            duration = 1.0
            keys = index.year.to_numpy()
            expected = float(obs_per_year) if obs_per_year else float(np.median(np.unique(keys, return_counts=True)[1]))
            label = str
        else:
            if (obs_per_year or 0) <= 12.0:
                step = round(12.0 * duration)  # whole months
                months = index.year.to_numpy() * 12 + index.month.to_numpy() - 1
                keys = (months - months.min()) // max(1, step)
            else:
                days = (index - index.min()).total_seconds().to_numpy() / 86400.0
                keys = np.floor(days / (duration * 365.25) + 1e-9).astype(int)
            expected = float(block_size)
            label = None
        for i, key in enumerate(keys):
            groups.setdefault(int(key), []).append(i)
    else:
        expected = float(block_size)
        label = lambda key: f"Block {key + 1}"  # noqa: E731
        for i in range((len(arr) // block_size) * block_size):
            groups.setdefault(i // block_size, []).append(i)

    maxima: list[float] = []
    labels: list[str] = []
    dropped = 0
    for key in sorted(groups):
        members = groups[key]
        vals = arr[members]
        vals = vals[np.isfinite(vals)]
        if len(vals) == 0 or len(vals) < (2.0 / 3.0) * expected - 1e-9:
            dropped += 1
            continue
        maxima.append(float(np.max(vals)))
        labels.append(label(key) if label is not None else str(dates[members[0]])[:10])
    return maxima, labels, duration if duration is not None else 1.0, dropped


def _event_maxima(arr: np.ndarray, dates: Optional[list[str]], threshold: float) -> np.ndarray:
    """Largest value of each event: a run of exceedances with nothing at or below the threshold between them.

    This is runs declustering (Coles 2001, section 5.3.2) with a run length of 1.
    Exceedances more than three time steps apart, with only missing data between
    them, also count as separate events.
    """
    days = None
    if dates and len(dates) == len(arr):
        try:
            stamps = _parse_date_strings(dates)[0]
            order = np.argsort(stamps, kind="stable")
            arr, days = arr[order], stamps[order].astype("float64")
        except ValueError:
            pass  # unreadable dates: already reported by the temporal checks
    position = np.arange(arr.size, dtype=float)
    if days is not None and arr.size > 1 and (step := float(np.median(np.diff(days)))) > 0:
        position = (days - days[0]) / step
    keep = np.isfinite(arr)
    values, position = arr[keep], position[keep]
    above = np.flatnonzero(values > threshold)
    starts = np.r_[True, (np.diff(above) > 1) | (np.diff(position[above]) > 3)]
    return np.maximum.reduceat(values[above], np.flatnonzero(starts))


def _warn_if_irregular_shape(xi: float, warnings_list: list[str]) -> bool:
    """Maximum likelihood is irregular for xi <= -0.5 and has no maximum below -1 (Smith 1985).

    Returns whether an interval can still be computed.
    """
    if xi <= -1.0:
        warnings_list.append(
            f"The fitted shape ({xi:.2f}) is below -1, where the fit is not valid, usually because there are too few "
            "extremes. Do not rely on these return levels; no interval is shown."
        )
    elif xi <= -0.5:
        warnings_list.append(
            f"The fitted shape ({xi:.2f}) is at or below -0.5, where the usual theory for the 95% intervals does not hold."
        )
    return xi > -1.0


def run_extreme_value_analysis(
    values: list[Optional[float]],
    *,
    dates: Optional[list[str]] = None,
    mode: Literal["gev_block_maxima", "gpd_pot"] = "gev_block_maxima",
    block_size: Optional[int] = None,
    observation_frequency: Optional[str] = None,
    threshold_quantile: float = 0.85,
    return_periods: Optional[list[float]] = None,
    decluster: bool = True,
) -> dict:
    """Fit GEV (block maxima) or GPD (Peaks-Over-Threshold) and return return levels.

    Return periods are expressed in **years**. The temporal interpretation depends on
    the detected observation frequency:

      * ``block_size`` counts observations per block. When omitted, blocks are one
        year long (annual maxima), or 12 values if the sampling rate is unknown.
      * ``decluster`` (peaks over threshold): when extremes cluster, each run of them
        counts as one event, so a return period is the average time between events.
      * Without dates or a stated frequency, return periods count blocks, not years.

    A fit needs at least 5 usable blocks. With fewer, a ValueError is raised: the
    block length defines what a return period means, so it is never changed
    silently.
    """
    periods = return_periods or [2.0, 5.0, 10.0, 20.0, 50.0, 100.0]
    arr = np.array([np.nan if v is None else float(v) for v in values], dtype=float)
    valid = arr[np.isfinite(arr)]
    if len(valid) < 10:
        raise ValueError(f"At least 10 valid points required for Extreme Value Analysis (got {len(valid)}).")

    # Temporal analysis
    temporal = _analyze_temporal_axis(dates, values, observation_frequency=observation_frequency)
    obs_per_year = temporal["obs_per_year"]
    exposure_years = temporal["exposure_years"]

    if block_size is None:
        block_size = max(1, round(obs_per_year)) if obs_per_year else 12

    if mode == "gev_block_maxima":
        block_maxima, block_labels, d, n_dropped = _block_maxima(arr, dates, block_size, obs_per_year)
        if len(block_maxima) < 5:
            unit = "year" if temporal["return_period_unit"] == "years" else "block"
            raise ValueError(
                f"Extreme-value analysis needs at least 5 usable blocks, but this series gives {len(block_maxima)} "
                f"(block length {d:.3g} {unit}, {n_dropped} dropped as incomplete). Use a longer record, shorter "
                "blocks, or the peaks-over-threshold method."
            )
        if n_dropped:
            temporal["warnings"].append(f"{n_dropped} block(s) dropped with less than two thirds of their values.")
        if len(block_maxima) < 20:
            temporal["warnings"].append(
                f"Only {len(block_maxima)} blocks: the shape parameter is poorly constrained and long return "
                "periods are extrapolation."
            )

        bm = np.asarray(block_maxima, dtype=float)
        c, loc, scale = stats.genextreme.fit(bm)
        xi = -float(c)  # Hydrological EV convention: xi = -scipy_c

        ks_stat, ks_p = stats.kstest(bm, "genextreme", args=(c, loc, scale))

        # Return level: p = 1 - d/T where d = block duration in years
        levels = [
            float(stats.genextreme.isf(min(1.0 - 1e-6, d / T), c, loc=loc, scale=scale))
            for T in periods
        ]
        intervals = [(None, None)] * len(periods)
        usable = _warn_if_irregular_shape(xi, temporal["warnings"])
        if usable:
            intervals = gev_profile_intervals(bm, (loc, scale, xi), [d / T for T in periods])
        if usable and any(high is None and T > d for T, (_, high) in zip(periods, intervals)):
            temporal["warnings"].append(
                "This record is too short to put an upper limit on some return levels, so no interval is shown for them."
            )

        # Empirical plotting positions (Gringorten)
        bm_sorted = np.sort(bm)
        n_bm = len(bm_sorted)
        emp_probs = [(i + 1 - 0.44) / (n_bm + 0.12) for i in range(n_bm)]
        # Empirical period = T years such that p = 1 - d/T  -> T = d / (1 - p)
        emp_periods = [round(d / max(1e-6, 1.0 - p), 3) for p in emp_probs]

        family = "Frechet (heavy-tailed)" if xi > 0.05 else ("Weibull (bounded)" if xi < -0.05 else "Gumbel (light-tailed)")

        return {
            "mode": "gev_block_maxima",
            "family_classification": family,
            "n_samples": len(bm),
            "parameters": {
                "shape_xi": round(xi, 4),
                "scipy_c": round(float(c), 4),
                "location_mu": round(float(loc), 4),
                "scale_sigma": round(float(scale), 4),
            },
            "goodness_of_fit": {
                "ks_statistic": round(float(ks_stat), 4),
                "ks_p_value": round(float(ks_p), 4),
            },
            "block_maxima": [round(float(x), 4) for x in bm],
            "block_labels": block_labels,
            "empirical_return_plot": [
                {"return_period": emp_periods[i], "value": round(float(bm_sorted[i]), 4)}
                for i in range(n_bm)
            ],
            "return_levels": [
                {
                    "return_period": float(periods[i]),
                    "return_period_unit": temporal["return_period_unit"],
                    "return_level": round(levels[i], 4),
                    "ci95_low": None if intervals[i][0] is None else round(intervals[i][0], 4),
                    "ci95_high": None if intervals[i][1] is None else round(intervals[i][1], 4),
                }
                for i in range(len(periods))
            ],
            "ci_method": "profile_likelihood",
            "temporal": {
                "frequency": temporal["frequency"],
                "frequency_source": temporal["source"],
                "block_duration_years": round(d, 4) if temporal["return_period_unit"] == "years" else None,
                "obs_per_year": obs_per_year,
                "span_years": temporal["span_years"],
                "exposure_years": temporal["exposure_years"],
                "n_observations": temporal["n_observations"],
                "n_valid": temporal["n_valid"],
                "n_duplicates": temporal["n_duplicates"],
                "n_gaps": temporal["n_gaps"],
                "is_monotonic": temporal["is_monotonic"],
                "coverage_ratio": temporal["coverage_ratio"],
                "return_period_unit": temporal["return_period_unit"],
                "temporal_assumption_valid": temporal["temporal_assumption_valid"],
                "notes": temporal["notes"],
                "warnings": temporal["warnings"],
            },
        }

    # GPD Peaks-Over-Threshold
    threshold = float(np.quantile(valid, threshold_quantile))
    exceedances = valid[valid > threshold] - threshold
    if len(exceedances) < 5:
        temporal["warnings"].append(
            f"Fewer than 5 values exceed the {threshold_quantile:.2f} quantile; the 0.70 quantile was used instead."
        )
        threshold_quantile = 0.70
        threshold = float(np.quantile(valid, threshold_quantile))
        exceedances = valid[valid > threshold] - threshold
    if len(exceedances) < 4:
        raise ValueError("Insufficient exceedances above threshold for GPD fit.")

    # Independent values give runs of about 1 / quantile. Clearly longer runs mean
    # that extremes cluster, so each run is counted as one event.
    n_exceedances = len(exceedances)
    events = _event_maxima(arr, dates, threshold)
    run_length = n_exceedances / len(events)
    clustered = run_length > 1.1 / threshold_quantile
    declustered = clustered and decluster
    if declustered:
        if len(events) < 4:
            raise ValueError(
                f"Only {len(events)} separate event(s) above the threshold. Lower the threshold quantile or use a longer record."
            )
        exceedances = events - threshold
        temporal["warnings"].append(
            f"Extremes come in runs of {run_length:.1f} consecutive values on average, so each run was counted as one event "
            f"({n_exceedances} values, {len(events)} events)."
        )
    elif clustered:
        temporal["warnings"].append(
            f"Extremes come in runs of {run_length:.1f} consecutive values on average, but every value was treated as "
            "independent. The 95% intervals are too narrow; turn on declustering."
        )

    c, loc, scale = stats.genpareto.fit(exceedances, floc=0.0)
    ks_stat, ks_p = stats.kstest(exceedances, "genpareto", args=(c, loc, scale))

    # Rate per YEAR using actual exposure duration (not len(arr)/block_size).
    if exposure_years is not None and exposure_years > 0:
        rate_per_year = len(exceedances) / exposure_years
    else:
        # Fallback: no temporal basis; use observations-per-block assumption, flagged.
        rate_per_year = len(exceedances) / max(len(arr) / float(block_size), 1.0)
        temporal["warnings"].append(
            f"Observation period unknown; the exceedance rate and return periods are per block of {block_size} values."
        )

    levels = []
    for T in periods:
        levels.append(threshold + float(stats.genpareto.isf(1.0 / max(T * rate_per_year, 1.01), c, loc=loc, scale=scale)))

    intervals = [(None, None)] * len(periods)
    usable = _warn_if_irregular_shape(c, temporal["warnings"])
    if usable:
        intervals = gpd_profile_intervals(exceedances, (scale, c), [T * rate_per_year for T in periods])
    if usable and any(high is None and T * rate_per_year > 1 for T, (_, high) in zip(periods, intervals)):
        temporal["warnings"].append(
            "Too few values exceed the threshold to put an upper limit on some return levels, so no interval is shown for them."
        )

    ex_sorted = np.sort(exceedances) + threshold
    n_ex = len(ex_sorted)
    emp_plot = []
    for i in range(n_ex):
        p_tail = max(1e-6, (n_ex - i) / (n_ex + 1.0))
        emp_plot.append(
            {
                "return_period": round(1.0 / max(1e-6, rate_per_year * p_tail), 3),
                "value": round(float(ex_sorted[i]), 4),
            }
        )

    return {
        "mode": "gpd_pot",
        "family_classification": "Generalized Pareto Tail",
        "n_samples": len(exceedances),
        "n_exceedances": n_exceedances,
        "declustered": declustered,
        "threshold": round(threshold, 4),
        "threshold_quantile": threshold_quantile,
        "exceedance_rate_per_period": round(float(rate_per_year), 3),
        "parameters": {
            "shape_xi": round(float(c), 4),
            "location_u": round(threshold, 4),
            "scale_sigma": round(float(scale), 4),
        },
        "goodness_of_fit": {
            "ks_statistic": round(float(ks_stat), 4),
            "ks_p_value": round(float(ks_p), 4),
        },
        "empirical_return_plot": emp_plot,
        "return_levels": [
            {
                "return_period": float(periods[i]),
                "return_period_unit": temporal["return_period_unit"],
                "return_level": round(levels[i], 4),
                "ci95_low": None if intervals[i][0] is None else round(threshold + intervals[i][0], 4),
                "ci95_high": None if intervals[i][1] is None else round(threshold + intervals[i][1], 4),
            }
            for i in range(len(periods))
        ],
        "ci_method": "profile_likelihood",
        "temporal": {
            "frequency": temporal["frequency"],
            "frequency_source": temporal["source"],
            "block_duration_years": None,
            "obs_per_year": obs_per_year,
            "span_years": temporal["span_years"],
            "exposure_years": temporal["exposure_years"],
            "n_observations": temporal["n_observations"],
            "n_valid": temporal["n_valid"],
            "n_duplicates": temporal["n_duplicates"],
            "n_gaps": temporal["n_gaps"],
            "is_monotonic": temporal["is_monotonic"],
            "coverage_ratio": temporal["coverage_ratio"],
            "return_period_unit": temporal["return_period_unit"],
            "temporal_assumption_valid": temporal["temporal_assumption_valid"],
            "notes": temporal["notes"],
            "warnings": temporal["warnings"],
        },
    }
