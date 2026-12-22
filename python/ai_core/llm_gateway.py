"""One way to call a model provider: rate limits cool a key; they never sleep a thread.

M06, M13, M15 and M20 each carry their own copy of an OpenAI-dialect client, and
each handles a rate limit differently (M06 retries once, M13 sleeps 20 s holding a
worker thread). This is the shared transport half: key rotation, a per-key
budget, cooling after a 429 and fail-over to the next provider. A module keeps
its own prompts, parsing and result type and calls `post`.

    gateway = Gateway([Endpoint("groq", "https://api.groq.com/openai/v1", keys)])
    result = gateway.post(body, timeout_s=4, estimate_tokens=1500)
    if result.ok: payload = json.loads(result.text)

`post` never raises and never sleeps. When every key is cooling or over budget it
returns `ok=False, reason="rate_limited"` at once, so a caller's deterministic
fallback runs inside its own timeout instead of after a 20 s wait.

State is per process (keys cool and budgets count per Gateway instance). That is
right for one worker per module; sharing it across workers is Phase 2.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

DEFAULT_COOLDOWN_S = 20.0
MAX_COOLDOWN_S = 300.0
WINDOW_S = 60.0

#: (url, headers, body, timeout) -> (status, response headers, response text).
#: Raises TimeoutError on a timeout. Swapped for a fake in tests.
Transport = Callable[[str, dict[str, str], bytes, float], tuple[int, dict[str, str], str]]


@dataclass(frozen=True)
class Endpoint:
    name: str
    base_url: str
    keys: tuple[str, ...]
    path: str = "/chat/completions"


@dataclass(frozen=True)
class KeyBudget:
    """What one key may use in a minute. Both limits are per key."""

    requests_per_min: int = 1_000_000
    tokens_per_min: int = 1_000_000_000


@dataclass
class GatewayResult:
    ok: bool = False
    status: int = 0
    text: str = ""
    #: "", "rate_limited", "no_keys", "timeout", "http_<status>", "transport: <error>"
    reason: str = ""
    endpoint: str = ""
    attempts: int = 0
    response_headers: dict[str, str] = field(default_factory=dict)


def urllib_transport(
    url: str, headers: dict[str, str], body: bytes, timeout: float
) -> tuple[int, dict[str, str], str]:
    request = urllib.request.Request(url, data=body, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return (
                response.status,
                {k.lower(): v for k, v in response.headers.items()},
                response.read().decode("utf-8", "replace"),
            )
    except urllib.error.HTTPError as exc:
        text = exc.read().decode("utf-8", "replace")[:2000]
        return exc.code, {k.lower(): v for k, v in exc.headers.items()}, text
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, TimeoutError):
            raise TimeoutError from exc
        raise


def _retry_after(headers: dict[str, str]) -> float:
    for name in ("retry-after", "x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"):
        raw = headers.get(name)
        if not raw:
            continue
        try:
            return min(max(float(raw.rstrip("s")), 1.0), MAX_COOLDOWN_S)
        except ValueError:
            continue
    return DEFAULT_COOLDOWN_S


class Gateway:
    def __init__(
        self,
        endpoints: list[Endpoint],
        *,
        budget: KeyBudget | None = None,
        transport: Transport | None = None,
        clock: Callable[[], float] = time.monotonic,
        user_agent: str = "weprepare-gateway/1",
    ) -> None:
        self._endpoints = endpoints
        self._budget = budget or KeyBudget()
        self._transport = transport or urllib_transport
        self._clock = clock
        self._user_agent = user_agent
        self._lock = threading.Lock()
        self._cursor: dict[str, int] = {e.name: 0 for e in endpoints}
        self._cool_until: dict[tuple[str, str], float] = {}
        self._used: dict[tuple[str, str], deque[tuple[float, int]]] = {}
        self._calls = 0
        self._rate_limited = 0

    # -- key selection ------------------------------------------------------

    def _usable(self, endpoint: Endpoint, key: str, tokens: int, now: float) -> bool:
        ident = (endpoint.name, key)
        if self._cool_until.get(ident, 0.0) > now:
            return False
        window = self._used.setdefault(ident, deque())
        while window and window[0][0] <= now - WINDOW_S:
            window.popleft()
        if len(window) >= self._budget.requests_per_min:
            return False
        return sum(t for _, t in window) + tokens <= self._budget.tokens_per_min

    def _next_keys(self, endpoint: Endpoint, tokens: int) -> list[str]:
        """Usable keys for this call in round-robin order, advancing the cursor once."""
        with self._lock:
            now = self._clock()
            start = self._cursor[endpoint.name]
            self._cursor[endpoint.name] = (start + 1) % max(len(endpoint.keys), 1)
            count = len(endpoint.keys)
            ordered = [endpoint.keys[(start + i) % count] for i in range(count)]
            return [k for k in ordered if self._usable(endpoint, k, tokens, now)]

    def _record(self, endpoint: Endpoint, key: str, tokens: int) -> None:
        with self._lock:
            self._used.setdefault((endpoint.name, key), deque()).append((self._clock(), tokens))
            self._calls += 1

    def _cool(self, endpoint: Endpoint, key: str, seconds: float) -> None:
        with self._lock:
            self._cool_until[(endpoint.name, key)] = self._clock() + seconds
            self._rate_limited += 1

    # -- the call -----------------------------------------------------------

    def post(
        self, body: dict[str, Any], *, timeout_s: float, estimate_tokens: int = 0
    ) -> GatewayResult:
        result = GatewayResult()
        payload = json.dumps(body).encode("utf-8")
        any_keys = False
        server_error_tried = False
        for endpoint in self._endpoints:
            if endpoint.keys:
                any_keys = True
            for key in self._next_keys(endpoint, estimate_tokens):
                headers = {
                    "Authorization": f"Bearer {key}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": self._user_agent,
                }
                result.attempts += 1
                self._record(endpoint, key, estimate_tokens)
                try:
                    status, response_headers, text = self._transport(
                        endpoint.base_url.rstrip("/") + endpoint.path, headers, payload, timeout_s
                    )
                except TimeoutError:
                    result.reason = "timeout"
                    return result
                except Exception as exc:  # noqa: BLE001 - every failure degrades
                    result.reason = f"transport: {type(exc).__name__}"
                    return result
                result.status, result.text, result.endpoint = status, text, endpoint.name
                result.response_headers = response_headers
                if 200 <= status < 300:
                    result.ok, result.reason = True, ""
                    return result
                if status in (413, 429):
                    self._cool(endpoint, key, _retry_after(response_headers))
                    continue
                if status >= 500 and not server_error_tried:
                    server_error_tried = True
                    continue
                result.reason = f"http_{status}"
                return result
        if not any_keys:
            result.reason = "no_keys"
        elif result.attempts == 0 or result.status in (413, 429):
            result.reason = "rate_limited"
        else:
            result.reason = f"http_{result.status}"
        return result

    def stats(self) -> dict[str, int]:
        """Counters for metrics. Never contains a key."""
        with self._lock:
            now = self._clock()
            cooling = sum(1 for until in self._cool_until.values() if until > now)
            return {
                "calls": self._calls,
                "rate_limited": self._rate_limited,
                "cooling_keys": cooling,
            }
