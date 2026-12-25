#!/usr/bin/env python3
"""Bundle Berkeley Earth's yearly global mean temperature for the "Warming and odds" tab.

    python scripts/build_global_temperature.py

Berkeley Earth's data are for non-commercial use (CC BY-NC 4.0); see docs/data-licences.md.
"""

import json
import re
from datetime import datetime, timezone
from pathlib import Path

import requests

URL = "https://berkeley-earth-temperature.s3.us-west-1.amazonaws.com/Global/Land_and_Ocean_summary.txt"

response = requests.get(URL, timeout=60)
response.raise_for_status()
text = response.content.decode("latin-1")
rows = [line.split() for line in text.splitlines() if line.strip() and not line.startswith("%")]
values = {int(r[0]): float(r[1]) for r in rows}
before = [values[y] for y in range(1850, 1901)]
base = sum(before) / len(before)
years = sorted(values)
assert years == list(range(years[0], years[-1] + 1))
run = re.search(r"ocean analysis was published on (\S+)", text)
Path(__file__).resolve().parent.parent.joinpath("public/data/global_temperature.json").write_text(json.dumps({
    "source": f"Berkeley Earth Land/Ocean Temperature Record (Rohde & Hausfather 2020, doi:10.5194/essd-12-3469-2020), published {run.group(1) if run else 'date not stated'}, relative to 1850-1900",
    "downloadedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    "years": years,
    "values": [round(values[y] - base, 3) for y in years],
}, separators=(",", ":")))
print(years[0], years[-1], round(values[years[-1]] - base, 2))
