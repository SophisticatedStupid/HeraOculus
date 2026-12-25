"""Checks alerts/rules.json against the newest NASA POWER days and emails what is new.

Runs daily in .github/workflows/alerts.yml; needs only the standard library.
Mail settings come from the repository secrets SMTP_HOST, SMTP_PORT, SMTP_USER,
SMTP_PASSWORD, ALERT_FROM and ALERT_TO, and are never printed. A rule sends one
email when its threshold is first crossed, and another only after it has gone back.
"""

from __future__ import annotations

import json
import os
import smtplib
import ssl
import sys
import urllib.parse
import urllib.request
from datetime import date, timedelta
from email.message import EmailMessage
from pathlib import Path

MEASURES = {
    "tmax": ("Daily maximum temperature", "°C", "T2M_MAX"),
    "tmin": ("Daily minimum temperature", "°C", "T2M_MIN"),
    "rain": ("Rain", "mm", "PRECTOTCORR"),
}
SETTINGS = ("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "ALERT_TO")


def download(rule: dict) -> dict[str, float]:
    parameter = MEASURES[rule["measure"]][2]
    query = urllib.parse.urlencode({
        "parameters": parameter, "community": "AG", "format": "JSON",
        "latitude": float(rule["latitude"]), "longitude": float(rule["longitude"]),
        "start": f"{date.today() - timedelta(days=int(rule['days']) + 14):%Y%m%d}", "end": f"{date.today():%Y%m%d}",
    })
    with urllib.request.urlopen(f"https://power.larc.nasa.gov/api/temporal/daily/point?{query}", timeout=60) as answer:
        return json.load(answer)["properties"]["parameter"][parameter]


def evaluate(rule: dict, values: dict[str, float]) -> tuple[str, float, bool] | None:
    """Last day with data, the value of its window and whether the threshold is crossed; None without a full window."""
    days = sorted(values)
    valid = [d for d in days if values[d] > -900]
    if not valid:
        return None
    end = days.index(valid[-1])
    window = [values[d] for d in days[max(0, end - rule["days"] + 1): end + 1]]
    if len(window) < rule["days"] or min(window) <= -900:
        return None
    value = sum(window) if rule["measure"] == "rain" else sum(window) / len(window)
    day = f"{valid[-1][:4]}-{valid[-1][4:6]}-{valid[-1][6:]}"
    return day, value, value > rule["threshold"] if rule["above"] else value < rule["threshold"]


def describe(rule: dict) -> str:
    name, unit, _ = MEASURES[rule["measure"]]
    span = "" if rule["days"] == 1 else f" ({'total' if rule['measure'] == 'rain' else 'mean'} over {rule['days']} days)"
    return f"{name}{span} {'above' if rule['above'] else 'below'} {rule['threshold']} {unit}"


def send(lines: list[str]) -> None:
    message = EmailMessage()
    message["Subject"] = f"HeraOculus: {len(lines)} climate alert{'s' if len(lines) > 1 else ''}"
    message["From"] = os.environ.get("ALERT_FROM") or os.environ["SMTP_USER"]
    message["To"] = os.environ["ALERT_TO"]
    message.set_content(
        "\n\n".join(lines) + "\n\nData: NASA POWER, a gridded estimate that is a few days old and may be revised. "
        "This is not an official warning: follow your national weather service.\n"
    )
    host, port = os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT") or 587)
    context = ssl.create_default_context()
    with smtplib.SMTP_SSL(host, port, timeout=60, context=context) if port == 465 else smtplib.SMTP(host, port, timeout=60) as server:
        if port != 465:
            server.starttls(context=context)
        server.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        server.send_message(message)


def main(rules_file: Path, state_file: Path) -> int:
    rules = json.loads(rules_file.read_text(encoding="utf-8"))["rules"] if rules_file.exists() else []
    if not rules:
        print("No alert rules.")
        return 0
    if missing := [name for name in SETTINGS if not os.environ.get(name)]:
        print(f"Rules exist, but these repository secrets are not set: {', '.join(missing)}")
        return 1
    before = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {}
    after, lines, failures = {}, [], 0
    for rule in rules:
        # An edited rule counts as a new one.
        key = f"{rule['id']}|{describe(rule)}"
        after[key] = before.get(key, False)
        try:
            state = evaluate(rule, download(rule))
        except (OSError, KeyError, ValueError) as error:
            print(f"Rule {rule['id']}: {type(error).__name__}")
            failures += 1
            continue
        if state is None:
            continue
        day, value, crossed = state
        if crossed and not after[key]:
            lines.append(f"{rule['name']}: {describe(rule)}.\nValue on {day}: {value:.1f} {MEASURES[rule['measure']][1]}.")
        after[key] = crossed
    if lines:
        send(lines)
    # Written only after the email has left, so a failed email is tried again tomorrow.
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(after), encoding="utf-8")
    print(f"{len(rules)} rules checked, {len(lines)} new alerts, {failures} could not be checked.")
    return 1 if failures == len(rules) else 0


if __name__ == "__main__":
    sys.exit(main(Path("alerts/rules.json"), Path("alerts-state/state.json")))
