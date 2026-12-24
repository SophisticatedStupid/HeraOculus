# Trend / Extreme-Value Cross-Validation

Generated: 2026-12-24

## Scope

In-house implementations are cross-checked against independent reference
implementations on seeded synthetic series and real observations (Mauna Loa CO2,
1959-2001, Keeling & Whorf 2004, bundled with statsmodels).

## Documented tolerances

Tolerances are fixed and are never loosened to hide a mismatch. Any row
with status `FAIL` is a genuine discrepancy requiring investigation.

- **mk_z**: 1e-06
- **mk_p**: 1e-06
- **mk_s**: 0.0
- **mk_var_s**: 1e-09
- **sen_slope**: 1e-09
- **hrao_p**: 0.02
- **hrao_z**: 0.05
- **hrao_var_s_ratio**: 0.1
- **gev_xi**: 0.0005
- **gev_mu**: 0.001
- **gev_sigma**: 0.001
- **gev_return_level**: 0.01

## Reference implementations

- Mann-Kendall / Theil-Sen / Hamed-Rao: [`pymannkendall`](https://pypi.org/project/pymannkendall/) (original_test, sens_slope, hamed_rao_modification_test)
- GEV: a separate maximum-likelihood fit (own likelihood, Nelder-Mead); the app itself uses SciPy

## Results

| Method | Series | Statistic | Ours | Reference | Abs diff | Tolerance | Status |
|--------|--------|-----------|------|-----------|----------|-----------|--------|
| Mann-Kendall | synthetic_increasing | Z | 7.98095867 | 7.98095867 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_increasing | p | 0.0 | 0.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_increasing | S | 686.0 | 686.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_increasing | var_S | 7366.66666667 | 7366.66666667 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_increasing | slope | 0.26239787 | 0.26239787 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | synthetic_increasing | Z | 7.98095867 | 7.98095867 | 0.0 | 0.05 | PASS |
| Hamed-Rao MK | synthetic_increasing | p | 0.0 | 0.0 | 0.0 | 0.02 | PASS |
| Hamed-Rao MK | synthetic_increasing | var_S_ratio | 1.0 | 1.0 | 0.0 | 0.1 | PASS |
| Mann-Kendall | synthetic_decreasing | Z | -7.07217798 | -7.07217798 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_decreasing | p | 0.0 | 0.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_decreasing | S | -608.0 | -608.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_decreasing | var_S | 7366.66666667 | 7366.66666667 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_decreasing | slope | -0.18215588 | -0.18215588 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | synthetic_decreasing | Z | -7.07217798 | -7.07217798 | 0.0 | 0.05 | PASS |
| Hamed-Rao MK | synthetic_decreasing | p | 0.0 | 0.0 | 0.0 | 0.02 | PASS |
| Hamed-Rao MK | synthetic_decreasing | var_S_ratio | 1.0 | 1.0 | 0.0 | 0.1 | PASS |
| Mann-Kendall | synthetic_none | Z | 0.01165103 | 0.01165103 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_none | p | 0.99070403 | 0.99070403 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_none | S | 2.0 | 2.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_none | var_S | 7366.66666667 | 7366.66666667 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_none | slope | 0.00017866 | 0.00017866 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | synthetic_none | Z | 0.01143148 | 0.01143148 | 0.0 | 0.05 | PASS |
| Hamed-Rao MK | synthetic_none | p | 0.9908792 | 0.9908792 | 0.0 | 0.02 | PASS |
| Hamed-Rao MK | synthetic_none | var_S_ratio | 1.03878189 | 1.03878189 | 0.0 | 0.1 | PASS |
| Mann-Kendall | synthetic_tied | Z | 8.50009878 | 8.50009878 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_tied | p | 0.0 | 0.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_tied | S | 727.0 | 727.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_tied | var_S | 7295.0 | 7295.0 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_tied | slope | 0.3125 | 0.3125 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | synthetic_tied | Z | 8.50009878 | 8.50009878 | 0.0 | 0.05 | PASS |
| Hamed-Rao MK | synthetic_tied | p | 0.0 | 0.0 | 0.0 | 0.02 | PASS |
| Hamed-Rao MK | synthetic_tied | var_S_ratio | 1.0 | 1.0 | 0.0 | 0.1 | PASS |
| Mann-Kendall | synthetic_ar1_trend | Z | 5.6973559 | 5.6973559 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_ar1_trend | p | 1e-08 | 1e-08 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_ar1_trend | S | 490.0 | 490.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_ar1_trend | var_S | 7366.66666667 | 7366.66666667 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_ar1_trend | slope | 0.16433292 | 0.16433292 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | synthetic_ar1_trend | Z | 3.51233285 | 3.51233285 | 0.0 | 0.05 | PASS |
| Hamed-Rao MK | synthetic_ar1_trend | p | 0.00044419 | 0.00044419 | 0.0 | 0.02 | PASS |
| Hamed-Rao MK | synthetic_ar1_trend | var_S_ratio | 2.63120913 | 2.63120913 | 0.0 | 0.1 | PASS |
| Mann-Kendall | synthetic_short | Z | 0.0 | 0.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_short | p | 1.0 | 1.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | synthetic_short | S | 1.0 | 1.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | synthetic_short | var_S | 3.66666667 | 3.66666667 | 0.0 | 1e-09 | PASS |
| Theil-Sen | synthetic_short | slope | 0.25 | 0.25 | 0.0 | 1e-09 | PASS |
| Mann-Kendall | real_mauna_loa_co2_annual_mean | Z | 9.4398093 | 9.4398093 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | real_mauna_loa_co2_annual_mean | p | 0.0 | 0.0 | 0.0 | 1e-06 | PASS |
| Mann-Kendall | real_mauna_loa_co2_annual_mean | S | 903.0 | 903.0 | 0.0 | 0.0 | PASS |
| Mann-Kendall | real_mauna_loa_co2_annual_mean | var_S | 9130.33333333 | 9130.33333333 | 0.0 | 1e-09 | PASS |
| Theil-Sen | real_mauna_loa_co2_annual_mean | slope | 1.37633929 | 1.37633929 | 0.0 | 1e-09 | PASS |
| Hamed-Rao MK | real_mauna_loa_co2_annual_mean | Z | 4.46533452 | 4.47043566 | 0.00510114 | 0.05 | PASS |
| Hamed-Rao MK | real_mauna_loa_co2_annual_mean | p | 7.99e-06 | 7.81e-06 | 1.9e-07 | 0.02 | PASS |
| Hamed-Rao MK | real_mauna_loa_co2_annual_mean | var_S_ratio | 4.46908324 | 4.45888986 | 0.01019337 | 0.1 | PASS |
| GEV | synthetic_gev_block_1 | shape_xi | -0.1421 | -0.14205582 | 4.418e-05 | 0.0005 | PASS |
| GEV | synthetic_gev_block_1 | location_mu | 9.7884 | 9.78841811 | 1.811e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_1 | scale_sigma | 1.9772 | 1.97724214 | 4.214e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_1 | return_level_T50 | 15.7111 | 15.71115746 | 5.746e-05 | 0.01 | PASS |
| GEV | synthetic_gev_block_2 | shape_xi | 0.4112 | 0.41123367 | 3.367e-05 | 0.0005 | PASS |
| GEV | synthetic_gev_block_2 | location_mu | 5.0683 | 5.06833254 | 3.254e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_2 | scale_sigma | 1.5002 | 1.50023228 | 3.228e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_2 | return_level_T50 | 19.5717 | 19.57295854 | 0.00125854 | 0.01 | PASS |
| GEV | synthetic_gev_block_3 | shape_xi | -0.0338 | -0.03386263 | 6.263e-05 | 0.0005 | PASS |
| GEV | synthetic_gev_block_3 | location_mu | 0.0086 | 0.00857639 | 2.361e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_3 | scale_sigma | 1.0843 | 1.08426916 | 3.084e-05 | 0.001 | PASS |
| GEV | synthetic_gev_block_3 | return_level_T50 | 3.9721 | 3.97173788 | 0.00036212 | 0.01 | PASS |
| GEV | real_mauna_loa_co2_annual_max | shape_xi | -0.1253 | -0.12527391 | 2.609e-05 | 0.0005 | PASS |
| GEV | real_mauna_loa_co2_annual_max | location_mu | 2.617 | 2.61702898 | 2.898e-05 | 0.001 | PASS |
| GEV | real_mauna_loa_co2_annual_max | scale_sigma | 0.713 | 0.71300671 | 6.71e-06 | 0.001 | PASS |
| GEV | real_mauna_loa_co2_annual_max | return_level_T50 | 4.8178 | 4.81764964 | 0.00015036 | 0.01 | PASS |

## Summary

- Comparisons run: 69
- Passed: 69
- Failed (discrepancy): 0
- Skipped: 0

> **Result: PASS** — all comparisons within documented tolerance.
