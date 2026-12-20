"""Rate-limit storage configuration (RATE_LIMIT_STORAGE_URI)."""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded

from app.security import (
    build_limiter,
    rate_limit_storage_uri,
    redact_storage_uri,
)


def test_storage_uri_defaults_to_memory(monkeypatch):
    monkeypatch.delenv("RATE_LIMIT_STORAGE_URI", raising=False)
    assert rate_limit_storage_uri() == "memory://"
    monkeypatch.setenv("RATE_LIMIT_STORAGE_URI", "   ")
    assert rate_limit_storage_uri() == "memory://"


def test_storage_uri_reads_env(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_STORAGE_URI", " redis://cache:6379/0 ")
    assert rate_limit_storage_uri() == "redis://cache:6379/0"


def test_redact_storage_uri_hides_credentials():
    assert redact_storage_uri("redis://user:s3cret@cache:6379/0") == "redis://***@cache:6379/0"
    assert redact_storage_uri("rediss://:tok@host/1") == "rediss://***@host/1"
    assert redact_storage_uri("memory://") == "memory://"
    assert "s3cret" not in redact_storage_uri("redis://user:s3cret@cache:6379/0")


def _app_with(limiter) -> TestClient:
    app = FastAPI()
    app.state.limiter = limiter

    @app.exception_handler(RateLimitExceeded)
    async def _handler(request: Request, exc: RateLimitExceeded):
        from fastapi.responses import JSONResponse

        return JSONResponse({"error": "rate"}, status_code=429)

    @app.get("/x")
    @limiter.limit("2/minute")
    def x(request: Request) -> dict:
        return {"ok": True}

    return TestClient(app)


def test_memory_limiter_enforces_limit():
    client = _app_with(build_limiter("memory://"))
    codes = [client.get("/x").status_code for _ in range(3)]
    assert codes == [200, 200, 429]


def test_unreachable_shared_store_falls_back_to_memory():
    """A Redis outage must not turn every request into a 500: limits keep
    working from in-memory counters until the store comes back."""
    client = _app_with(build_limiter("redis://127.0.0.1:1/0"))
    codes = [client.get("/x").status_code for _ in range(3)]
    assert codes == [200, 200, 429]
