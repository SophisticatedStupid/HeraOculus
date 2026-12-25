"""Automatic machine learning on a table the user supplies."""

from __future__ import annotations

import json
import zlib

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError

from ..schemas import AutoMlRequest, LargeAutoMlRequest
from ..security import LIMIT_HEAVY, limiter, require_api_key
from ..services import jobs
from ..services.auto_ml_service import run_auto_ml
from .utils import run_heavy_task

router = APIRouter(prefix="/api/v1/ml", tags=["Machine Learning"], dependencies=[Depends(require_api_key)])

ML_TIMEOUT = 120.0
MAX_COMPRESSED = 5 * 1024 * 1024
MAX_UNCOMPRESSED = 60 * 1024 * 1024


@router.post("/auto")
@limiter.limit(LIMIT_HEAVY)
async def auto_ml(request: Request, payload: AutoMlRequest) -> dict:
    try:
        return await run_heavy_task(run_auto_ml, kwargs=payload.model_dump(), timeout=ML_TIMEOUT)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _read_table(request: Request) -> bytes:
    """The body, unpacked if it is gzip. Both sizes are limited while reading."""
    unpack = zlib.decompressobj(16 + zlib.MAX_WBITS) if request.headers.get("content-type", "").startswith("application/gzip") else None
    out = bytearray()
    received = 0
    try:
        async for chunk in request.stream():
            received += len(chunk)
            if received > MAX_COMPRESSED:
                raise HTTPException(status_code=413, detail="The table is too large. Use fewer rows or columns.")
            out += unpack.decompress(chunk, MAX_UNCOMPRESSED + 1 - len(out)) if unpack else chunk
            if len(out) > MAX_UNCOMPRESSED:
                raise HTTPException(status_code=413, detail="The table is too large. Use fewer rows or columns.")
    except zlib.error as exc:
        raise HTTPException(status_code=400, detail="The compressed table could not be read.") from exc
    return bytes(out)


@router.post("/jobs", status_code=202)
@limiter.limit(LIMIT_HEAVY)
async def start_job(request: Request) -> dict:
    """Start a calculation that may take minutes. Send the same JSON as /auto, optionally as application/gzip."""
    try:
        payload = LargeAutoMlRequest.model_validate_json(await _read_table(request))
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=json.loads(exc.json(include_input=False, include_url=False, include_context=False))) from exc
    try:
        return {"job": jobs.start(run_auto_ml, payload.model_dump())}
    except jobs.TooManyJobs as exc:
        raise HTTPException(status_code=503, detail="The server is busy with other large tables. Please try again in a few minutes.") from exc


@router.get("/jobs/{job}")
def job_status(job: str) -> dict:
    state = jobs.status(job)
    if state is None:
        raise HTTPException(status_code=404, detail="This calculation is no longer on the server. Please run it again.")
    return state


@router.post("/jobs/{job}/cancel")
def cancel_job(job: str) -> dict:
    if not jobs.cancel(job):
        raise HTTPException(status_code=404, detail="This calculation is no longer on the server.")
    return {"cancelled": True}
