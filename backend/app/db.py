from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    pass


def _build_engine():
    settings = get_settings()
    connect_args = (
        {"check_same_thread": False}
        if settings.database_url.startswith("sqlite")
        else {}
    )
    return create_engine(
        settings.database_url,
        connect_args=connect_args,
        pool_pre_ping=True,
    )


engine = _build_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def ensure_schema(target_engine=None) -> None:
    """Create new tables and add nullable user_id to existing applications table.

    Safe and idempotent on both SQLite and PostgreSQL: preserves all existing rows.
    """
    active_engine = target_engine or engine
    # Ensure ORM models are registered on Base.metadata.
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=active_engine)

    inspector = inspect(active_engine)
    if "income_certificate_applications" not in inspector.get_table_names():
        return

    existing_columns = {
        col["name"]
        for col in inspector.get_columns("income_certificate_applications")
    }
    dialect = active_engine.dialect.name

    with active_engine.begin() as conn:
        if "user_id" not in existing_columns:
            if dialect == "postgresql":
                conn.execute(
                    text(
                        "ALTER TABLE income_certificate_applications "
                        "ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id)"
                    )
                )
            else:
                conn.execute(
                    text(
                        "ALTER TABLE income_certificate_applications "
                        "ADD COLUMN user_id INTEGER"
                    )
                )

        conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS "
                "ix_income_certificate_applications_user_id "
                "ON income_certificate_applications (user_id)"
            )
        )


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
