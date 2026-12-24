"""Profile-likelihood confidence intervals for GEV return levels.

A percentile bootstrap of 40 annual maxima gives "95%" intervals that hold only
about 85% of the time, because the sampling distribution of a return level is
strongly skewed. The profile likelihood (Coles 2001, sections 2.6.6 and 3.3.3)
follows that skew: the interval holds every return level z whose best
attainable log-likelihood is within a cutoff of the maximum.

The usual cutoff, half the 95% point of chi-squared(1), is exact only for long
records. Half the 95% point of F(1, n - 3) is used instead; it is slightly wider
for short records and tends to the same value. Measured coverage is in
docs/validation-methods.md.
"""

from __future__ import annotations

import math
from functools import lru_cache
from typing import Optional

import numpy as np
from scipy import optimize, stats

_INFEASIBLE = 1e10


def _reduced_level(xi: float, y: float) -> float:
    """(z - mu) / sigma for the level exceeded with probability p, y = -log(1 - p)."""
    return -math.log(y) if abs(xi) < 1e-6 else (y**-xi - 1.0) / xi


def _nll(mu: float, log_sigma: float, xi: float, x: np.ndarray) -> float:
    # Below xi = -1 the likelihood is unbounded, so no maximum exists there.
    if xi <= -1.0 or abs(log_sigma) > 50 or abs(xi) > 5:
        return _INFEASIBLE
    z = (x - mu) * math.exp(-log_sigma)
    if abs(xi) < 1e-6:
        if z.min() < -50:
            return _INFEASIBLE
        return float(x.size * log_sigma + z.sum() + np.exp(-z).sum())
    t = 1.0 + xi * z
    if t.min() <= 0:
        return _INFEASIBLE
    log_t = np.log(t)
    exponent = -log_t / xi
    if exponent.max() > 50:
        return _INFEASIBLE
    return float(x.size * log_sigma + (1.0 + 1.0 / xi) * log_t.sum() + np.exp(exponent).sum())


def _parameters(free: float, xi, z: float, y: float):
    """(mu, log sigma) of the GEV whose return level is z, given xi and one free parameter.

    Rare levels leave mu free and solve for sigma: solving for mu instead would
    subtract two huge numbers and leave a valley too thin to search. Common
    levels (y near 1) coincide with mu, so there log sigma is the free one.
    """
    reduced = (y**-xi - 1.0) / xi
    if y < 0.8:
        with np.errstate(invalid="ignore", divide="ignore"):
            return free, np.log((z - free) / reduced)
    return z - np.exp(free) * reduced, free


def _best_on_grid(z: float, y: float, mu: float, log_sigma: float, x: np.ndarray) -> tuple[float, float]:
    """Coarse global search over (free parameter, xi).

    Local searches alone stall on the edge of the feasible region when the tail
    is heavy, which makes intervals too short.
    """
    free = mu + math.exp(log_sigma) * np.linspace(-2.5, 2.5, 26) if y < 0.8 else log_sigma + np.linspace(-2.0, 3.0, 26)
    free, shape = np.meshgrid(free, np.linspace(-0.97, 3.03, 65), indexing="ij")
    location, scale = np.broadcast_arrays(*_parameters(free, shape, z, y))
    with np.errstate(over="ignore", invalid="ignore"):
        t = 1.0 + shape[..., None] * (x - location[..., None]) * np.exp(-scale)[..., None]
        log_t = np.log(np.maximum(t, 1e-300))
        value = x.size * scale + (1.0 + 1.0 / shape) * log_t.sum(-1) + np.exp(-log_t / shape[..., None]).sum(-1)
        value = np.where((t.min(-1) > 0) & np.isfinite(value), value, np.inf)
    i = np.unravel_index(np.argmin(value), value.shape)
    return float(free[i]), float(shape[i])


def _minimise(fun, starts, tol: float) -> tuple[float, np.ndarray]:
    """Best Nelder-Mead result over several starting points."""
    options = {"xatol": 10 * tol, "fatol": tol, "maxiter": 600}
    best = min((optimize.minimize(fun, s, method="Nelder-Mead", options=options) for s in starts), key=lambda r: r.fun)
    return float(best.fun), best.x


def gev_profile_intervals(
    maxima: np.ndarray,
    params: tuple[float, float, float],
    exceedance: list[float],
    confidence: float = 0.95,
) -> list[tuple[Optional[float], Optional[float]]]:
    """Interval for the level exceeded with each per-block probability.

    params is a (mu, sigma, xi) estimate with positive xi for heavy tails. A
    bound is None when the likelihood does not limit it.
    """
    centre, spread = float(np.mean(maxima)), float(np.std(maxima))
    if len(maxima) < 5 or not spread > 0:
        return [(None, None)] * len(exceedance)
    x = (np.asarray(maxima, dtype=float) - centre) / spread
    given = ((params[0] - centre) / spread, math.log(max(params[1] / spread, 1e-6)), params[2])
    floor, mle = _minimise(lambda t: _nll(t[0], t[1], t[2], x), [given, (-0.45, math.log(0.78), 0.05)], 1e-7)
    if floor >= _INFEASIBLE:
        return [(None, None)] * len(exceedance)
    mu, log_sigma, xi = mle
    cutoff = stats.f.ppf(confidence, 1, len(x) - 3) / 2.0

    def bound(estimate: float, y: float, sign: int) -> Optional[float]:
        state = np.array([mu if y < 0.8 else log_sigma, xi])

        @lru_cache(maxsize=None)  # the search starts from earlier results, so a repeat could differ
        def excess(z: float) -> float:
            """Drop in log-likelihood at level z, relative to the cutoff."""
            nonlocal state

            def fun(t):
                shape = t[1] if abs(t[1]) > 1e-6 else 1e-6
                if abs(shape) > 5 or t[0] > 50:
                    return _INFEASIBLE
                location, scale = _parameters(t[0], shape, z, y)
                return _nll(location, scale, shape, x) if math.isfinite(scale) else _INFEASIBLE

            value, best = _minimise(fun, [state, _best_on_grid(z, y, mu, log_sigma, x)], 1e-4)
            if value < _INFEASIBLE:
                state = best  # neighbouring levels have similar parameters
            return min(value - floor - cutoff, 1e3)

        inside = estimate
        step = max(abs(estimate - mu), 0.5) * (0.25 if sign > 0 else 0.1)
        for _ in range(40):
            outside = inside + sign * step
            if excess(outside) > 0:
                break
            inside = outside
            step *= 1.5
        else:
            return None
        while abs(outside - inside) > 0.2 * abs(outside - estimate):  # leave the steep far side
            middle = (inside + outside) / 2.0
            if excess(middle) > 0:
                outside = middle
            else:
                inside = middle
        root = optimize.brentq(excess, inside, outside, xtol=1e-3 * max(1.0, abs(outside - estimate)))
        return centre + spread * root

    result = []
    for p in exceedance:
        if not 0.0 < p < 1.0:
            result.append((None, None))
            continue
        y = -math.log1p(-p)
        estimate = mu + math.exp(log_sigma) * _reduced_level(xi, y)
        result.append((bound(estimate, y, -1), bound(estimate, y, 1)))
    return result
