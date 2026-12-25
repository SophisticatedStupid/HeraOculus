"""Long calculations that outlive one web request.

Each job runs in its own process and keeps its state in a private folder, so
any worker process of the same server can answer questions about it. A server
that is replaced forgets its jobs; the app then says so and asks to run again.
"""

from __future__ import annotations

import json
import logging
import multiprocessing as mp
import os
import re
import secrets
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("heraoculus.jobs")

ROOT = Path(os.getenv("HERAOCULUS_JOB_DIR") or Path(tempfile.gettempdir()) / "heraoculus_jobs")
MAX_RUNNING = int(os.getenv("HERAOCULUS_MAX_BACKGROUND_JOBS") or 2)
KEEP_SECONDS = 3600
TIMEOUT_SECONDS = 1800
_ID = re.compile(r"[A-Za-z0-9_-]{32}")


class TooManyJobs(Exception):
    pass


class Cancelled(Exception):
    pass


def _write(folder: Path, name: str, value: Any) -> None:
    """Readers see the old file or the new one, never half of one."""
    part = folder / f".{name}.part"
    part.write_text(json.dumps(value), encoding="utf-8")
    part.replace(folder / name)


def _read(path: Path) -> Optional[dict]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _alive(pid: Optional[int]) -> bool:
    if not pid:
        return False
    for child in mp.active_children():  # also collects finished ones, which would look alive
        if child.pid == pid:
            return child.is_alive()
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _run(folder: str, func: Callable, kwargs: dict) -> None:
    path = Path(folder)
    started = time.time()

    def progress(fraction: float, message: str) -> None:
        if (path / "cancel").exists():
            raise Cancelled
        if time.time() - started > TIMEOUT_SECONDS:
            raise ValueError(f"The calculation took longer than {TIMEOUT_SECONDS // 60} minutes. Use fewer rows or columns.")
        _write(path, "status.json", {"state": "running", "progress": fraction, "message": message, "pid": os.getpid()})

    try:
        progress(0.0, "Starting")
        result = func(**kwargs, progress=progress)
        _write(path, "result.json", result)
        _write(path, "status.json", {"state": "done", "progress": 1.0, "message": "Done"})
    except Cancelled:
        _write(path, "status.json", {"state": "cancelled", "message": "Cancelled"})
    except ValueError as exc:  # problems with the table, written for the user
        _write(path, "status.json", {"state": "failed", "message": str(exc)})
    except Exception:
        logger.exception("Background job failed")
        _write(path, "status.json", {"state": "failed", "message": "The calculation failed because of an internal error."})


def _clean() -> int:
    """Remove old jobs and count the running ones."""
    running = 0
    for folder in ROOT.iterdir():
        try:
            age = time.time() - folder.stat().st_mtime
        except OSError:
            continue
        status = _read(folder / "status.json") or {}
        if status.get("state") in ("queued", "running") and age < TIMEOUT_SECONDS + 60 and (_alive(status.get("pid")) or age < 30):
            running += 1
        elif age > KEEP_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
    return running


def start(func: Callable, kwargs: dict) -> str:
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    if _clean() >= MAX_RUNNING:
        raise TooManyJobs
    job = secrets.token_urlsafe(24)
    folder = ROOT / job
    folder.mkdir(mode=0o700)
    _write(folder, "status.json", {"state": "queued", "progress": 0.0, "message": "Waiting to start"})
    mp.get_context("spawn").Process(target=_run, args=(str(folder), func, kwargs), daemon=True).start()
    return job


def _folder(job: str) -> Optional[Path]:
    """The id is a secret random name; anything else, such as a path, is refused."""
    if not _ID.fullmatch(job):
        return None
    folder = ROOT / job
    return folder if folder.is_dir() else None


def status(job: str) -> Optional[dict]:
    folder = _folder(job)
    if folder is None:
        return None
    state = _read(folder / "status.json") or {"state": "queued", "message": "Waiting to start"}
    pid = state.pop("pid", None)
    if state["state"] == "running" and not _alive(pid):
        # It may have finished between the two looks.
        state = _read(folder / "status.json") or state
        state.pop("pid", None)
        if state["state"] == "running":
            state = {"state": "failed", "message": "The calculation stopped unexpectedly, probably for lack of memory. Use fewer rows."}
    if state["state"] == "done":
        state["result"] = _read(folder / "result.json")
    return state


def cancel(job: str) -> bool:
    folder = _folder(job)
    if folder is None:
        return False
    (folder / "cancel").touch()
    return True
