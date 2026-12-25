"""Regenerate tests/reference/statistics.json.

Every expected value comes from an independent library, never from HeraOculus.
Run only when a case is added:

    pip install -r backend/requirements-validation.txt -c backend/constraints.txt
    python tests/reference/generate_reference.py

With --check nothing is written: the values are recomputed and compared with the
stored file, so CI notices if the two ever drift apart.
"""

import json
import sys
from pathlib import Path

import lmoments3.distr
import numpy as np
import pandas as pd
import pymannkendall as mk
import scipy
import scipy.stats as st
import statsmodels
import statsmodels.api as sm
from scipy.optimize import curve_fit, minimize
from scipy.special import kolmogorov
from statsmodels.formula.api import ols
from statsmodels.stats.anova import anova_lm
from statsmodels.stats.diagnostic import acorr_ljungbox, het_breuschpagan
from statsmodels.stats.multitest import multipletests
from statsmodels.stats.outliers_influence import variance_inflation_factor
from statsmodels.stats.stattools import durbin_watson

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
                ties = np.unique(m[np.isfinite(m[:, g]), g], return_counts=True)[1]
                var += (count[g] * (count[g] - 1) * (2 * count[g] + 5) - (ties * (ties - 1) * (2 * ties + 5)).sum()) / 18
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

# ---- methods used by the Stats Lab
a, b, c = (np.round(rng.normal(m, s, n), 6) for m, s, n in [(10, 2, 18), (11.5, 4, 25), (13, 3, 14)])
one, welch = st.ttest_1samp(a, 9.0), st.ttest_ind(a, b, equal_var=False)
paired = st.ttest_rel(a, b[:18])
f = st.f_oneway(a, b, c)
out["tests"] = {
    "groups": [clean(a), clean(b), clean(c)],
    "one_sample": [float(one.statistic), float(one.pvalue), float(one.df)],
    "one_sample_ci": [float(v) for v in one.confidence_interval()],
    "welch": [float(welch.statistic), float(welch.pvalue), float(welch.df)],
    "welch_ci": [float(v) for v in welch.confidence_interval()],
    "paired": [float(paired.statistic), float(paired.pvalue), float(paired.df)],
    "anova": [float(f.statistic), float(f.pvalue)],
}

x = np.round(rng.gamma(2.0, 3.0, 57), 6)
out["descriptive"] = {
    "x": clean(x), "mean": float(x.mean()), "median": float(np.median(x)), "std": float(x.std(ddof=1)),
    "q1": float(np.quantile(x, 0.25)), "q3": float(np.quantile(x, 0.75)),
    "skew": [float(st.skew(x)), float(st.skew(x, bias=False))],
    "kurtosis": [float(st.kurtosis(x)), float(st.kurtosis(x, bias=False))],
}
k2 = st.normaltest(x)
out["dagostino"] = {"x": clean(x), "k2": float(k2.statistic), "p": float(k2.pvalue)}

X = np.round(rng.normal(size=(50, 3)) @ np.array([[1, 0.6, 0], [0, 1, 0.3], [0, 0, 1]]) * [1, 5, 20], 6)
y = np.round(4 + X @ [1.5, -0.4, 0.05] + rng.normal(size=50) * (1 + np.abs(X[:, 0])), 6)
design = sm.add_constant(X)
fit = sm.OLS(y, design).fit()
residuals = np.round(ar1(80, 0.3), 6)
lb = acorr_ljungbox(residuals, lags=[10])
bp = het_breuschpagan(fit.resid, design, robust=False)
out["regression"] = {
    "X": [clean(r) for r in X], "y": clean(y), "params": fit.params.tolist(), "bse": fit.bse.tolist(),
    "p": fit.pvalues.tolist(), "r2": float(fit.rsquared), "adj_r2": float(fit.rsquared_adj),
    "f": [float(fit.fvalue), float(fit.f_pvalue)], "dw": float(durbin_watson(fit.resid)),
    "breusch_pagan": [float(bp[0]), float(bp[1])],
    "vif": [float(variance_inflation_factor(design, j)) for j in (1, 2, 3)],
    "corr_eigenvalues": sorted(np.linalg.eigvalsh(np.corrcoef(X.T)).tolist(), reverse=True),
    "ljung_box": {"x": clean(residuals), "q": float(lb.lb_stat.iloc[0]), "p": float(lb.lb_pvalue.iloc[0])},
}

rows = [(la, lb_, round(float(rng.normal(10 + 2 * i + j + (3 if i == 1 and j == 2 else 0), 2)), 6))
        for i, la in enumerate("ab") for j, lb_ in enumerate("xyz") for _ in range(3 + i + 2 * j)]
frame = pd.DataFrame(rows, columns=["A", "B", "v"])
model = ols("v ~ C(A, Sum) * C(B, Sum)", frame).fit()
out["two_way"] = {"rows": rows, "types": {}}
for name, typ in (("II", 2), ("III", 3)):
    t = anova_lm(model, typ=typ)
    effects = ["C(A, Sum)", "C(B, Sum)", "C(A, Sum):C(B, Sum)"]
    out["two_way"]["types"][name] = [[float(t.loc[e, "F"]), float(t.loc[e, "PR(>F)"])] for e in effects]

p = np.round(np.concatenate([rng.uniform(0, 0.01, 6), rng.uniform(size=14)]), 6)
out["multiple_testing"] = {"p": clean(p)} | {
    m: multipletests(p, method=m)[1].tolist() for m in ("fdr_bh", "holm", "bonferroni")
}

# Same model families as the app: the last three are fitted in u = x scaled to
# [0, 1] and include an offset, so they are compared on the best achievable SSE.
out["nonlinear"] = []
x = np.round(np.linspace(1, 10, 30), 6)
u = (x - x.min()) / (x.max() - x.min())
for name, truth, sd, axis, fn, start in [
    ("quadratic", 3 - x + 0.4 * x * x, 0.5, x, lambda x, a, b, c: a + b * x + c * x * x, (3, -1, 0.4)),
    ("logarithmic", 2 + 5 * np.log(x), 0.4, x, lambda x, a, b: a + b * np.log(x), (2, 5)),
    ("exponential", 2 * np.exp(0.3 * x), 0.8, u, lambda u, a, b, c: c + a * np.exp(b * u), (2.7, 2.7, 0)),
    ("power", 1.5 * x**1.7, 1.0, u, lambda u, a, b, c: c + a * (u + 0.05) ** b, (60, 1.5, 1)),
    ("logistic", 12 / (1 + np.exp(-1.1 * (x - 5))), 0.3, u,
     lambda u, a, k, m, c: c + a / (1 + np.exp(-k * (u - m))), (12, 10, 0.45, 0)),
]:
    y = np.round(truth + rng.normal(0, sd, x.size), 6)
    est, _ = curve_fit(fn, axis, y, p0=start, xtol=1e-12, ftol=1e-12, maxfev=20000)
    out["nonlinear"].append({"model": name, "x": clean(x), "y": clean(y), "params": est.tolist(),
                             "sse": float(((y - fn(axis, *est)) ** 2).sum())})

x = np.round(np.concatenate([rng.normal(0, 1, 25), rng.normal(1.5, 1, 20)]), 1)
u = [int(np.sign(x[t:, None] - x[None, :t]).sum()) for t in range(1, x.size)]
k = max(abs(v) for v in u)
out["pettitt"] = {
    "x": clean(x), "k": k, "index": 1 + next(i for i, v in enumerate(u) if abs(v) == k),
    "p": float(min(1, 2 * np.exp(-6 * k**2 / (x.size**3 + x.size**2)))),
}

out["distributions"] = {
    "t": [[t, df, float(st.t.cdf(t, df))] for t, df in [(0.5, 1), (2.1, 7), (-3.3, 30), (1.96, 5000)]],
    "f": [[f, a, b, float(st.f.cdf(f, a, b))] for f, a, b in [(0.7, 2, 9), (3.4, 5, 40), (12, 1, 3)]],
    "chi2": [[v, df, float(st.chi2.cdf(v, df))] for v, df in [(0.4, 1), (9.2, 5), (130, 100)]],
}

# ---- real observations: weekly Mauna Loa CO2 bundled with statsmodels (public
# domain; Keeling & Whorf 2004), as monthly means with the original gaps kept
co2 = sm.datasets.co2.load_pandas().data["co2"].resample("MS").mean()["1959":"2001"].round(4)
s, var_s = hirsch_slack(co2.to_numpy(), 12)
m = co2.to_numpy().reshape(-1, 12)
i, j = np.triu_indices(len(m), 1)
pair = (m[j] - m[i]) / (j - i)[:, None]
out["mauna_loa"] = {
    "first_year": 1959, "x": clean(co2), "missing": int(co2.isna().sum()), "s": float(s), "var_s": float(var_s),
    "seasonal_sen_per_year": float(np.nanmedian(pair)),
}

# ---- AR(1) persistence correction for annual trends. No library offers it, so
# this is a separate transcription, plus the exact variance of S for Gaussian
# AR(1) data (Hamed 2008) that its variance factor approximates.
out["ar1_trend"] = []
for n, phi, slope, gaps in [(20, 0.5, 0.0, 0), (40, 0.6, 0.05, 0), (40, 0.0, 0.03, 0), (45, 0.5, 0.05, 6)]:
    x = np.round(ar1(n, phi) + slope * np.arange(n), 6)
    if gaps:
        x[rng.choice(np.arange(1, n - 1), gaps, replace=False)] = np.nan
    t = np.flatnonzero(np.isfinite(x))
    obs, m = x[t], len(t)
    y = pd.Series(x - st.theilslopes(obs, t).slope * np.arange(n))
    y -= y.mean()
    adjacent = (y * y.shift(1)).dropna()
    r1 = adjacent.mean() * (m - 1) / (y**2).sum()
    rho = float(np.clip((m * r1 + 2) / (m - 4), 0, 0.95))
    k = np.arange(1, m)
    weights = (m - k) * (m - k - 1) * (m - k - 2.0)
    factor = 1 + 2 * (weights * 6 / np.pi * np.arcsin(rho**k / 2)).sum() / (m * (m - 1) * (m - 2))
    i, j = np.triu_indices(m, 1)
    c = rho ** np.abs(np.subtract.outer(np.arange(m), np.arange(m)))
    cross = c[np.ix_(j, j)] - c[np.ix_(i, j)] - c[np.ix_(j, i)] + c[np.ix_(i, i)]
    scale = np.sqrt(2 * (1 - c[i, j]))
    exact = (2 / np.pi * np.arcsin(np.clip(cross / np.outer(scale, scale), -1, 1))).sum()
    base = m * (m - 1) * (2 * m + 5) / 18
    s = float(np.sign(obs[j] - obs[i]).sum())
    dof = max(2.0, m * (1 - rho) / (1 + rho) - 2)
    z = (s - np.sign(s)) / np.sqrt(base * factor)
    out["ar1_trend"].append({"x": clean(x), "s": s, "rho": rho, "factor": float(factor), "exact_factor": float(exact / base),
                             "df": float(dof), "p": float(2 * st.t.sf(abs(z), dof))})

# Drought indices: gamma (SPI) and generalized logistic (SPEI) distributions, and FAO-56 radiation.
rng_climate = np.random.default_rng(77)
_x = np.sort(rng_climate.gamma(1.7, 60, 45))
_a, _, _b = st.gamma.fit(_x, floc=0)
_q = [20.0, 60.0, 120.0, 300.0]
out["spi_gamma"] = {"x": clean(_x), "q": _q, "cdf": [float(st.gamma.cdf(v, _a, scale=_b)) for v in _q]}
_y = rng_climate.gamma(3, 40, 45) - 90
_p = lmoments3.distr.glo.lmom_fit(_y)
_q = [-60.0, 0.0, 60.0, 150.0]
out["spei_logistic"] = {"x": clean(_y), "q": _q, "cdf": [float(lmoments3.distr.glo(**_p).cdf(v)) for v in _q]}
# FAO Irrigation and Drainage Paper 56, example 8: 20 degrees S, 3 September, Ra = 32.2 MJ/m2/day
out["fao56_radiation"] = {"latitude": -20, "day": 246, "ra": 32.2}
_t = np.arange(45) / 45
_e = st.genextreme.rvs(0.1, loc=38 + 1.2 * _t, scale=1.1, random_state=5)
def _nll(p):
    v = st.genextreme.logpdf(_e, -p[3], loc=p[0] + p[1] * _t, scale=np.exp(p[2]))
    return np.inf if not np.isfinite(v).all() else -v.sum() + p[3] ** 2 / 0.08
_f = min((minimize(_nll, [38, a, 0, -0.05], method="Nelder-Mead", options={"maxiter": 8000, "xatol": 1e-9, "fatol": 1e-11}) for a in (0, 1, 2)), key=lambda r: r.fun)
out["gev_shift"] = {"x": clean(_e), "t": clean(_t), "params": [round(float(v), 3) for v in _f.x]}

target = Path(__file__).with_name("statistics.json")
if "--check" not in sys.argv:
    target.write_text(json.dumps(out) + "\n")
    sys.exit()


def differences(new, old, where=""):
    if isinstance(new, dict) and isinstance(old, dict) and new.keys() == old.keys():
        for key in new:
            yield from differences(new[key], old[key], f"{where}/{key}")
    elif isinstance(new, (list, tuple)) and isinstance(old, list) and len(new) == len(old):
        for i, pair in enumerate(zip(new, old)):
            yield from differences(*pair, f"{where}/{i}")
    elif isinstance(new, float) and isinstance(old, (int, float)):
        if not np.isclose(new, old, rtol=1e-6, atol=1e-9):
            yield f"{where}: recomputed {new}, stored {old}"
    elif new != old:
        yield f"{where}: recomputed {new!r}, stored {old!r}"


versions = out.pop("versions")
found = list(differences(out, {k: v for k, v in json.loads(target.read_text()).items() if k != "versions"}))
print("\n".join(found[:20]) or f"All reference values reproduced with {versions}")
sys.exit(bool(found))
