---
title: 'HeraOculus: climate and Earth observation analysis in the browser with tested error rates'
tags:
  - climate
  - trend analysis
  - extreme value statistics
  - remote sensing
  - TypeScript
  - Python
authors:
  - name: Khan Tahsin Abrar
    affiliation: 1
affiliations:
  - name: "TODO: affiliation"
    index: 1
date: 25 December 2026
bibliography: paper.bib
---

<!-- DRAFT for the author to check. Every number names its file in a "Source" comment. -->

# Summary

HeraOculus is a web application for analysing climate and Earth observation data without writing code. A user picks a point, a country, a state, a district, a river basin or an uploaded outline. The app downloads public data for that place and tests for trends, droughts, heatwaves, changes in extremes and links with climate cycles such as El Niño. It also shows climate model projections, maps floods from radar images, relates crop yields to weather, estimates exposure to fine particles, and trains machine learning models on a user's own table. Each result is shown with its uncertainty, its limits, its data version and its references, and can be exported as a report or as a Python notebook or R script that recomputes the main trends.

# Statement of need

Trends in environmental data are easy to compute and easy to overstate. Neighbouring values are related, which makes the usual Mann-Kendall test report trends that are not there [@hamed1998]. Testing every cell of a map produces apparent findings by chance, a problem that remains common in atmospheric research [@wilks2016]. Researchers, students and public agencies who do not program often meet these corrections only as options they must know to look for. HeraOculus applies them by default and measures how often its own methods are wrong.

# State of the field

Google Earth Engine offers a large data catalogue and planetary-scale computing, mainly through code [@gorelick2017]. Climate Engine provides maps and time series of climate and satellite data through a web interface built on Earth Engine [@huntington2017]. The package pyMannKendall implements the Mann-Kendall family of trend tests in Python [@hussain2019]. HeraOculus does not replace these tools: it generates Earth Engine scripts for larger areas and uses pyMannKendall as a reference in its tests. Its focus is the step after the data have been found: a test that allows for persistence, a correction for many tests, an interval, and a plain statement of what the result cannot show.

# Methods and design

The statistics for exploration run in the browser in TypeScript, so most analyses need no server. A Python service handles rasters, extreme value fits, Bayesian models and machine learning. Trends use the Theil-Sen slope [@sen1968] with a Mann-Kendall test corrected for first-order autoregressive persistence. Tables and maps of trends are corrected with the false discovery rate [@benjamini1995]. Return levels carry profile likelihood intervals, and values above a threshold are grouped into events when they cluster in time. Machine learning models are tested on the latest dates, on whole map areas or on whole groups, are compared with a simple guess, and give prediction ranges by split conformal inference [@lei2018]. Weather data come mainly from NASA POWER, which is based on the MERRA-2 reanalysis [@gelaro2017]; the app compares them with weather stations and warns when the input data appear to jump.

# Validation

A validation suite runs on every pull request. It compares results with independent implementations and simulates data whose true answer is known.

<!-- Source: docs/validation-frontend.md, rows "Mann-Kendall, AR(1) persistence", "Mann-Kendall, Hamed-Rao", "Benjamini-Hochberg" -->
With 40 yearly values, no trend and a lag-1 correlation of 0.6, the default trend test raises a false alarm in 5.8% of 1,500 simulations at a nominal 5%, against 18.9% of 800 simulations for the Hamed-Rao correction that the app offers as an option. The default test has a cost: a trend of 0.05 standard deviations a year at a correlation of 0.3 is found in only 54.5% of 600 simulations.

<!-- Source: docs/validation-methods.md, rows "Peaks-over-threshold 95% interval" and "declustering turned off" -->
For strongly clustered daily extremes (correlation 0.9), 95% intervals for return levels contain the true value 96.2% of the time with grouping of events, and 68.5% without it.

<!-- Source: docs/validation-flood.md, row "test, 90, VH, -22 dB (used)" -->
The water step of the flood map was tuned on one part of the hand-labelled Sen1Floods11 scenes [@bonafilia2020] and scored once on another. On the 90 test scenes, 78% of the mapped water is real and 70% of the real water is found (intersection over union 0.58). The comparison of a flood image with an earlier one was tested on simulated scenes only.

# Limitations

Reanalysis cells of about 50 km smooth local extremes and can jump when the satellites behind them change. The vegetation record for areas joins MODIS on Terra, to 2019, and VIIRS on NOAA-20, from 2020; a step that remains there can shift a 25-year trend by about 0.002 NDVI per decade over a region of 10 degrees, which the intervals do not include. The trend test assumes first-order persistence; noise with longer memory, simulated as a second-order process, raised its false alarm rate to 10.4%. <!-- Source: docs/validation-frontend.md, row "40 years, no trend, AR(2) noise (0.3, 0.2)" --> Flood maps miss water under vegetation and between buildings. The health estimates for fine particles apply to populations, not to single persons, and rest on studies made mostly in cleaner air. The app has not yet been evaluated in a study with users.

# AI usage disclosure

Much of the code, the tests, the documentation and this draft were written with a generative AI assistant (Claude Code) under the direction of the author. The numerical checks above compare the code with independent packages and simulations. TODO: the author confirms having reviewed the code and the text, and describes how.

# Acknowledgements

The app rests on open data from NASA, NOAA, the CMIP6 modelling groups, Washington University in St. Louis, HydroSHEDS, OpenStreetMap contributors and Natural Earth.

# References
