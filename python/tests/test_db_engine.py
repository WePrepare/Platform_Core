"""The shared engine factory: one place that decides how a module connects."""

from __future__ import annotations

import os

import pytest
from sqlalchemy import text

from ai_core.db import make_engine


def _pragma(engine, name: str):
    with engine.connect() as conn:
        return conn.execute(text(f"PRAGMA {name}")).scalar()


def test_sqlite_file_has_wal_busy_timeout_and_foreign_keys(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'm.db'}")
    assert _pragma(engine, "journal_mode") == "wal"
    assert _pragma(engine, "busy_timeout") == 30000
    assert _pragma(engine, "foreign_keys") == 1


def test_sqlite_memory_database_still_works():
    engine = make_engine("sqlite://")
    with engine.connect() as conn:
        assert conn.execute(text("select 1")).scalar() == 1


def test_module_url_wins_over_generic_url(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'generic.db'}")
    monkeypatch.setenv("M06_DATABASE_URL", f"sqlite:///{tmp_path / 'm06.db'}")
    engine = make_engine(module="M06")
    assert engine.url.database.endswith("m06.db")


def test_generic_url_used_when_module_url_missing(monkeypatch, tmp_path):
    monkeypatch.delenv("M09_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'generic.db'}")
    engine = make_engine(module="M09")
    assert engine.url.database.endswith("generic.db")


def test_explicit_url_beats_environment(monkeypatch, tmp_path):
    monkeypatch.setenv("M06_DATABASE_URL", f"sqlite:///{tmp_path / 'env.db'}")
    engine = make_engine(f"sqlite:///{tmp_path / 'explicit.db'}", module="M06")
    assert engine.url.database.endswith("explicit.db")


def test_blank_module_url_is_ignored(monkeypatch, tmp_path):
    monkeypatch.setenv("M06_DATABASE_URL", "  ")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'generic.db'}")
    assert make_engine(module="M06").url.database.endswith("generic.db")


POSTGRES = os.getenv("TEST_POSTGRES_URL")


@pytest.mark.skipif(not POSTGRES, reason="set TEST_POSTGRES_URL to run against PostgreSQL")
def test_postgres_pool_settings():
    engine = make_engine(POSTGRES)
    assert engine.pool.size() == 5
    assert engine.pool._max_overflow == 5  # noqa: SLF001 - no public accessor
    assert engine.pool._pre_ping is True  # noqa: SLF001
    assert engine.pool._recycle == 1800  # noqa: SLF001
    with engine.connect() as conn:
        assert conn.execute(text("select 1")).scalar() == 1


def test_create_all_refuses_when_forbidden(monkeypatch):
    from ai_core.db import create_all

    monkeypatch.setenv("AI_CORE_FORBID_CREATE_ALL", "1")
    with pytest.raises(RuntimeError, match="migrate.upgrade"):
        create_all()
