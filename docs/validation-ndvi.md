# Vegetation record from two satellites

Made by `scripts/validate_ndvi.py`. All numbers are NDVI, averaged over land by area.

## Terra drifts after 2019, VIIRS does not

NASA stopped holding Terra's orbit in February 2020. Terra minus Suomi NPP:

| Year | Land | 60-23° S | 23° S-23° N | 23-50° N | 50-80° N |
|---|---|---|---|---|---|
| 2012 | +0.0064 | -0.0090 | -0.0014 | +0.0069 | +0.0348 |
| 2013 | +0.0062 | -0.0086 | -0.0011 | +0.0061 | +0.0347 |
| 2014 | +0.0029 | -0.0112 | -0.0041 | +0.0026 | +0.0309 |
| 2015 | +0.0055 | -0.0079 | -0.0007 | +0.0036 | +0.0339 |
| 2016 | +0.0054 | -0.0077 | -0.0001 | +0.0028 | +0.0329 |
| 2017 | +0.0056 | -0.0078 | +0.0002 | +0.0032 | +0.0331 |
| 2018 | +0.0037 | -0.0105 | -0.0014 | +0.0022 | +0.0295 |
| 2019 | +0.0059 | -0.0091 | -0.0014 | +0.0029 | +0.0399 |
| 2020 | +0.0088 | -0.0070 | +0.0043 | +0.0052 | +0.0377 |
| 2021 | +0.0073 | -0.0073 | +0.0019 | +0.0040 | +0.0369 |
| 2022 | +0.0052 | -0.0080 | +0.0013 | +0.0025 | +0.0290 |
| 2023 | +0.0072 | -0.0065 | +0.0026 | +0.0035 | +0.0351 |
| 2024 | +0.0105 | -0.0007 | +0.0087 | +0.0050 | +0.0333 |
| 2025 | +0.0083 | +0.0008 | +0.0046 | +0.0053 | +0.0281 |

Terra minus NOAA-20, up to 2026 (11 months):

| Year | Land | 60-23° S | 23° S-23° N | 23-50° N | 50-80° N |
|---|---|---|---|---|---|
| 2018 | +0.0027 | -0.0095 | -0.0032 | +0.0030 | +0.0257 |
| 2019 | +0.0040 | -0.0095 | -0.0043 | +0.0032 | +0.0364 |
| 2020 | +0.0065 | -0.0065 | +0.0007 | +0.0051 | +0.0332 |
| 2021 | +0.0055 | -0.0070 | -0.0013 | +0.0045 | +0.0340 |
| 2022 | +0.0053 | -0.0049 | -0.0007 | +0.0059 | +0.0267 |
| 2023 | +0.0069 | -0.0040 | +0.0002 | +0.0063 | +0.0333 |
| 2024 | +0.0078 | +0.0002 | +0.0035 | +0.0062 | +0.0279 |
| 2025 | +0.0084 | +0.0037 | +0.0024 | +0.0088 | +0.0262 |
| 2026 | +0.0162 | +0.0206 | +0.0116 | +0.0137 | +0.0304 |

NOAA-20 minus Suomi NPP, as a check that VIIRS itself is steady:

| Year | Land | 60-23° S | 23° S-23° N | 23-50° N | 50-80° N |
|---|---|---|---|---|---|
| 2018 | +0.0009 | -0.0010 | +0.0018 | -0.0009 | +0.0035 |
| 2019 | +0.0017 | +0.0004 | +0.0029 | -0.0004 | +0.0039 |
| 2020 | +0.0022 | -0.0005 | +0.0036 | +0.0000 | +0.0048 |
| 2021 | +0.0016 | -0.0003 | +0.0032 | -0.0006 | +0.0032 |
| 2022 | -0.0003 | -0.0031 | +0.0020 | -0.0037 | +0.0023 |
| 2023 | +0.0001 | -0.0025 | +0.0025 | -0.0029 | +0.0017 |
| 2024 | +0.0025 | -0.0010 | +0.0053 | -0.0013 | +0.0055 |
| 2025 | -0.0004 | -0.0027 | +0.0023 | -0.0038 | +0.0013 |

The record of the app therefore uses Terra to 2019 and NOAA-20 from 2020.

## How well the two parts fit together

Error that is left in 2018-2019, when both satellites were good. Part of it is the noise of those two years. The bridge in the app also learns from 2018-2019, so it rests on more years than the one tested here.

| Correction | Mean | One 0.5° cell | 2° block | 10° block |
|---|---|---|---|---|
| No correction | +0.0018 | 0.0266 | 0.0195 | 0.0144 |
| Bridge over Suomi NPP (used), learned without 2018-2019 | -0.0011 | 0.0087 | 0.0059 | 0.0038 |
| Terra and NOAA-20 directly, one year tested on the other | +0.0000 | 0.0133 | 0.0091 | 0.0049 |
| Bridge, tested on one year | -0.0011 | 0.0110 | 0.0075 | 0.0045 |

## Change across the join, against a satellite that was not switched

Mean of 2020-2022 minus mean of 2017-2019. Suomi NPP covers both periods by itself.

| Region | Terra alone | Suomi NPP alone | Joined record | Joined minus Suomi NPP |
|---|---|---|---|---|
| India | +0.0391 | +0.0349 | +0.0335 | -0.0013 |
| Brazil | -0.0052 | -0.0094 | -0.0122 | -0.0028 |
| Australia | +0.0118 | +0.0101 | +0.0105 | +0.0003 |
| Congo basin | +0.0022 | -0.0053 | -0.0055 | -0.0002 |
| United States | -0.0049 | -0.0056 | -0.0057 | -0.0000 |
| Sahel | +0.0134 | +0.0116 | +0.0126 | +0.0010 |
| Eastern China | +0.0108 | +0.0073 | +0.0132 | +0.0059 |

Suomi NPP also takes part in the correction, so this is not a fully independent test. It shows whether a change in 2020, such as the greening of India, is real or made by the join.

## What it changes

Trend of yearly means 2001-2025, per decade, over the cells that both records cover:

| | Terra alone | Joined record | Terra alone differs by |
|---|---|---|---|
| Land | +0.0086 | +0.0077 | +11% |
| 60-23° S | +0.0049 | +0.0028 | +75% |
| 23° S-23° N | +0.0068 | +0.0046 | +50% |
| 23-50° N | +0.0103 | +0.0101 | +2% |
| 50-80° N | +0.0108 | +0.0119 | -10% |

## Limits

- A step of about the error above can remain at January 2020. Over 2001-2025 it would change the trend of one cell by about 0.0038 per decade, of a 2° block by 0.0026, of a 10° block by 0.0017 and of all land by 0.0005. The confidence intervals in the app do not include this. A smaller trend than that may come from the join.
- A cell has no value in calendar months in which the satellites could not be compared in three or more years. Compared with Terra alone, this leaves out about 12% of the months north of 50° N, mostly in winter, and 0.6% of the cells, mostly at coasts.
- The correction is one number for each cell and calendar month. It does not follow a change of land cover, for which the two instruments may differ in another way.
- After 2026 there is no second satellite in this record to check NOAA-20 with. NOAA-21 can take that role.
