"""Validation of the backend's spatial, raster, forecasting and Bayesian methods.

* Accuracy: results against independent formulas or libraries.
* Behaviour: data with a known answer is simulated many times to measure false
  positives (target 5%) and how often 95% intervals contain the truth.

    python -m pytest tests/validation -m validation

writes docs/validation-methods.md. The gates catch regressions; they are not
quality targets. The verdict column says whether a method meets its nominal rate.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import sys
import warnings
from multiprocessing import get_context
from pathlib import Path

import numpy as np
import pytest
from scipy import ndimage, optimize, stats
from scipy.spatial.distance import cdist

_BACKEND = Path(__file__).resolve().parents[2]
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

metrics = pytest.importorskip("sklearn.metrics", reason="needs requirements-validation.txt")

from app.services.bayesian_service import run_bayesian_mcmc  # noqa: E402
from app.services.extreme_service import run_extreme_value_analysis  # noqa: E402
from app.services.forecast_service import run_sarima_forecast  # noqa: E402
from app.services.return_level_intervals import gev_profile_intervals, gpd_profile_intervals  # noqa: E402
from app.services.interpolation.idw import interpolate_idw  # noqa: E402
from app.services.interpolation.kriging import interpolate_ordinary_kriging  # noqa: E402
from app.services.interpolation.temporal import interpolate_temporal  # noqa: E402
from app.services.raster import sar  # noqa: E402
from app.services.raster.dem import compute_dem_differencing  # noqa: E402
from app.services.raster.lulc import compute_lulc_transitions  # noqa: E402
from app.services.spatial_fdr_service import _vectorized_mk_and_slope, run_spatial_fdr_analysis  # noqa: E402

pytestmark = pytest.mark.validation

ACCURACY: list[tuple[str, str, float, float]] = []
BEHAVIOUR: list[tuple] = []


def agree(method: str, reference: str, ours, ref, tol: float) -> None:
    """Record the largest absolute difference and require it to be within tol."""
    diff = float(np.max(np.abs(np.asarray(ours, float) - np.asarray(ref, float))))
    ACCURACY.append((method, reference, diff, tol))
    assert diff <= tol, f"{method}: differs from {reference} by {diff:.3g} (tolerance {tol:g})"


def verdict(kind: str, rate: float) -> str:
    """Bradley's (1978) liberal criterion: 2.5-7.5% error for a nominal 5%."""
    error = 1 - rate if kind == "coverage" else rate
    if error > 0.075:
        return "LIMITATION: too narrow" if kind == "coverage" else "LIMITATION: too many false alarms"
    return "Conservative" if error < 0.025 else "OK"


def behaves(method: str, setting: str, kind: str, outcomes, gate: tuple[float, float]) -> None:
    """outcomes: one hit rate per independent run."""
    per_run = np.array([np.mean(o) for o in outcomes], dtype=float)
    rate = float(per_run.mean())
    margin = 1.96 * float(per_run.std(ddof=1)) / np.sqrt(len(per_run))
    if rate in (0, 1):
        margin = 3 / len(per_run)  # rule of three
    BEHAVIOUR.append((method, setting, kind, rate, margin, len(per_run), gate, verdict(kind, rate)))
    assert gate[0] <= rate <= gate[1], f"{method} ({setting}): {kind} {rate:.3f} outside {gate}"


# ---------------------------------------------------------------- accuracy


def test_kriging_matches_covariance_form():
    """Same predictor derived from covariances (GLS mean plus simple kriging), not variograms."""
    rng = np.random.default_rng(1)
    grid = rng.normal(20, 3, (12, 12))
    grid[rng.random(grid.shape) < 0.6] = np.nan
    known, target = np.argwhere(np.isfinite(grid)), np.argwhere(np.isnan(grid))
    z = grid[np.isfinite(grid)]
    nugget, sill, reach = 0.4, 5.0, 4.0
    models = {
        "exponential": lambda h: np.exp(-h / reach),
        "spherical": lambda h: np.where(h < reach, 1 - 1.5 * h / reach + 0.5 * (h / reach) ** 3, 0),
        "gaussian": lambda h: np.exp(-((h / reach) ** 2)),
    }
    for name, corr in models.items():
        inv = np.linalg.inv(sill * corr(cdist(known, known)) + nugget * np.eye(len(z)))
        c0 = sill * corr(cdist(known, target))
        one = np.ones(len(z))
        mean = one @ inv @ z / (one @ inv @ one)
        pred = mean + c0.T @ inv @ (z - mean)
        slack = 1 - one @ inv @ c0
        var = sill + nugget - np.einsum("ij,ik,kj->j", c0, inv, c0) + slack**2 / (one @ inv @ one)
        res = interpolate_ordinary_kriging(
            grid, variogram_model=name, variogram_nugget=nugget, variogram_sill=sill, variogram_range=reach,
            max_neighbors=len(z),
        )
        fitted = res.config["variogram_fit"]
        assert (fitted["nugget"], fitted["sill"], fitted["range"]) == (nugget, sill, reach), (
            "variogram parameters given by the user must be used as given"
        )
        agree(f"Ordinary kriging, {name}: prediction", "covariance-form solution", res.reconstructed[np.isnan(grid)], pred, 1e-6)
        agree(f"Ordinary kriging, {name}: variance", "covariance-form solution", res.quality_mask[np.isnan(grid)], var, 1e-6)


def test_ar1_trend_correction_matches_reference():
    """Same reference values as the browser version, so the two cannot drift apart."""
    cases = json.loads((_BACKEND.parent / "tests/reference/statistics.json").read_text())["ar1_trend"]
    for case in cases:
        x = np.array(case["x"], dtype=float)[:, None, None]
        _, p, _, _, _, diag = _vectorized_mk_and_slope(x, autocorr_correction="ar1")
        label = f"AR(1) trend correction, {int(np.isfinite(x).sum())} of {len(x)} years"
        agree(f"{label}: p-value", "separate transcription", p[0, 0], case["p"], 1e-9)
        agree(f"{label}: variance factor (relative)", "exact variance for AR(1) data",
              diag["variance_correction"][0, 0] / case["exact_factor"], 1, 0.05)


def test_idw_and_temporal_interpolation():
    rng = np.random.default_rng(2)
    grid = rng.normal(5, 2, (15, 15))
    grid[rng.random(grid.shape) < 0.7] = np.nan
    miss = np.isnan(grid)
    d = cdist(np.argwhere(miss), np.argwhere(~miss))
    w = d**-2.0
    res = interpolate_idw(grid, power=2, max_neighbors=int((~miss).sum()))
    agree("Inverse distance weighting", "direct formula", res.reconstructed[miss], (w @ grid[~miss]) / w.sum(1), 1e-9)

    t = np.sort(rng.uniform(2000, 2010, 40))
    y = rng.normal(size=40)
    y[[5, 6, 20, 33]] = np.nan
    ok = np.isfinite(y)
    res = interpolate_temporal(y[:, None, None], times=t, method="linear")
    agree("Temporal linear gap filling, uneven dates", "numpy.interp", res.reconstructed_cube[:, 0, 0], np.interp(t, t[ok], y[ok]), 1e-9)


def test_raster_change_methods():
    rng = np.random.default_rng(3)
    a, b = rng.integers(1, 7, (60, 60)), rng.integers(1, 7, (60, 60))
    b = np.where(rng.random(a.shape) < 0.6, a, b)
    out = compute_lulc_transitions(lulc_before=a.astype(float), lulc_after=b.astype(float), is_upload=True)
    agree("Land-cover transition counts", "scikit-learn confusion matrix", out["transition_matrix"]["counts"],
          metrics.confusion_matrix(a.ravel(), b.ravel()), 0)
    agree("Land-cover Cohen's kappa", "scikit-learn", out["cohen_kappa"], metrics.cohen_kappa_score(a.ravel(), b.ravel()), 5e-5)

    yy, xx = np.mgrid[-150:150, -150:150] + 0.5
    cone = np.maximum(0, 30 * (1 - np.hypot(xx, yy) / 100))
    out = compute_dem_differencing(
        dem_before=np.zeros_like(cone), dem_after=cone, lod_threshold_m=0.0, pixel_size_m=2.0, is_upload=True
    )
    exact = np.pi * 200**2 * 30 / 3
    agree("DEM volume of a cone (relative error)", "geometry", out["summary"]["net_volume_change_m3"] / exact, 1, 1e-3)

    img = rng.gamma(4, 0.05, (40, 40))
    img[rng.random(img.shape) < 0.1] = np.nan
    local = ndimage.generic_filter(img, np.nanmean, size=5, mode="reflect")
    inside = np.isfinite(img)
    agree("SAR mean speckle filter with gaps", "scipy generic_filter (nanmean)",
          sar._mean_speckle_filter(np.where(inside, img, 0), 5, inside)[inside], local[inside], 1e-9)


def _region_search(x, exceedance, confidence=0.95):
    """Interval bounds as the extreme return levels over every (mu, sigma, xi) the data allow.

    Shrinking 3-D grids, no optimiser: slow, but independent of the app's search.
    """
    centre, spread = x.mean(), x.std()
    x = (x - centre) / spread

    def nll(mu, log_s, xi):
        with np.errstate(all="ignore"):
            log_t = np.log(1 + xi[..., None] * (x - mu[..., None]) * np.exp(-log_s)[..., None])
            v = x.size * log_s + ((1 + 1 / xi)[..., None] * log_t).sum(-1) + np.exp(-log_t / xi[..., None]).sum(-1)
        return np.where(np.isfinite(v) & (xi > -1), v, np.inf)

    def climb(score, at, half):
        best, half = -np.inf, np.full(3, half)
        for _ in range(26):
            grid = list(np.meshgrid(*(np.linspace(c - h, c + h, 17) for c, h in zip(at, half)), indexing="ij"))
            grid[2] = np.where(np.abs(grid[2]) < 1e-5, 1e-5, grid[2])
            v = score(*grid)
            k = np.unravel_index(v.argmax(), v.shape)
            half = half * np.where(np.isin(k, (0, 16)), 1.3, 0.62)
            if v[k] >= best:
                best, at = v[k], [g[k] for g in grid]
        return best, at

    top, mle = climb(lambda *p: -nll(*p), (-0.45, -0.25, 0.1), 0.5)
    limit = -top + stats.f.ppf(confidence, 1, x.size - 3) / 2
    bounds = []
    for p in exceedance:
        y = -np.log1p(-p)

        def side(sign):
            def score(mu, log_s, xi):
                return np.where(nll(mu, log_s, xi) <= limit, sign * (mu + np.exp(log_s) * (y**-xi - 1) / xi), -np.inf)

            return sign * max(climb(score, mle, h)[0] for h in (0.3, 0.8))

        bounds.append((centre + spread * side(-1), centre + spread * side(1)))
    return np.array(bounds)


def test_gev_intervals_match_region_search():
    levels = [0.5, 0.2, 0.05, 0.01]
    worst = 0.0
    for seed, (n, xi) in enumerate([(15, 0.1), (20, 0.3), (40, 0.1), (40, -0.25), (60, 0.2)]):
        x = stats.genextreme.rvs(-xi, loc=1000, scale=200, size=n, random_state=np.random.default_rng(919 + seed))
        ref = _region_search(x, levels)
        ours = np.array(gev_profile_intervals(x, (x.mean(), x.std(), 0.05), levels), dtype=float)
        worst = max(worst, float(np.max(np.abs(ours - ref) / np.ptp(ref, axis=1)[:, None])))
    agree("GEV profile-likelihood bounds (share of interval width)", "exhaustive region search", worst, 0, 0.01)


def test_gpd_intervals_match_region_search():
    """At each shape, find which scales the data allow; the bounds are the extreme levels among them."""
    worst = 0.0
    shapes = np.append(-0.99999, np.linspace(-0.995, 4.0, 2000))
    for seed, (n, xi) in enumerate([(30, 0.3), (180, 0.0), (180, -0.3), (60, 0.2), (12, 0.1)]):
        y = 7 * stats.genpareto.rvs(xi, size=n, random_state=np.random.default_rng(40 + seed))

        def loglik(k, log_s):
            with np.errstate(all="ignore"):
                tail = np.log(1 + (k * np.exp(-log_s))[..., None] * y).sum(-1)  # nan outside the support
            return np.nan_to_num(-n * log_s - (1 + 1 / k) * tail, nan=-1e9, neginf=-1e9)

        log_s = np.log(y.mean()) + np.linspace(-3, 3, 601)
        table = np.array([loglik(np.full(601, k), log_s) for k in shapes])
        limit = table.max() - stats.f.ppf(0.95, 1, n - 2) / 2
        rows = np.flatnonzero((table > limit).any(axis=1))
        k, allowed = shapes[rows], table[rows] > limit

        def edge(inside, outside):
            for _ in range(40):
                middle = (inside + outside) / 2
                ok = loglik(k, middle) > limit
                inside, outside = np.where(ok, middle, inside), np.where(ok, outside, middle)
            return inside

        first, last = allowed.argmax(axis=1), 600 - allowed[:, ::-1].argmax(axis=1)
        assert first.min() > 0 and last.max() < 600 and k.max() < 3.9
        low, high = edge(log_s[first], log_s[first - 1]), edge(log_s[last], log_s[last + 1])
        c, _, sc = stats.genpareto.fit(y, floc=0)
        for m in (5.0, 100.0, 2000.0):
            reduced = np.log((m**k - 1) / k)
            ref = np.array([(low + reduced).min(), (high + reduced).max()])
            ours = np.log(gpd_profile_intervals(y, (sc, c), [m])[0])
            worst = max(worst, *np.abs(ours - ref) / np.ptp(ref))
    agree("Peaks-over-threshold bounds (share of log interval width)", "exhaustive region search", worst, 0, 0.005)


def test_gpd_matches_independent_likelihood():
    rng = np.random.default_rng(4)
    x = stats.genpareto.rvs(0.15, scale=2, size=3000, random_state=rng)
    dates = [(dt.date(2000, 1, 1) + dt.timedelta(int(i))).isoformat() for i in range(x.size)]
    out = run_extreme_value_analysis(list(x), dates=dates, mode="gpd_pot", threshold_quantile=0.9, return_periods=[50.0])
    u = np.quantile(x, 0.9)
    e = x[x > u] - u

    def nll(p):
        xi, sigma = p[0], np.exp(p[1])
        z = 1 + xi * e / sigma
        return np.inf if z.min() <= 0 else e.size * p[1] + (1 + 1 / xi) * np.log(z).sum()

    fit = optimize.minimize(nll, (0.1, np.log(e.mean())), method="Nelder-Mead", options={"xatol": 1e-9, "fatol": 1e-9})
    xi, sigma = fit.x[0], np.exp(fit.x[1])
    agree("GPD shape", "separate likelihood fit", out["parameters"]["shape_xi"], xi, 5e-4)
    agree("GPD scale", "separate likelihood fit", out["parameters"]["scale_sigma"], sigma, 2e-3)
    per_year = e.size / (x.size / 365.25)
    level = u + sigma / xi * ((50 * per_year) ** xi - 1)
    agree("GPD 50-year return level (relative)", "separate likelihood fit", out["return_levels"][0]["return_level"] / level, 1, 5e-3)


# --------------------------------------------------------------- behaviour


def _ar1(rng, n, phi, k=1):
    e = np.empty((n, k))
    e[0] = rng.normal(size=k) / np.sqrt(1 - phi**2)
    for i in range(1, n):
        e[i] = phi * e[i - 1] + rng.normal(size=k)
    return e


def _covers(level, truth):
    low, high = level["ci95_low"], level["ci95_high"]  # None: the data set no limit on that side
    return (low is None or low <= truth) and (high is None or truth <= high)


def sim_grid(seed, phi, trend_cells, persistence="ar1"):
    """Annual grids of 200 independent cells, 40 years."""
    x = _ar1(np.random.default_rng(seed), 40, phi, 200)
    x[:, :trend_cells] += 0.12 * np.arange(40)[:, None]
    out = run_spatial_fdr_analysis(cube_input=x.reshape(40, 10, 20).tolist(), time_step_years=1.0, correction_method="bh",
                                   temporal_autocorr_correction=persistence)
    raw = np.array(out["grid"]["raw_significant"], bool).ravel()
    fdr = np.array(out["grid"]["fdr_significant"], bool).ravel()
    return raw[trend_cells:].mean(), fdr[trend_cells:].sum() / max(1, fdr.sum())


def sim_gev(seed, n, xi):
    x = stats.genextreme.rvs(-xi, loc=10, scale=2, size=n, random_state=np.random.default_rng(seed))
    out = run_extreme_value_analysis(list(x), dates=[str(1900 + i) for i in range(n)], block_size=1, return_periods=[20.0, 100.0])
    return [_covers(v, stats.genextreme.ppf(1 - 1 / v["return_period"], -xi, loc=10, scale=2)) for v in out["return_levels"]]


def _clustered_exponential(seed, phi, n):
    """Daily values with an exponential distribution whose neighbours resemble each other."""
    return stats.expon.isf(stats.norm.sf(_ar1(np.random.default_rng(seed), n, phi)[:, 0] * np.sqrt(1 - phi**2)))


def _long_run_maxima(seed, phi):
    return _clustered_exponential(10**6 + seed, phi, 365 * 4000).reshape(-1, 365).max(axis=1)


def sim_clustered_pot(seed, phi, truth, decluster):
    out = run_extreme_value_analysis(
        list(_clustered_exponential(seed, phi, 3650)), mode="gpd_pot", threshold_quantile=0.95, return_periods=[20.0, 100.0],
        dates=[(dt.date(2000, 1, 1) + dt.timedelta(i)).isoformat() for i in range(3650)], decluster=decluster)
    return [_covers(v, t) for v, t in zip(out["return_levels"], truth)]


def sim_pot(seed, xi):
    x = stats.genpareto.rvs(xi, size=3650, random_state=np.random.default_rng(seed))
    dates = [(dt.date(2000, 1, 1) + dt.timedelta(i)).isoformat() for i in range(x.size)]
    out = run_extreme_value_analysis(list(x), dates=dates, mode="gpd_pot", threshold_quantile=0.95, return_periods=[20.0, 100.0])
    return [_covers(v, stats.genpareto.isf(1 / (v["return_period"] * 365.25), xi)) for v in out["return_levels"]]


def sim_bayes(seed, phi):
    y = _ar1(np.random.default_rng(seed), 60, phi)[:, 0] + 0.05 * np.arange(60)
    slope = run_bayesian_mcmc([str(1950 + i) for i in range(60)], list(y), seed=seed)["parameters"]["slope_per_year"]
    return slope["hdi_95_low"] <= 0.05 <= slope["hdi_95_high"]


def sim_sarima(seed):
    n = 180
    e = np.random.default_rng(seed).normal(size=n + 12)
    x = np.cumsum(e - 0.5 * np.r_[0, e[:-1]]) + 10 * np.sin(np.arange(n + 12) * np.pi / 6)
    out = run_sarima_forecast([f"{2000 + i // 12}-{i % 12 + 1:02d}" for i in range(n)], list(x[:n]), forecast_steps=12)
    return [row["ci95_lower"] <= x[n + i] <= row["ci95_upper"] for i, row in enumerate(out["forecast"])]


def sim_kriging(seed):
    rng = np.random.default_rng(seed)
    cells = np.argwhere(np.ones((24, 24)))
    chol = np.linalg.cholesky(4 * np.exp(-cdist(cells, cells) / 5) + 1e-9 * np.eye(len(cells)))
    truth = 20 + (chol @ rng.normal(size=len(cells))).reshape(24, 24)
    hidden = rng.random(truth.shape) > 0.3
    res = interpolate_ordinary_kriging(np.where(hidden, np.nan, truth), variogram_model="exponential")
    return (np.abs(truth - res.reconstructed) <= 1.96 * np.sqrt(res.quality_mask))[hidden].mean()


@pytest.fixture(scope="module")
def pool():
    # Simulations use every core, so keep each worker's linear algebra single-threaded.
    for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[var] = "1"
    warnings.simplefilter("ignore")
    with get_context("spawn").Pool(min(4, os.cpu_count() or 1)) as p:
        yield p


def test_gridded_trends(pool):
    for phi in (0.0, 0.3, 0.6):
        runs = pool.starmap(sim_grid, [(s, phi, 0) for s in range(12)])
        behaves("Gridded Mann-Kendall, AR(1) persistence (default)", f"40 years, no trend, phi {phi}", "false positives",
                [r[0] for r in runs], (0.01, 0.085))
    runs = pool.starmap(sim_grid, [(s, 0.6, 0, "hamed_rao") for s in range(8)])
    behaves("Gridded Mann-Kendall, Hamed-Rao (optional)", "40 years, no trend, phi 0.6", "false positives",
            [r[0] for r in runs], (0.1, 0.32))
    for phi in (0.0, 0.6):
        runs = pool.starmap(sim_grid, [(s, phi, 60) for s in range(12)])
        behaves("Spatial FDR (Benjamini-Hochberg)", f"30% of cells trending, phi {phi}; share of discoveries that are false",
                "false positives", [r[1] for r in runs], (0.0, 0.09))


def test_extreme_value_intervals(pool):
    for n, xi, tail in ((20, 0.3, "heavy"), (40, 0.1, "slightly heavy"), (40, -0.2, "bounded")):
        behaves("GEV return-level 95% interval", f"{n} annual maxima, {tail} tail (shape {xi}), 20- and 100-year levels",
                "coverage", pool.starmap(sim_gev, [(s, n, xi) for s in range(150)]), (0.9, 0.99))
    for xi, tail in ((0.0, "exponential"), (0.2, "heavy"), (-0.2, "bounded")):
        behaves("Peaks-over-threshold 95% interval", f"10 years daily, {tail} tail (shape {xi}), 20- and 100-year levels",
                "coverage", pool.starmap(sim_pot, [(s, xi) for s in range(400)]), (0.92, 0.98))
    for phi in (0.5, 0.7, 0.9):
        # True levels from the yearly maxima of 32,000 simulated years, not from any declustering rule.
        maxima = np.concatenate(pool.starmap(_long_run_maxima, [(s, phi) for s in range(8)]))
        truth = np.quantile(maxima, np.exp(-1 / np.array([20.0, 100.0])))
        behaves("Peaks-over-threshold 95% interval", f"10 years daily, extremes cluster (phi {phi}), 20- and 100-year levels",
                "coverage", pool.starmap(sim_clustered_pot, [(s, phi, truth, True) for s in range(300)]), (0.915, 0.985))
    behaves("Peaks-over-threshold, declustering turned off", "as above, phi 0.9", "coverage",
            pool.starmap(sim_clustered_pot, [(s, 0.9, truth, False) for s in range(100)]), (0.5, 0.85))


def test_bayesian_slope_interval(pool):
    for phi in (0.0, 0.6):
        behaves("Bayesian AR(1) slope, 95% interval", f"60 years, phi {phi}", "coverage",
                pool.starmap(sim_bayes, [(s, phi) for s in range(40)]), (0.85, 1.0))


def test_forecast_and_kriging_intervals(pool):
    behaves("SARIMA 95% forecast interval, automatic order", "15 years monthly, 12 months ahead", "coverage",
            pool.map(sim_sarima, range(30)), (0.88, 0.99))
    behaves("Kriging 95% interval, fitted variogram", "24 x 24 grid, 30% observed", "coverage",
            pool.map(sim_kriging, range(40)), (0.9, 0.98))


# ------------------------------------------------------------------ report


@pytest.fixture(scope="module", autouse=True)
def report():
    yield
    if len(BEHAVIOUR) < 20:  # part of the suite was deselected: keep the full report
        return
    lines = [
        "# How the backend methods behave",
        "",
        "Generated by `python -m pytest tests/validation -m validation` in `backend/`; do not edit by hand.",
        "Trend tests and GEV fits have their own accuracy report in [validation.md](validation.md).",
        "",
        "## Accuracy",
        "",
        "| Method | Compared with | Largest difference | Tolerance |",
        "|---|---|---:|---:|",
        *(f"| {m} | {r} | {d:.1e} | {t:g} |" for m, r, d, t in ACCURACY),
        "",
        "## False positives and interval coverage",
        "",
        "Data with a known answer is simulated repeatedly. False positives should be near 5%, coverage near 95%.",
        "",
        "- **OK**: the real error rate is 2.5-7.5% (Bradley's 1978 liberal criterion).",
        "- **Conservative**: below 2.5%; intervals are wider, or detections rarer, than needed.",
        "- **LIMITATION**: above 7.5%. Computed correctly, but too optimistic in this setting.",
        "- **Gate**: CI fails outside this range. It catches regressions; it is not a quality target.",
        "",
        "| Method | Simulated data | Measures | Result | Runs | Gate | Verdict |",
        "|---|---|---|---|---:|---|---|",
        *(
            f"| {m} | {s} | {k} | {r:.1%} ± {e:.1%} | {n} | {g[0]:.1%} to {g[1]:.1%} | {v} |"
            for m, s, k, r, e, n, g, v in BEHAVIOUR
        ),
    ]
    (_BACKEND.parent / "docs" / "validation-methods.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
