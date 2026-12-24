"""Regenerate tests/reference/statistics.json.

Every expected value comes from an independent library, never from HeraOculus.
Run only when a case is added:

    pip install scipy statsmodels pymannkendall lmoments3
    python tests/reference/generate_reference.py
"""

import json
from pathlib import Path

import lmoments3.distr
import numpy as np
import pymannkendall as mk
import scipy
import scipy.stats as st
import statsmodels
import statsmodels.api as sm
from scipy.special import kolmogorov

rng = np.random.default_rng(20261224)


def clean(a):
    """Lists for JSON; NaN becomes null."""
    return [None if not np.isfinite(v) else round(float(v), 6) for v in np.ravel(a)]


def ar1(n, phi):
    e = rng.normal(size=n)
    for i in range(1, n):
        e[i] += phi * e[i - 1]
    return e


out = {
    "versions": {
        "scipy": scipy.__version__,
        "statsmodels": statsmodels.__version__,
        "pymannkendall": "1.4.3",
    }
}

out["hamed_rao"] = []
for n, phi, slope in [(40, 0.6, 0.0), (60, 0.7, 0.05), (80, 0.5, 0.02)]:
    x = np.round(ar1(n, phi) + slope * np.arange(n), 6)
    r = mk.hamed_rao_modification_test(x)
    uncorrected = float(mk.original_test(x).var_s)
    out["hamed_rao"].append({"x": clean(x), "s": float(r.s), "factor": float(r.var_s) / uncorrected, "p": float(r.p)})

def hirsch_slack(x, period):
    """Direct transcription of Hirsch & Slack (1984), eqs 11-14, missing values allowed.

    pymannkendall deletes every year that has any missing month, so it cannot
    serve as the reference for series with gaps. The two agree without gaps
    (asserted below).
    """
    m = np.append(x, [np.nan] * (-len(x) % period)).reshape(-1, period)
    n = len(m)
    sign = np.nan_to_num(np.sign(m[:, None, :] - m[None, :, :]))  # sign[j, i, g] = sgn(x_jg - x_ig)
    count = np.isfinite(m).sum(axis=0)
    rank = (count + 1 + sign.sum(axis=1)) / 2
    s = sum(sign[j, i].sum() for j in range(n) for i in range(j))
    var = 0.0
    for g in range(period):
        for h in range(period):
            if g == h:
                var += count[g] * (count[g] - 1) * (2 * count[g] + 5) / 18
            else:
                k = sum(sign[j, i, g] * sign[j, i, h] for j in range(n) for i in range(j))
                var += (k + 4 * (rank[:, g] * rank[:, h]).sum() - n * (count[g] + 1) * (count[h] + 1)) / 3
    return s, var


out["hirsch_slack"] = []
for years, phi, slope, gaps in [(20, 0.6, 0.0, 0), (15, 0.3, 0.05, 0), (25, 0.7, 0.04, 30)]:
    n = years * 12
    x = 8 * np.sin(2 * np.pi * np.arange(n) / 12) + ar1(n, phi) + slope * np.arange(n) / 12
    x = np.round(x, 6)
    if gaps:
        x[rng.choice(n, gaps, replace=False)] = np.nan
    s, var_s = hirsch_slack(x, 12)
    if not gaps:
        r = mk.correlated_seasonal_test(x, period=12)
        assert r.s == s and np.isclose(r.var_s, var_s)
    out["hirsch_slack"].append({"x": clean(x), "s": float(s), "var_s": float(var_s)})

out["tukey"] = [
    {"q": q, "k": k, "df": df, "sf": float(st.studentized_range.sf(q, k, df))}
    for q, k, df in [(3, 3, 20), (3.58, 3, 20), (4, 5, 30), (4.23, 5, 20), (5.01, 10, 20),
                     (3.5, 4, 5), (6, 3, 4), (3.31, 3, 1000), (4.5, 8, 60), (8, 3, 2)]
]

groups = [np.round(rng.normal(m, s, n), 6) for m, s, n in [(10, 1, 12), (14, 6, 9), (12.2, 1.5, 15), (9.5, 8, 10)]]
gh = st.tukey_hsd(*groups, equal_var=False)
ci = gh.confidence_interval(0.95)
out["games_howell"] = {
    "groups": [clean(g) for g in groups],
    "pairs": [
        {"i": i, "j": j, "p": float(gh.pvalue[i, j]), "low": float(ci.low[i, j]), "high": float(ci.high[i, j])}
        for i in range(4) for j in range(i + 1, 4)
    ],
}

out["shapiro"] = []
for n in [3, 4, 5, 6, 8, 11, 12, 20, 50, 200, 1000]:
    for x in (rng.normal(size=n), rng.exponential(size=n)):
        x = np.round(x, 6)
        w, p = st.shapiro(x)
        out["shapiro"].append({"x": clean(x), "W": float(w), "p": float(p)})

out["grubbs"] = []
for n in [10, 30, 100]:
    t = st.t.ppf(1 - 0.05 / (2 * n), n - 2)
    out["grubbs"].append({"n": n, "critical": float((n - 1) / np.sqrt(n) * np.sqrt(t**2 / (n - 2 + t**2)))})

out["huber"] = []
for n, p in [(40, 1), (60, 3)]:
    X = np.round(rng.normal(5, 2, (n, p)), 6)
    y = 50 + X @ np.arange(1, p + 1) + rng.normal(size=n)
    y[: n // 8] += 40
    y = np.round(y, 6)
    fit = sm.RLM(y, sm.add_constant(X), M=sm.robust.norms.HuberT()).fit(maxiter=500, tol=1e-12)
    out["huber"].append({"X": [clean(r) for r in X], "y": clean(y), "params": fit.params.tolist(), "bse": fit.bse.tolist()})

x = ar1(50, 0.2)
y = 0.5 * x + rng.normal(size=50)
x, y = np.round(x, 6), np.round(y, 6)
x[[3, 17]] = np.nan
y[[8, 17, 40]] = np.nan
ok = np.isfinite(x) & np.isfinite(y)
pr, sr = st.pearsonr(x[ok], y[ok]), st.spearmanr(x[ok], y[ok])
out["correlation"] = {
    "x": clean(x), "y": clean(y), "n": int(ok.sum()),
    "pearson": [float(pr.statistic), float(pr.pvalue)], "spearman": [float(sr.statistic), float(sr.pvalue)],
}

out["kolmogorov"] = [{"x": v, "sf": float(kolmogorov(v))} for v in (0.3, 0.5, 0.8, 1.0, 1.358, 1.628, 2.0)]

out["gev_lmoments"] = []
for c, n in [(-0.6, 60), (-0.1, 50), (0.3, 40)]:
    x = np.round(st.genextreme.rvs(c, loc=20, scale=3, size=n, random_state=rng), 6)
    fit = lmoments3.distr.gev.lmom_fit(x)
    dist = st.genextreme(fit["c"], fit["loc"], fit["scale"])
    out["gev_lmoments"].append({
        "x": clean(x), "xi": -float(fit["c"]), "mu": float(fit["loc"]), "sigma": float(fit["scale"]),
        "rl100": float(dist.ppf(0.99)),
    })

Path(__file__).with_name("statistics.json").write_text(json.dumps(out) + "\n")
