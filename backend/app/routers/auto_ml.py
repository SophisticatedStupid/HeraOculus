"""Automatic machine learning on a table the user supplies."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

from ..schemas import AutoMlRequest
from ..security import LIMIT_HEAVY, limiter, require_api_key
from ..services.auto_ml_service import run_auto_ml
from .utils import run_heavy_task

router = APIRouter(prefix="/api/v1/ml", tags=["Machine Learning"], dependencies=[Depends(require_api_key)])

ML_TIMEOUT = 120.0


@router.post("/auto")
@limiter.limit(LIMIT_HEAVY)
async def auto_ml(request: Request, payload: AutoMlRequest) -> dict:
    try:
        return await run_heavy_task(run_auto_ml, kwargs=payload.model_dump(), timeout=ML_TIMEOUT)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
