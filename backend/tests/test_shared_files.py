"""Runs the notebook that the app exports, and the daily alert job."""

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SAMPLE = ROOT / "tests" / "reference" / "notebook.ipynb"


def test_exported_notebook_repeats_the_numbers_of_the_app():
    """The sample is written by tests/sharing.test.ts with the app's own code."""
    cells = [c for c in json.loads(SAMPLE.read_text(encoding="utf-8"))["cells"] if c["cell_type"] == "code"]
    scope: dict = {}
    exec("".join(cells[0]["source"]), scope)  # the statistics
    helpers = "".join(cells[1]["source"]).replace("import matplotlib.pyplot as plt\n", "")
    exec(helpers, scope)
    scope["show"] = lambda *a: None
    checked = 0
    for cell in cells[2:]:
        exec("".join(cell["source"]), scope)
        assert scope["result"]["agrees"].all(), scope["result"].to_string()
        checked += len(scope["result"])
    assert checked == 6


@pytest.fixture
def alerts(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location("check_alerts", ROOT / "scripts" / "check_alerts.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for name in module.SETTINGS:
        monkeypatch.setenv(name, "x")
    module.sent = []
    monkeypatch.setattr(module, "send", module.sent.append)
    module.rules, module.state = tmp_path / "rules.json", tmp_path / "state" / "state.json"
    rule = {"id": "a", "name": "Dhaka", "latitude": 23.8, "longitude": 90.4, "measure": "rain", "days": 3, "above": True, "threshold": 100}
    module.rules.write_text(json.dumps({"rules": [rule]}))
    return module


def test_one_email_per_crossing(alerts, monkeypatch):
    def day(*rain):
        monkeypatch.setattr(alerts, "download", lambda rule: {f"202601{i + 1:02d}": v for i, v in enumerate(rain)})
        assert alerts.main(alerts.rules, alerts.state) == 0

    day(10, 40, 30, 50, -999)
    assert len(alerts.sent) == 1 and "Value on 2026-01-04: 120.0 mm" in alerts.sent[0][0]
    day(10, 40, 30, 50, 60)
    assert len(alerts.sent) == 1  # still above: nothing new
    day(0, 0, 0)
    day(50, 50, 50)
    assert len(alerts.sent) == 2


def test_failures_are_visible_and_tried_again(alerts, monkeypatch, capsys):
    monkeypatch.setattr(alerts, "download", lambda rule: {"20260101": 50, "20260102": 50, "20260103": 50})

    def refuse(lines):
        raise OSError("mail server refused")

    monkeypatch.setattr(alerts, "send", refuse)
    with pytest.raises(OSError):
        alerts.main(alerts.rules, alerts.state)
    assert not alerts.state.exists()
    monkeypatch.setattr(alerts, "send", alerts.sent.append)
    alerts.main(alerts.rules, alerts.state)
    assert len(alerts.sent) == 1

    monkeypatch.delenv("SMTP_PASSWORD")
    assert alerts.main(alerts.rules, alerts.state) == 1
    assert "SMTP_PASSWORD" in capsys.readouterr().out

    def offline(rule):
        raise OSError

    monkeypatch.setenv("SMTP_PASSWORD", "x")
    monkeypatch.setattr(alerts, "download", offline)
    assert alerts.main(alerts.rules, alerts.state) == 1


def test_no_rules_is_quiet(alerts):
    assert alerts.main(ROOT / "alerts" / "rules.json", alerts.state) == 0
