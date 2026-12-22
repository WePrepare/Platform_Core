"""Whose Groq key pays for this call: the student's own, or the platform's.

A student saves their own free Groq key in Settings. M04 keeps it, encrypted, and
hands it only to another module (`GET /v1/candidates/{id}/ai-key/value`, service
secret required). This module is the other half: it knows which student the code now
running is working for, and answers "which keys may this call use?".

    with student_keys.acting_for(session.candidate_id):
        ...                                  # every model call in here is theirs

`ActingStudentMiddleware` does that for a whole request, from the caller's own
identity, so a module's request handlers need no change. Work that leaves the request
(a sweeper, a thread, an executor) does not inherit it and says `acting_for` itself.

    Provider.keys()          already asks here, so `resolve()` does too
    keys_for("groq", ring)   for a module that holds its own list of keys

── Three modes, in `STUDENT_KEYS` ──────────────────────────────────────────────

    prefer     (default) their key if they saved one, else the platform's
    required   their key or nothing. A pilot where the platform pays for no calls
    off        the platform's keys, as before this existed

── Never another student's key ─────────────────────────────────────────────────

Nothing here falls back from one student to another, and a caller must not cache the
answer by anything but the key itself: two students' lists are both one key long, so a
cache checked by length hands the first one's key to the second.

A key is never logged, never put in an exception and never returned by a route a
browser can call.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from ai_core import service
from ai_core.guard import identity_headers
from ai_core.identity import Role, principal_from_headers

log = logging.getLogger(__name__)

__all__ = [
    "DAY_LIMIT",
    "INVALID",
    "MODE_VAR",
    "STUDENT_PROVIDERS",
    "ActingStudentMiddleware",
    "Lookup",
    "acting",
    "acting_for",
    "forget",
    "keys_for",
    "lookup",
    "mode",
    "note_refusal",
    "required",
]

MODE_VAR = "STUDENT_KEYS"
MODES = ("prefer", "required", "off")
#: Providers a student can bring a key for.
STUDENT_PROVIDERS = frozenset({"groq"})

#: How long a key is trusted before M04 is asked again: a key changed or removed in
#: Settings stops being used everywhere within this.
FOUND_TTL_S = 60.0
#: A student who was just told to add a key should not wait a minute for it to work.
MISSING_TTL_S = 10.0
TIMEOUT_S = 3.0
_MAX_CACHED = 5_000

#: What `note_refusal` can tell M04, and Settings then tells the student.
DAY_LIMIT = "day_limit"
INVALID = "invalid"
_NOTE_EVERY_S = 600.0

_acting: ContextVar[str | None] = ContextVar("ai_core_acting_student", default=None)


def mode() -> str:
    value = os.getenv(MODE_VAR, "").strip().lower()
    if not value:
        return "prefer"
    if value not in MODES:
        # Guessing here would decide who pays. Say what is wrong instead.
        raise ValueError(f"{MODE_VAR} must be one of {', '.join(MODES)}, not {value!r}")
    return value


def required() -> bool:
    return mode() == "required"


def acting() -> str | None:
    """The student the running code works for, or None for the platform's own work."""
    return _acting.get()


@contextmanager
def acting_for(candidate_id: object | None) -> Iterator[None]:
    """Everything inside is this student's work. `None` makes it the platform's own:
    for something many students share, made while one of them happens to be asking."""
    token = _acting.set(str(candidate_id) if candidate_id else None)
    try:
        yield
    finally:
        _acting.reset(token)


@dataclass(frozen=True)
class Lookup:
    key: str | None = None
    #: "", "none_saved" or "unreachable".
    reason: str = ""

    def __repr__(self) -> str:  # a dataclass repr would print the key into a traceback
        return f"Lookup(key={'set' if self.key else None}, reason={self.reason!r})"


_cache: dict[str, tuple[float, Lookup]] = {}
_noted: dict[tuple[str, str], float] = {}
_lock = threading.Lock()


def _base_url() -> str:
    return os.getenv("M04_BASE_URL", "http://127.0.0.1:8104").rstrip("/")


def _headers(candidate_id: str) -> dict[str, str]:
    return {**service.headers(), **identity_headers(candidate_id), "Accept": "application/json"}


def _fetch(candidate_id: str) -> Lookup:
    request = urllib.request.Request(
        f"{_base_url()}/v1/candidates/{candidate_id}/ai-key/value", headers=_headers(candidate_id)
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            key = str(json.loads(response.read()).get("key") or "")
        return Lookup(key=key) if key else Lookup(reason="none_saved")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return Lookup(reason="none_saved")
        log.warning("student key: M04 answered HTTP %s", exc.code)
    except Exception as exc:  # noqa: BLE001 - M04 being down must not become ours
        log.warning("student key: M04 not reachable (%s)", type(exc).__name__)
    return Lookup(reason="unreachable")


def lookup(candidate_id: object) -> Lookup:
    """This student's saved key, asked of M04 and remembered briefly."""
    who = str(candidate_id)
    now = time.monotonic()
    with _lock:
        held = _cache.get(who)
        if held and held[0] > now:
            return held[1]
    found = _fetch(who)
    with _lock:
        if len(_cache) >= _MAX_CACHED:
            _cache.clear()
        _cache[who] = (now + (FOUND_TTL_S if found.key else MISSING_TTL_S), found)
    return found


def forget(candidate_id: object | None = None) -> None:
    """Drop what is remembered about one student, or about everybody."""
    with _lock:
        if candidate_id is None:
            _cache.clear()
            _noted.clear()
            return
        who = str(candidate_id)
        _cache.pop(who, None)
        for pair in [p for p in _noted if p[0] == who]:
            del _noted[pair]


def keys_for(provider: str, platform_keys: Sequence[str]) -> list[str]:
    """The keys this call may use. Empty in `required` mode when the student has none."""
    who = acting()
    if who is None or provider not in STUDENT_PROVIDERS or mode() == "off":
        return list(platform_keys)
    found = lookup(who)
    if found.key:
        return [found.key]
    return [] if required() else list(platform_keys)


# ─────────────────────────────────────────────────────────────
#  Telling the student why
# ─────────────────────────────────────────────────────────────


def _kind(status: int, detail: str) -> str | None:
    if status == 401:
        return INVALID
    text = detail.lower()
    if status == 429 and ("per day" in text or "(rpd)" in text or "(tpd)" in text):
        return DAY_LIMIT
    return None


def _post_note(candidate_id: str, kind: str) -> None:
    request = urllib.request.Request(
        f"{_base_url()}/v1/candidates/{candidate_id}/ai-key/problem",
        data=json.dumps({"problem": kind}).encode(),
        headers={**_headers(candidate_id), "Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(request, timeout=TIMEOUT_S).close()
    except Exception as exc:  # noqa: BLE001 - a missed note costs a message, not an answer
        log.info("student key: could not note %r (%s)", kind, type(exc).__name__)


def note_refusal(status: int, detail: str, key: str) -> str | None:
    """Groq refused `key`. If it is this student's and the reason is one they can act
    on (today's limit is used up, or the key is not valid), tell M04, so Settings can
    tell them. Returns the kind noted, else None. Never raises and never waits."""
    who = acting()
    kind = _kind(status, detail or "")
    if who is None or kind is None:
        return None
    with _lock:
        held = _cache.get(who)
        if held is None or held[1].key != key:
            return None  # the platform's own key was refused: not the student's problem
        now = time.monotonic()
        if _noted.get((who, kind), -_NOTE_EVERY_S) + _NOTE_EVERY_S > now:
            return kind
        _noted[(who, kind)] = now
    threading.Thread(target=_post_note, args=(who, kind), daemon=True).start()
    return kind


# ─────────────────────────────────────────────────────────────
#  Whose request this is
# ─────────────────────────────────────────────────────────────


class ActingStudentMiddleware:
    """Everything a student's own request does, background tasks included, is theirs.

    Plain ASGI on purpose: `BaseHTTPMiddleware` runs the app in another task, and a
    context set there would not reach the endpoint. Staff and anonymous callers act for
    nobody, so their calls use the platform's keys.
    """

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        headers = {
            name.decode("latin-1"): value.decode("latin-1")
            for name, value in scope.get("headers") or []
        }
        principal = principal_from_headers(headers)
        student = (
            principal.candidate_id
            if principal is not None and principal.role is Role.student
            else None
        )
        with acting_for(student):
            await self.app(scope, receive, send)
