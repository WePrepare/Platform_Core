"""Run a module's migrations, and adopt a database that predates them.

Every database before this existed was built by `create_all` plus
`schema_repair.ensure_schema`. Re-creating or failing on those would cost every
developer their local data, so `upgrade` first stamps such a database with the
module's baseline revision, then upgrades from there.

One version table per module (`alembic_version_<module>`), so several modules can
share one PostgreSQL database without sharing a revision history.

    from ai_core.migrate import upgrade
    upgrade("m06", engine, str(Path(__file__).parent / "migrations"), baseline="0001")
"""

from __future__ import annotations

import logging

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

log = logging.getLogger(__name__)


def version_table(module: str) -> str:
    return f"alembic_version_{module.lower()}"


def _config(module: str, script_location: str, connection) -> Config:  # noqa: ANN001
    cfg = Config()
    cfg.set_main_option("script_location", script_location)
    cfg.set_main_option("version_table", version_table(module))
    cfg.attributes["connection"] = connection
    return cfg


def adopt_existing(
    module: str, engine: Engine, baseline: str, *, script_location: str = ""
) -> bool:
    """Stamp `baseline` on a database that has this module's tables but no version table.

    Returns True when it stamped. Tables are recognised by the module's prefix
    (`m06_...`), so a shared PostgreSQL database does not make an empty module
    look adopted. Needs `script_location` only to build the config; the stamp
    itself writes one row and runs no migration.
    """
    names = set(inspect(engine).get_table_names())
    if version_table(module) in names:
        return False
    prefix = f"{module.lower()}_"
    if not any(name.startswith(prefix) for name in names):
        return False
    with engine.begin() as connection:
        cfg = _config(module, script_location or ".", connection)
        _stamp(cfg, baseline)
    log.info("%s: existing database adopted at revision %s", module, baseline)
    return True


def _stamp(cfg: Config, revision: str) -> None:
    # `command.stamp` needs a script directory to validate the revision; the
    # caller may not have one yet, so write the version row directly.
    from alembic.runtime.migration import MigrationContext

    connection = cfg.attributes["connection"]
    migration_context = MigrationContext.configure(
        connection, opts={"version_table": cfg.get_main_option("version_table")}
    )
    migration_context._ensure_version_table()  # noqa: SLF001 - alembic has no public form
    table = cfg.get_main_option("version_table")
    connection.execute(text(f"insert into {table} (version_num) values (:rev)"), {"rev": revision})


def upgrade(
    module: str,
    engine: Engine,
    script_location: str,
    *,
    baseline: str | None = None,
    revision: str = "head",
) -> None:
    """Bring the module's schema to `revision` (default: head).

    With `baseline`, an existing pre-migration database is adopted first. Safe to
    call on every start: at head it does nothing.
    """
    if baseline:
        adopt_existing(module, engine, baseline, script_location=script_location)
    with engine.begin() as connection:
        command.upgrade(_config(module, script_location, connection), revision)
