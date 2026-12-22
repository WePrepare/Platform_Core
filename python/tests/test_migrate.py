"""Migrations: a fresh database, an existing dev database, and running twice."""

from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy import inspect, text

from ai_core.db import make_engine
from ai_core.migrate import adopt_existing, upgrade

ENV_PY = '''\
from alembic import context
from ai_core.alembic_env import run_online

run_online(context)
'''

MAKO = '''\
"""${message}"""
revision = ${repr(up_revision)}
down_revision = ${repr(down_revision)}

def upgrade():
    ${upgrades if upgrades else "pass"}

def downgrade():
    ${downgrades if downgrades else "pass"}
'''

BASELINE = '''\
"""baseline"""
import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None

def upgrade():
    op.create_table("m99_thing", sa.Column("id", sa.Integer, primary_key=True),
                    sa.Column("name", sa.String, nullable=False))

def downgrade():
    op.drop_table("m99_thing")
'''

SECOND = '''\
"""add colour"""
import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"

def upgrade():
    op.add_column("m99_thing", sa.Column("colour", sa.String, nullable=True))

def downgrade():
    op.drop_column("m99_thing", "colour")
'''


@pytest.fixture
def scripts(tmp_path: Path) -> str:
    root = tmp_path / "migrations"
    (root / "versions").mkdir(parents=True)
    (root / "env.py").write_text(ENV_PY)
    (root / "script.py.mako").write_text(MAKO)
    (root / "versions" / "0001_baseline.py").write_text(BASELINE)
    (root / "versions" / "0002_colour.py").write_text(SECOND)
    return str(root)


@pytest.fixture
def engine(tmp_path: Path):
    return make_engine(f"sqlite:///{tmp_path / 'm99.db'}")


def _version(engine, module: str = "m99") -> str | None:
    with engine.connect() as conn:
        return conn.execute(text(f"select version_num from alembic_version_{module}")).scalar()


def test_upgrade_fresh_database_creates_tables_and_reaches_head(engine, scripts):
    upgrade("m99", engine, scripts)
    cols = {c["name"] for c in inspect(engine).get_columns("m99_thing")}
    assert cols == {"id", "name", "colour"}
    assert _version(engine) == "0002"


def test_upgrade_twice_is_a_noop(engine, scripts):
    upgrade("m99", engine, scripts)
    upgrade("m99", engine, scripts)
    assert _version(engine) == "0002"


def test_existing_database_is_adopted_not_recreated(engine, scripts):
    """A dev.db that predates migrations: tables and rows exist, no version table."""
    with engine.begin() as conn:
        conn.execute(text("create table m99_thing (id integer primary key, name text not null)"))
        conn.execute(text("insert into m99_thing (id, name) values (1, 'keep me')"))
    assert adopt_existing("m99", engine, "0001") is True
    upgrade("m99", engine, scripts)
    with engine.connect() as conn:
        assert conn.execute(text("select name from m99_thing where id = 1")).scalar() == "keep me"
    assert "colour" in {c["name"] for c in inspect(engine).get_columns("m99_thing")}
    assert _version(engine) == "0002"


def test_upgrade_adopts_an_existing_database_by_itself(engine, scripts):
    with engine.begin() as conn:
        conn.execute(text("create table m99_thing (id integer primary key, name text not null)"))
    upgrade("m99", engine, scripts, baseline="0001")
    assert _version(engine) == "0002"


def test_adopt_existing_does_nothing_on_an_empty_database(engine):
    assert adopt_existing("m99", engine, "0001") is False
    assert "alembic_version_m99" not in inspect(engine).get_table_names()


def test_two_modules_share_one_database_without_sharing_a_version(engine, scripts):
    upgrade("m99", engine, scripts)
    with engine.begin() as conn:
        conn.execute(text("create table m98_other (id integer primary key)"))
    assert adopt_existing("m98", engine, "0001") is True
    assert _version(engine, "m98") == "0001"
    assert _version(engine, "m99") == "0002"
