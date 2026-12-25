"""Threads and connections are sized together (ai_core/capacity.py)."""

from __future__ import annotations

import asyncio
import threading

import pytest
from sqlalchemy import text

from ai_core import capacity
from ai_core.db import make_engine


def test_install_sizes_both_kinds_of_thread():
    async def run():
        from anyio import to_thread

        assert capacity.install() == capacity.DEFAULT_THREADS
        assert to_thread.current_default_thread_limiter().total_tokens == capacity.DEFAULT_THREADS
        # More `to_thread` jobs than a small server's default would run, all at the same moment.
        meet = threading.Barrier(capacity.SIDE_THREADS, timeout=5)
        await asyncio.gather(*(asyncio.to_thread(meet.wait) for _ in range(capacity.SIDE_THREADS)))

    asyncio.run(run())


def test_nobody_waits_for_a_sqlite_connection(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'm.db'}")
    held = [engine.connect() for _ in range(300)]
    try:
        assert held[-1].execute(text("select 1")).scalar() == 1
    finally:
        for conn in held:
            conn.close()
        engine.dispose()


def test_a_rush_of_ordinary_requests_does_not_stop_the_service(tmp_path, monkeypatch):
    """A finished request needs a thread to give its connection back. With a limited pool,
    three hundred at once left every thread waiting for a connection and none to return one."""
    httpx = pytest.importorskip("httpx")
    from fastapi import Depends, FastAPI
    from sqlmodel import Session

    monkeypatch.setenv("WORKER_THREADS", "8")
    engine = make_engine(f"sqlite:///{tmp_path / 'm.db'}")
    app = FastAPI()

    def get_session():
        with Session(engine) as session:
            yield session

    @app.get("/")
    def read(session: Session = Depends(get_session)) -> int:  # noqa: B008
        return session.connection().execute(text("select 1")).scalar()

    async def rush() -> list[int]:
        capacity.install()
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://m") as client:
            answers = await asyncio.wait_for(
                asyncio.gather(*(client.get("/") for _ in range(300))), timeout=20
            )
        return [a.status_code for a in answers]

    try:
        assert asyncio.run(rush()) == [200] * 300
    finally:
        engine.dispose()


@pytest.mark.parametrize("bad", ["0", "-3", "lots"])
def test_a_bad_number_is_refused(monkeypatch, bad):
    monkeypatch.setenv("WORKER_THREADS", bad)
    with pytest.raises(ValueError, match="WORKER_THREADS"):
        capacity.threads()
