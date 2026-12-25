"""How many students one module can serve at the same moment.

A request that waits for a model holds a worker thread, and usually a database connection,
for all of that time. Three defaults decided how many could wait, and none was chosen:

    FastAPI's threads for ordinary endpoints     40
    Python's threads for `asyncio.to_thread`     processors + 4   (6 on a small server)
    SQLAlchemy's connections to one database     15

This is the one place that sets them, together, because they only work together. A request
gives its connection back in a thread, after its answer is sent. When every thread is waiting
for a connection, no finished request can return one, and the service stands still until the
waits run out, 30 s later. More connections only move the point where that happens, so for a
SQLite file nobody ever waits: a rush opens more, and they are closed after it.

    async def lifespan(app):
        install_from_env()
        capacity.install()          # on the running event loop, once, at start

`WORKER_THREADS` changes the number for one deployment. These threads wait; they do not make
the processor any faster. Where the work itself is heavy, more of them only share it out.
"""

from __future__ import annotations

import asyncio
import os
from concurrent.futures import ThreadPoolExecutor
from typing import Any

__all__ = [
    "DEFAULT_THREADS",
    "KEPT_CONNECTIONS",
    "SIDE_THREADS",
    "install",
    "sqlite_pool",
    "threads",
]

DEFAULT_THREADS = 120
#: `asyncio.to_thread`: live streams reading their log, sweepers, uploads.
SIDE_THREADS = 24
#: SQLite connections kept open between requests. The rest are opened for a rush and closed after.
KEPT_CONNECTIONS = 40


def threads() -> int:
    raw = os.getenv("WORKER_THREADS", "").strip()
    if not raw:
        return DEFAULT_THREADS
    if not raw.isdigit() or int(raw) < 1:
        raise ValueError(f"WORKER_THREADS must be a whole number above 0, not {raw!r}")
    return int(raw)


def sqlite_pool() -> dict[str, Any]:
    """`create_engine` arguments for a SQLite file: a connection for whoever asks, at once.

    They are open file handles, not server processes, so PostgreSQL's small pool does not
    apply. A service needs a file limit to match (`LimitNOFILE`; Linux gives it 1,024)."""
    return {"pool_size": KEPT_CONNECTIONS, "max_overflow": -1}


def install() -> int:
    """Size this process's threads. Call it on the running event loop, before any request."""
    from anyio import to_thread

    count = threads()
    to_thread.current_default_thread_limiter().total_tokens = count
    asyncio.get_running_loop().set_default_executor(
        ThreadPoolExecutor(max_workers=SIDE_THREADS, thread_name_prefix="side")
    )
    return count
