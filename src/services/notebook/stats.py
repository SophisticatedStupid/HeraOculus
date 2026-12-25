# The trend statistics of HeraOculus, written with NumPy and SciPy only.
import math

import numpy as np
from scipy import stats


def tie_groups(values, tolerance=1e-10):
    """Same number for values that are equal up to rounding."""
    order = np.argsort(values, kind="stable")
    groups = np.zeros(len(values), int)
    for a, b in zip(order[:-1], order[1:]):
        scale = max(1.0, abs(values[a]), abs(values[b]))
        groups[b] = groups[a] + (abs(values[b] - values[a]) > tolerance * scale)
    return groups


def kendall_s(values):
    """Mann-Kendall S and its variance, corrected for ties."""
    groups = tie_groups(np.asarray(values, float))
    n = len(groups)
    s = sum(np.sign(groups[i + 1:] - groups[i]).sum() for i in range(n - 1))
    ties = np.bincount(groups)
    return s, (n * (n - 1) * (2 * n + 5) - (ties * (ties - 1) * (2 * ties + 5)).sum()) / 18


def pair_slopes(values, times):
    """Slopes between all pairs of valid values, sorted (Theil-Sen)."""
    ok = np.isfinite(values)
    v, t = np.asarray(values, float)[ok], np.asarray(times, float)[ok]
    i, j = np.triu_indices(len(v), 1)
    return np.sort((v[j] - v[i]) / (t[j] - t[i]))


def lag1(values):
    """Lag-1 autocorrelation; pairs across a gap are skipped. Returns r and the number of pairs."""
    ok = np.isfinite(values)
    centred = values - values[ok].mean()
    products = centred[1:] * centred[:-1]
    pairs = np.isfinite(products).sum()
    variance = (centred[ok] ** 2).mean()
    if ok.sum() < 3 or pairs < 2 or variance <= 0:
        return 0.0, pairs
    return float(np.clip(np.nansum(products) / ok.sum() / variance, -1, 1)), pairs


def effective_n(n, r):
    r = min(max(r, 0.0), 0.99)
    return n * (1 - r) / (1 + r)


def continuity(s):
    return s - np.sign(s)


def yearly_trend(values):
    """One value per year (NaN where missing): slope per decade, 95% range and p, allowing for AR(1) persistence."""
    values = np.asarray(values, float)
    n = int(np.isfinite(values).sum())
    slopes = pair_slopes(values, np.arange(len(values)))
    m = len(slopes)
    detrended = values - np.median(slopes) * np.arange(len(values))
    r, pairs = lag1(detrended)
    r = r * (n - 1) / pairs if pairs > 1 else 0.0
    rho = min(max((n * r + 2) / (n - 4), 0.0), 0.95)
    k = np.arange(1, n - 2)
    total = ((n - k) * (n - k - 1) * (n - k - 2) * 6 / math.pi * np.arcsin(rho ** k / 2)).sum()
    factor = 1 + 2 * total / (n * (n - 1) * (n - 2))
    df = max(2.0, effective_n(n, rho) - 2)
    s, variance = kendall_s(values[np.isfinite(values)])
    p = 2 * stats.t.sf(abs(continuity(s)) / math.sqrt(max(variance * factor, 1e-9)), df)
    c = stats.t.ppf(0.975, df) * math.sqrt(n * (n - 1) * (2 * n + 5) / 18 * factor)
    low, high = np.interp([(m - c) / 2 - 1, (m + c) / 2], np.arange(m), slopes)
    return {"per_decade": 10 * np.median(slopes), "low": 10 * low, "high": 10 * high, "p": p}


def seasonal_kendall(grid):
    """Seasonal Kendall test on a years x 12 table, with the Hirsch & Slack (1984) covariance."""
    years = len(grid)
    s = variance = 0.0
    signs, ranks, counts = [], [], []
    for column in np.asarray(grid, float).T:
        present = np.flatnonzero(np.isfinite(column))
        counts.append(len(present))
        sign = np.zeros((years, years))
        if len(present) >= 2:
            si, vi = kendall_s(column[present])
            s, variance = s + si, variance + vi
        if len(present):
            groups = tie_groups(column[present])
            sign[np.ix_(present, present)] = np.sign(groups[None, :] - groups[:, None])
        signs.append(sign)
        ranks.append((len(present) + 1 + sign.sum(axis=0)) / 2)
    covariance = 0.0
    upper = np.triu_indices(years, 1)
    for g in range(12):
        for h in range(g + 1, 12):
            if counts[g] >= 2 and counts[h] >= 2:
                k = (signs[g][upper] * signs[h][upper]).sum()
                rank_sum = (ranks[g] * ranks[h]).sum()
                covariance += 2 * (k + 4 * rank_sum - years * (counts[g] + 1) * (counts[h] + 1)) / 3
    if variance + covariance > 0:
        variance += covariance
    return 2 * stats.norm.sf(abs(continuity(s)) / math.sqrt(max(variance, 1e-9)))


def monthly_trend(months, values):
    """Monthly values: least-squares trend of the anomalies with an AR(1)-widened range, and the seasonal Kendall p."""
    year = np.array([int(m[:4]) for m in months])
    month = np.array([int(m[5:7]) for m in months])
    values = np.asarray(values, float)
    grid = np.full((year.max() - year.min() + 1, 12), np.nan)
    grid[year - year.min(), month - 1] = values
    # Whole record up to the last month, so that later empty months do not count
    slot = (year - year.min()) * 12 + month - 1
    normal = np.array([values[(month == m) & np.isfinite(values)].mean() if ((month == m) & np.isfinite(values)).any() else np.nan for m in range(1, 13)])
    anomaly = np.round(values - normal[month - 1], 6)
    ok = np.isfinite(anomaly)
    t = year + (month - 1) / 12
    n = int(ok.sum())
    fit = stats.linregress(t[ok], anomaly[ok])
    residuals = np.full(slot.max() + 1, np.nan)
    residuals[slot] = anomaly - (fit.slope * t + fit.intercept)
    df = max(1.0, effective_n(n, lag1(residuals)[0]) - 2)
    margin = stats.t.ppf(0.975, df) * fit.stderr * math.sqrt((n - 2) / df)
    used = np.unique(month[ok])
    p = yearly_trend(grid[:, used[0] - 1])["p"] if len(used) == 1 else seasonal_kendall(grid)
    return {"per_decade": 10 * fit.slope, "low": 10 * (fit.slope - margin), "high": 10 * (fit.slope + margin), "p": p}
