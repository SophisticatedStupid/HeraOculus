"""Regenerate tests/reference/causal.json with Tigramite and statsmodels.

    pip install tigramite==6.0.0.0 statsmodels
    python tests/reference/generate_causal.py
"""

import json
from pathlib import Path

import numpy as np
from statsmodels.tsa.stattools import grangercausalitytests
from tigramite import data_processing as pp
from tigramite.independence_tests.parcorr import ParCorr
from tigramite.pcmci import PCMCI

rng = np.random.default_rng(42)
steps, max_lag = 300, 3
x = np.zeros((steps, 4))
e = rng.normal(size=(steps, 4))
for t in range(3, steps):
    x[t, 0] = 0.7 * x[t - 1, 0] + e[t, 0]
    x[t, 1] = 0.6 * x[t - 1, 1] + 0.5 * x[t - 1, 0] + e[t, 1]
    x[t, 2] = 0.5 * x[t - 1, 2] - 0.4 * x[t - 2, 0] + e[t, 2]
    x[t, 3] = 0.3 * x[t - 1, 3] + 0.4 * x[t - 1, 2] + 0.4 * e[t, 1] + e[t, 3]
x = np.round(x, 6)

result = PCMCI(pp.DataFrame(x), ParCorr(), verbosity=0).run_pcmci(tau_min=0, tau_max=max_lag, pc_alpha=0.2)

# The app uses only steps with 2 * max_lag values before them, so statsmodels gets the same steps.
granger = {
    f"{a}_{b}": float(grangercausalitytests(np.column_stack([x[max_lag:, b], x[max_lag:, a]]), [max_lag])[max_lag][0]["ssr_ftest"][0])
    for a in range(4) for b in range(4) if a != b
}


def digits(matrix):
    return [[[float(f"{v:.10g}") for v in lags] for lags in row] for row in matrix]


Path(__file__).with_name("causal.json").write_text(json.dumps({
    "about": "Tigramite PCMCI (ParCorr, tau 0-3, pc_alpha 0.2) and statsmodels Granger F (3 lags); see generate_causal.py",
    "maxLag": max_lag, "values": x.T.tolist(),
    "strength": digits(result["val_matrix"]), "p": digits(result["p_matrix"]), "granger": granger,
}, separators=(",", ":")) + "\n")
