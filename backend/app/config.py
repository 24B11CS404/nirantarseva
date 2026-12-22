from __future__ import annotations

import os
from functools import lru_cache


def _normalize_database_url(url: str) -> str:
    """Normalize PostgreSQL URLs for SQLAlchemy 2.x + psycopg v3."""
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg://", 1)
    if url.startswith("postgresql://") and "+psycopg" not in url:
        return url.replace("postgresql://", "postgresql+psycopg://", 1)
    return url


def _parse_cors_origins(raw: str) -> list[str]:
    origins = [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]
    return origins or ["http://localhost:5173", "http://127.0.0.1:5173"]


class Settings:
    def __init__(self) -> None:
        raw_db_url = os.getenv("DATABASE_URL", "sqlite:///./local.db")
        self.database_url: str = _normalize_database_url(raw_db_url)
        raw_origins = os.getenv(
            "CORS_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
        )
        self.cors_origins: list[str] = _parse_cors_origins(raw_origins)
        self.token_ttl_hours: int = max(1, int(os.getenv("TOKEN_TTL_HOURS", "168")))


@lru_cache
def get_settings() -> Settings:
    return Settings()
