"""Whose key pays for a call. The rule that matters most: never another student's."""

from __future__ import annotations

import asyncio
import io
import json
import threading
import urllib.error
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import BackgroundTasks, FastAPI
from fastapi.testclient import TestClient

from ai_core import student_keys
from ai_core.models import PROVIDERS, resolve

ASHA, BEN, NONE = "asha-id", "ben-id", "no-key-id"
SAVED = {ASHA: "gsk_asha", BEN: "gsk_ben"}


class _Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


@pytest.fixture
def m04(monkeypatch):
    """A stand-in for M04: records every request and answers as the real route does."""
    asked: list[tuple[str, str]] = []
    noted = threading.Event()

    def urlopen(request, timeout):
        who = request.full_url.split("/v1/candidates/")[1].split("/")[0]
        asked.append((request.get_method(), request.full_url))
        assert request.get_header("X-service-secret") == "s3cret"
        assert request.get_header("X-candidate-id") == who
        if request.get_method() == "POST":
            asked.append(("body", request.data.decode()))
            noted.set()
            return _Answer(b"{}")
        if who not in SAVED:
            raise urllib.error.HTTPError(request.full_url, 404, "none", {}, io.BytesIO(b""))
        return _Answer(json.dumps({"key": SAVED[who]}).encode())

    monkeypatch.setenv("SERVICE_SECRET", "s3cret")
    monkeypatch.setenv("GROQ_API_KEYS", "gsk_platform_1,gsk_platform_2")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv(student_keys.MODE_VAR, raising=False)
    monkeypatch.setattr(student_keys.urllib.request, "urlopen", urlopen)
    student_keys.forget()
    asked_and_noted = type("M04", (), {"asked": asked, "noted": noted})()
    yield asked_and_noted
    student_keys.forget()


def groq() -> list[str]:
    return PROVIDERS["groq"].keys()


def test_the_platforms_own_work_uses_the_platforms_keys(m04):
    assert groq() == ["gsk_platform_1", "gsk_platform_2"]
    assert m04.asked == []


def test_a_students_work_uses_their_key_alone(m04):
    with student_keys.acting_for(ASHA):
        assert groq() == ["gsk_asha"]
        assert resolve("generation").keys == ["gsk_asha"]
    assert groq() == ["gsk_platform_1", "gsk_platform_2"]


def test_two_students_at_once_never_share(m04):
    def work(who: str) -> list[str]:
        with student_keys.acting_for(who):
            return groq()

    with ThreadPoolExecutor(8) as pool:
        people = [ASHA, BEN] * 40
        assert list(pool.map(work, people)) == [[SAVED[p]] for p in people]


def test_prefer_falls_back_to_the_platform_and_required_does_not(m04, monkeypatch):
    with student_keys.acting_for(NONE):
        assert groq() == ["gsk_platform_1", "gsk_platform_2"]
        monkeypatch.setenv(student_keys.MODE_VAR, "required")
        assert groq() == []
        route = resolve("generation")
        assert not route and "Settings" in route.unusable


def test_required_never_spends_the_platforms_key_when_m04_is_down(m04, monkeypatch):
    def down(request, timeout):
        raise urllib.error.URLError("refused")

    monkeypatch.setenv(student_keys.MODE_VAR, "required")
    monkeypatch.setattr(student_keys.urllib.request, "urlopen", down)
    with student_keys.acting_for(ASHA):
        assert groq() == []
        assert student_keys.lookup(ASHA).reason == "unreachable"


def test_off_never_asks(m04, monkeypatch):
    monkeypatch.setenv(student_keys.MODE_VAR, "off")
    with student_keys.acting_for(ASHA):
        assert groq() == ["gsk_platform_1", "gsk_platform_2"]
    assert m04.asked == []


def test_a_mode_nobody_defined_is_refused(monkeypatch):
    monkeypatch.setenv(student_keys.MODE_VAR, "requierd")
    with pytest.raises(ValueError, match="STUDENT_KEYS"):
        student_keys.mode()


def test_other_providers_are_untouched(m04, monkeypatch):
    monkeypatch.setenv("NVIDIA_API_KEYS", "nv1")
    with student_keys.acting_for(ASHA):
        assert PROVIDERS["nvidia"].keys() == ["nv1"]


def test_a_key_is_asked_for_once_a_minute_and_a_missing_one_sooner(m04, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(student_keys.time, "monotonic", lambda: clock[0])
    for _ in range(3):
        student_keys.lookup(ASHA)
        student_keys.lookup(NONE)
    assert len(m04.asked) == 2
    clock[0] += student_keys.MISSING_TTL_S + 1
    student_keys.lookup(ASHA)
    student_keys.lookup(NONE)
    assert len(m04.asked) == 3
    clock[0] += student_keys.FOUND_TTL_S
    student_keys.lookup(ASHA)
    assert len(m04.asked) == 4


def test_a_lookup_does_not_print_its_key():
    assert "gsk_asha" not in repr(student_keys.Lookup(key="gsk_asha"))


RPD = 'Rate limit reached for model `openai/gpt-oss-20b` on requests per day (RPD): Limit 100'
RPM = "Rate limit reached for model `openai/gpt-oss-20b` on tokens per minute (TPM): Limit 8000"


def test_a_used_up_day_is_told_to_m04_once(m04):
    with student_keys.acting_for(ASHA):
        student_keys.lookup(ASHA)
        assert student_keys.note_refusal(429, RPD, "gsk_asha") == student_keys.DAY_LIMIT
        assert student_keys.note_refusal(429, RPD, "gsk_asha") == student_keys.DAY_LIMIT
    assert m04.noted.wait(5)
    posts = [a for a in m04.asked if a[0] == "POST"]
    assert len(posts) == 1 and posts[0][1].endswith(f"/v1/candidates/{ASHA}/ai-key/problem")
    assert ("body", json.dumps({"problem": "day_limit"})) in m04.asked


def test_a_busy_minute_or_the_platforms_key_is_not_the_students_problem(m04):
    with student_keys.acting_for(ASHA):
        student_keys.lookup(ASHA)
        assert student_keys.note_refusal(429, RPM, "gsk_asha") is None
        assert student_keys.note_refusal(401, "invalid", "gsk_platform_1") is None
    assert student_keys.note_refusal(401, "invalid", "gsk_platform_1") is None


def test_a_request_acts_for_the_student_who_sent_it(m04):
    app = FastAPI()
    app.add_middleware(student_keys.ActingStudentMiddleware)
    later: list[list[str]] = []

    @app.get("/sync")
    def sync(background: BackgroundTasks) -> list[str]:
        background.add_task(lambda: later.append(groq()))
        return groq()

    @app.get("/async")
    async def threaded() -> list[str]:
        return await asyncio.to_thread(groq)

    client = TestClient(app)
    asha = {"X-Role": "student", "X-Candidate-Id": ASHA}
    ben = {"X-Role": "student", "X-Candidate-Id": BEN}
    assert client.get("/sync", headers=asha).json() == ["gsk_asha"]
    assert client.get("/async", headers=ben).json() == ["gsk_ben"]
    assert later == [["gsk_asha"]]
    platform = ["gsk_platform_1", "gsk_platform_2"]
    assert client.get("/sync").json() == platform
    assert client.get("/sync", headers={"X-Role": "admin"}).json() == platform


def test_shared_work_can_step_out_of_the_students_request(m04):
    with student_keys.acting_for(ASHA):
        with student_keys.acting_for(None):
            assert groq() == ["gsk_platform_1", "gsk_platform_2"]
        assert groq() == ["gsk_asha"]
