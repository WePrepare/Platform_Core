"""Database engine and session dependency.

`make_engine` is the one place that decides how a module connects, so nineteen
repos do not each re-derive WAL, timeouts and pool sizes (and disagree).

* SQLite: WAL, a 30 s busy timeout, foreign keys on, and no limit on connections
  (`ai_core.capacity`). SQLAlchemy's own limit is 15: sixteen students waiting for a model at
  once made the next request wait 30 s and fail (25 Dec 2026).
* PostgreSQL (anything real): a small pool, pre-ping and recycling, so a restarted
  database or an idle-killed connection does not become a 500.
* A module may name its own database: `M06_DATABASE_URL` beats `DATABASE_URL`.
"""

from __future__ import annotations

import os
from collections.abc import Iterator

from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from ai_core import capacity
from ai_core.config import settings

SQLITE_BUSY_TIMEOUT_MS = 30_000
PG_POOL_SIZE = 5
PG_MAX_OVERFLOW = 5
PG_POOL_RECYCLE_S = 1800


def resolve_url(url: str | None = None, *, module: str = "") -> str:
    """The URL to connect to: explicit, then `<MODULE>_DATABASE_URL`, then `DATABASE_URL`.

    Read at call time, so a test or a deployment can set the environment after import.
    """
    if url and url.strip():
        return url.strip()
    if module:
        specific = os.getenv(f"{module.upper()}_DATABASE_URL", "").strip()
        if specific:
            return specific
    generic = os.getenv("DATABASE_URL", "").strip()
    return generic or settings.database_url


def _is_sqlite_file(url: str) -> bool:
    return url.startswith("sqlite") and ":memory:" not in url and url not in {"sqlite://", "sqlite:///"}


def make_engine(url: str | None = None, *, module: str = "") -> Engine:
    """An engine configured the platform's way. See the module docstring."""
    resolved = resolve_url(url, module=module)
    echo = settings.echo_sql
    if resolved.startswith("sqlite"):
        file_backed = _is_sqlite_file(resolved)
        engine = create_engine(
            resolved,
            echo=echo,
            connect_args={"check_same_thread": False},
            **(capacity.sqlite_pool() if file_backed else {}),
        )

        @event.listens_for(engine, "connect")
        def _sqlite_pragmas(dbapi_connection, _record) -> None:  # noqa: ANN001
            cursor = dbapi_connection.cursor()
            if file_backed:
                cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        return engine
    return create_engine(
        resolved,
        echo=echo,
        pool_size=PG_POOL_SIZE,
        max_overflow=PG_MAX_OVERFLOW,
        pool_pre_ping=True,
        pool_recycle=PG_POOL_RECYCLE_S,
    )


engine = make_engine()


def create_all() -> None:
    """Create tables directly. For tests and throwaway databases only.

    A real database is built by `ai_core.migrate.upgrade`. Set
    `AI_CORE_FORBID_CREATE_ALL=1` in a deployment to make this refuse.
    """
    if os.getenv("AI_CORE_FORBID_CREATE_ALL", "").lower() in {"1", "true", "yes"}:
        raise RuntimeError("create_all is disabled here; run ai_core.migrate.upgrade instead")
    SQLModel.metadata.create_all(engine)


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
