"""The body of a module's `migrations/env.py`.

A module's env.py is two lines, so no module re-derives how to connect:

    from alembic import context
    from ai_core.alembic_env import run_online

    run_online(context, target_metadata=SQLModel.metadata)

`ai_core.migrate.upgrade` passes the connection in, so a migration runs on the
engine the module already built (WAL, pool, per-module URL), not on a second one.
"""

from __future__ import annotations

from typing import Any


def run_online(context: Any, target_metadata: Any = None) -> None:
    config = context.config
    connection = config.attributes.get("connection")
    if connection is None:
        raise RuntimeError(
            "Run migrations through ai_core.migrate.upgrade(); "
            "offline mode and the bare alembic CLI are not supported."
        )
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        version_table=config.get_main_option("version_table"),
        # SQLite cannot ALTER most things in place; batch mode rewrites the table.
        render_as_batch=connection.dialect.name == "sqlite",
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()
