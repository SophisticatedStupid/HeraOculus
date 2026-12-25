#!/usr/bin/env python3
"""Check the joined Terra and VIIRS vegetation record; writes docs/validation-ndvi.md.

    python scripts/validate_ndvi.py WORK_DIR      # the folder of build_ndvi.py
"""

from __future__ import annotations

import sys
import warnings
from pathlib import Path

import numpy as np

from build_ndvi import COLUMNS, ROWS, SOUTH, STEP, by_month, colours, series

BANDS = [("60-23° S", -60, -23), ("23° S-23° N", -23, 23), ("23-50° N", 23, 50), ("50-80° N", 50, 80)]
# South, north, west, east.
REGIONS = {"India": (10, 30, 72, 86), "Brazil": (-25, 0, -65, -42), "Australia": (-37, -15, 115, 150), "Congo basin": (-8, 4, 14, 29),
           "United States": (28, 48, -120, -75), "Sahel": (11, 16, -10, 35), "Eastern China": (25, 40, 103, 120)}
AREA = np.cos(np.radians(SOUTH + STEP * (np.arange(ROWS) + 0.5)))[:, None] * np.ones((1, COLUMNS))


def mean(field: np.ndarray, weight: np.ndarray) -> float:
    known = np.isfinite(field)
    return float(np.where(known, field, 0).ravel() @ (weight * known).ravel() / (weight * known).sum())


def drift(first: np.ndarray, second: np.ndarray, start: int) -> list[str]:
    lines = []
    for y in range(len(first) // 12):
        gap = first[12 * y:12 * y + 12] - second[12 * y:12 * y + 12]
        weight = np.broadcast_to(AREA, gap.shape)
        cells = [mean(gap, weight)]
        for _, low, high in BANDS:
            rows = slice(round((low - SOUTH) / STEP), round((high - SOUTH) / STEP))
            cells.append(mean(gap[:, rows], weight[:, rows]))
        lines.append(f"| {start + y} | " + " | ".join(f"{c:+.4f}" for c in cells) + " |")
    return lines


def left_over(gap: np.ndarray, offset: np.ndarray) -> list[float]:
    """Mean error, then its typical size for a cell and for blocks of 2 and 10 degrees."""
    rest = gap - np.tile(offset, (len(gap) // 12, 1, 1))
    use = np.isfinite(rest).mean(axis=0) >= 0.6
    error, weight = np.where(use, np.nanmean(rest, axis=0), 0), AREA * use
    out = [float((error * weight).sum() / weight.sum())]
    for size in (1, 4, 20):
        shape = (ROWS // size, size, COLUMNS // size, size)
        w = weight.reshape(shape).sum(axis=(1, 3))
        block = (error * weight).reshape(shape).sum(axis=(1, 3)) / np.maximum(w, 1e-9)
        w = np.where(w > 0.3 * w.max(), w, 0)
        out.append(float(np.sqrt((block**2 * w).sum() / w.sum())))
    return out


def yearly_slope(values: np.ndarray) -> np.ndarray:
    """Least-squares change per decade of yearly means, cell by cell; years need every month that the cell usually has."""
    months = values.reshape(-1, 12, ROWS, COLUMNS)
    usual = np.isfinite(months).mean(axis=0) >= 0.8
    complete = (np.isfinite(months) | ~usual).all(axis=1) & usual.any(axis=0)
    year = np.where(complete, np.nansum(np.where(usual, months, np.nan), axis=1) / np.maximum(usual.sum(axis=0), 1), np.nan)
    t = np.where(complete, np.arange(len(year))[:, None, None], np.nan)
    t = t - np.nanmean(t, axis=0)
    slope = 10 * np.nansum(t * year, axis=0) / np.nansum(t * t, axis=0)
    return np.where(complete.mean(axis=0) >= 0.8, slope, np.nan)


def trend_error(step: float) -> float:
    """Change per decade that a step at January 2020 adds to a trend over 2001-2025."""
    return float(10 * step * np.polyfit(np.arange(25), np.arange(25) >= 19, 1)[0])


def main() -> None:
    warnings.filterwarnings("ignore", message="Mean of empty slice|invalid value")
    work, table = Path(sys.argv[1]), colours()
    terra = series("MODIS_Terra", "2001-01", "2026-11", work, table)
    npp = series("VIIRS_SNPP", "2012-01", "2025-12", work, table)
    noaa = series("VIIRS_NOAA20", "2018-01", "2026-11", work, table)
    from_2012, from_2018 = terra[132:], terra[204:]

    head = "| Year | Land | " + " | ".join(b[0] for b in BANDS) + " |\n|---|---|" + "---|" * len(BANDS)
    # Learned without 2018 and 2019, the two years in which the join is then tested.
    bridge = by_month(from_2012[:72] - npp[:72]) + by_month(npp[96:] - noaa[24:96])
    gap = from_2018[:24] - noaa[:24]
    one_year = [left_over(gap[12 * (1 - y):12 * (2 - y)], np.nan_to_num(gap[12 * y:12 * y + 12], nan=np.nan)) for y in (0, 1)]
    rows = [
        ("No correction", left_over(gap, np.zeros((12, ROWS, COLUMNS)))),
        ("Bridge over Suomi NPP (used), learned without 2018-2019", left_over(gap, bridge)),
        ("Terra and NOAA-20 directly, one year tested on the other", list(np.mean(one_year, axis=0))),
        ("Bridge, tested on one year", list(np.mean([left_over(gap[:12], bridge), left_over(gap[12:], bridge)], axis=0))),
    ]
    offset = by_month(from_2012[:96] - npp[:96]) + by_month(npp[72:] - noaa[:96])
    # Suomi NPP saw 2017-2019 and 2020-2022 itself, so its change has no join in it.
    three = (from_2012[60:132], npp[60:132], np.concatenate([from_2012[60:96], noaa[24:60] + np.tile(offset, (3, 1, 1))]))
    seen = np.isfinite(three[0]) & np.isfinite(three[1]) & np.isfinite(three[2])
    steps = []
    for name, (s, n, w, e) in REGIONS.items():
        box = np.s_[:, round((s - SOUTH) / STEP):round((n - SOUTH) / STEP), round((w + 180) / STEP):round((e + 180) / STEP)]
        weight = np.broadcast_to(AREA, seen.shape)[box] * seen[box]
        change = [mean(v[box][36:], weight[36:]) - mean(v[box][:36], weight[:36]) for v in three]
        steps.append(f"| {name} | " + " | ".join(f"{c:+.4f}" for c in change) + f" | {change[2] - change[1]:+.4f} |")
    joined = np.concatenate([terra[:228], noaa[24:96] + np.tile(offset, (6, 1, 1))])
    only = terra[:300].copy()
    # One month of Terra was never published; leave it out of both.
    for v in (joined, only):
        v[np.tile(~np.isfinite(offset), (25, 1, 1))] = np.nan
    lacking = 12 * 24 + 3
    only[lacking] = np.nanmean(only[[lacking - 12, lacking - 24]], axis=0)
    slopes = [yearly_slope(only), yearly_slope(joined)]
    both = np.isfinite(slopes[0]) & np.isfinite(slopes[1])
    compare = []
    for name, low, high in [("Land", -60, 80), *BANDS]:
        rows_ = slice(round((low - SOUTH) / STEP), round((high - SOUTH) / STEP))
        a, b = (mean(np.where(both, s, np.nan)[rows_], AREA[rows_]) for s in slopes)
        compare.append(f"| {name} | {a:+.4f} | {b:+.4f} | {100 * (a - b) / abs(b):+.0f}% |")

    text = f"""# Vegetation record from two satellites

Made by `scripts/validate_ndvi.py`. All numbers are NDVI, averaged over land by area.

## Terra drifts after 2019, VIIRS does not

NASA stopped holding Terra's orbit in February 2020. Terra minus Suomi NPP:

{head}
{chr(10).join(drift(from_2012, npp, 2012))}

Terra minus NOAA-20, up to 2026 (11 months):

{head}
{chr(10).join(drift(from_2018[:96], noaa[:96], 2018) + drift(np.concatenate([from_2018[96:], np.full((1, ROWS, COLUMNS), np.nan)]), np.concatenate([noaa[96:], np.full((1, ROWS, COLUMNS), np.nan)]), 2026))}

NOAA-20 minus Suomi NPP, as a check that VIIRS itself is steady:

{head}
{chr(10).join(drift(noaa[:96], npp[72:], 2018))}

The record of the app therefore uses Terra to 2019 and NOAA-20 from 2020.

## How well the two parts fit together

Error that is left in 2018-2019, when both satellites were good. Part of it is the noise of those two years. The bridge in the app also learns from 2018-2019, so it rests on more years than the one tested here.

| Correction | Mean | One 0.5° cell | 2° block | 10° block |
|---|---|---|---|---|
{chr(10).join(f"| {n} | {v[0]:+.4f} | {v[1]:.4f} | {v[2]:.4f} | {v[3]:.4f} |" for n, v in rows)}

## Change across the join, against a satellite that was not switched

Mean of 2020-2022 minus mean of 2017-2019. Suomi NPP covers both periods by itself.

| Region | Terra alone | Suomi NPP alone | Joined record | Joined minus Suomi NPP |
|---|---|---|---|---|
{chr(10).join(steps)}

Suomi NPP also takes part in the correction, so this is not a fully independent test. It shows whether a change in 2020, such as the greening of India, is real or made by the join.

## What it changes

Trend of yearly means 2001-2025, per decade, over the cells that both records cover:

| | Terra alone | Joined record | Terra alone differs by |
|---|---|---|---|
{chr(10).join(compare)}

## Limits

- A step of about the error above can remain at January 2020. Over 2001-2025 it would change the trend of one cell by about {trend_error(rows[1][1][1]):.4f} per decade, of a 2° block by {trend_error(rows[1][1][2]):.4f}, of a 10° block by {trend_error(rows[1][1][3]):.4f} and of all land by {trend_error(abs(rows[1][1][0])):.4f}. The confidence intervals in the app do not include this. A smaller trend than that may come from the join.
- A cell has no value in calendar months in which the satellites could not be compared in three or more years. Compared with Terra alone, this leaves out about 12% of the months north of 50° N, mostly in winter, and 0.6% of the cells, mostly at coasts.
- The correction is one number for each cell and calendar month. It does not follow a change of land cover, for which the two instruments may differ in another way.
- After 2026 there is no second satellite in this record to check NOAA-20 with. NOAA-21 can take that role.
"""
    (Path(__file__).resolve().parents[1] / "docs" / "validation-ndvi.md").write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
