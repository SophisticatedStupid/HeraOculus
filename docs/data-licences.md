# Data and their licences

The MIT licence of this repository covers the code. The data keep the licence of their makers. Cite the data as well as the app: every report, notebook and CSV file names its source and download date.

## Files in this repository

| Folder in `public/data` | Source | Licence | Made by |
|---|---|---|---|
| `countries.geojson`, `ne_50m_admin_0_countries.zip` | Natural Earth 1:50m, 5.1.1 | Public domain | `scripts/build_countries.py` |
| `admin1/` | Natural Earth 1:10m states and provinces | Public domain | `scripts/build_regions.py` |
| `admin2/` | Overture Maps divisions 2026-12-16.0, from OpenStreetMap contributors and others | **ODbL 1.0** | `scripts/build_regions.py` |
| `basin/` | HydroBASINS level 5 in BasinATLAS 1.0 (Lehner & Grill 2013; Linke et al. 2019), doi:10.6084/m9.figshare.9890531 | CC BY 4.0 | `scripts/build_regions.py` |
| `air/` | SatPM2.5 V6.GL.02.02 (Shen et al. 2024), doi:10.1021/acsestair.3c00054; population: Wang, Meng & Long (2022), doi:10.6084/m9.figshare.19608594 | CC BY 4.0 | `scripts/build_air_quality.py` |
| `ndvi/` | MODIS Terra MOD13A3 to 2019, doi:10.5067/MODIS/MOD13A3.061, and VIIRS NOAA-20 VJ113A3 from 2020, doi:10.5067/VIIRS/VJ113A3.002, adjusted with VIIRS Suomi NPP; read from NASA GIBS maps | Free and open; name NASA | `scripts/build_ndvi.py` |
| `no2/` | OMI on Aura, OMNO2d v004, NASA GES DISC, read from NASA GIBS maps | Free and open; name NASA | `scripts/build_no2.py` |
| `ozone/` | OMI/MLS tropospheric column ozone, J. R. Ziemke, NASA Goddard, doi:10.5281/zenodo.14872260 | CC BY 4.0; values rounded to 1/3 Dobson unit | `scripts/build_ozone.py` |
| `../fonts/` | Arimo, The Arimo Project Authors, reduced to the letters the figures need | SIL Open Font License 1.1 (`OFL.txt`) | |
| `cmip6/` | 16 CMIP6 models from the Pangeo/ESGF archive on Google Cloud | See the [CMIP6 terms of use](https://pcmdi.llnl.gov/CMIP6/TermsOfUse/TermsOfUse6-2.html); CC BY 4.0 for most models | `scripts/build_cmip6.py` |
| `climate_cycles.json` | Computed from NASA POWER (MERRA-2) | Free to use, name NASA POWER | `scripts/build_climate_cycles.py` |
| `global_temperature.json` | Berkeley Earth yearly global mean | **CC BY-NC 4.0: not for commercial use** | `scripts/build_global_temperature.py` |
| `stations.json` | NOAA GHCN-Daily station list | Public domain | `scripts/build_stations.py` |

Two of these need care:

- **Districts (ODbL):** if you publish a changed version of the district outlines, it must stay under ODbL. Maps and results made with them only need the credit "© OpenStreetMap contributors, Overture Maps Foundation".
- **Berkeley Earth (non-commercial):** used only by the "Warming and odds" tab. For commercial use, ask Berkeley Earth or replace the file with another global mean, such as NOAA's or HadCRUT5.

## Data the app downloads when you use it

| Source | Used for | Licence |
|---|---|---|
| NASA POWER, MODIS (ORNL DAAC), VIIRS, GPM IMERG, SMAP, GIBS, FIRMS | Weather, vegetation, rain, soil moisture, sea surface temperature, methane, carbon monoxide, upper-air temperature, map tiles, fires | Free and open; name the source |
| ERA5 through Open-Meteo | Second daily dataset | CC BY 4.0; the free Open-Meteo service is for non-commercial use |
| NOAA GHCN-Daily, NOAA CO-OPS, USGS NWIS | Weather stations, tides, rivers | Public domain |
| CHIRPS (Climate Hazards Center) | Rain | Free to use, cite the authors |
| World Bank, AG.YLD.CREL.KG (from FAO) | Cereal yields | CC BY 4.0 |
| CARTO and OpenStreetMap | Background map | ODbL, credit on the map |

Outlines show who controls an area on the ground or how the source draws it. They are not a statement on any dispute.
