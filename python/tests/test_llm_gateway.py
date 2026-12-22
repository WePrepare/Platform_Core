"""The model-call gateway: rate limits cool a key, they never put a thread to sleep."""

from __future__ import annotations

import threading
import time

from ai_core.llm_gateway import Endpoint, Gateway, KeyBudget


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class FakeTransport:
    """Answers by key: `script[key]` is a list of (status, headers, text), consumed in order."""

    def __init__(self, script: dict[str, list[tuple[int, dict, str]]]) -> None:
        self.script = script
        self.calls: list[str] = []
        self.lock = threading.Lock()

    def __call__(self, url, headers, body, timeout):  # noqa: ANN001
        key = headers["Authorization"].removeprefix("Bearer ")
        with self.lock:
            self.calls.append(key)
            queue = self.script[key]
            return queue.pop(0) if len(queue) > 1 else queue[0]


OK = (200, {}, '{"ok": true}')


def gateway(script, keys=("k1", "k2"), budget=None, clock=None, endpoints=None):
    transport = FakeTransport(script)
    gw = Gateway(
        endpoints or [Endpoint("groq", "https://x.test/v1", tuple(keys))],
        budget=budget,
        transport=transport,
        clock=clock or FakeClock(),
    )
    return gw, transport


def test_success_returns_body_and_uses_first_key():
    gw, tr = gateway({"k1": [OK], "k2": [OK]})
    result = gw.post({"model": "m"}, timeout_s=3)
    assert result.ok and result.text == '{"ok": true}' and result.endpoint == "groq"
    assert tr.calls == ["k1"]


def test_keys_round_robin_between_calls():
    gw, tr = gateway({"k1": [OK], "k2": [OK]})
    for _ in range(4):
        gw.post({}, timeout_s=3)
    assert tr.calls == ["k1", "k2", "k1", "k2"]


def test_429_moves_to_next_key_without_sleeping():
    gw, tr = gateway({"k1": [(429, {"retry-after": "30"}, "slow down")], "k2": [OK]})
    started = time.perf_counter()
    result = gw.post({}, timeout_s=3)
    assert result.ok
    assert tr.calls == ["k1", "k2"]
    assert time.perf_counter() - started < 0.2


def test_cooling_key_is_skipped_until_retry_after_passes():
    clock = FakeClock()
    gw, tr = gateway({"k1": [(429, {"retry-after": "30"}, "x"), OK], "k2": [OK]}, clock=clock)
    gw.post({}, timeout_s=3)  # k1 429 -> k2
    tr.calls.clear()
    gw.post({}, timeout_s=3)
    assert "k1" not in tr.calls
    clock.now += 31
    tr.calls.clear()
    for _ in range(2):
        gw.post({}, timeout_s=3)
    assert "k1" in tr.calls


def test_all_keys_cooling_returns_rate_limited_immediately():
    gw, _ = gateway({"k1": [(429, {}, "x")], "k2": [(429, {}, "x")]})
    started = time.perf_counter()
    first = gw.post({}, timeout_s=3)
    second = gw.post({}, timeout_s=3)
    assert not first.ok and first.reason == "rate_limited"
    assert not second.ok and second.reason == "rate_limited"
    assert time.perf_counter() - started < 0.2


def test_falls_over_to_next_endpoint_when_first_is_cooling():
    gw, tr = gateway(
        {"a1": [(429, {}, "x")], "b1": [OK]},
        endpoints=[
            Endpoint("groq", "https://x.test/v1", ("a1",)),
            Endpoint("nvidia", "https://y.test/v1", ("b1",)),
        ],
    )
    result = gw.post({}, timeout_s=3)
    assert result.ok and result.endpoint == "nvidia"


def test_budget_skips_a_key_over_its_tokens_per_minute():
    clock = FakeClock()
    budget = KeyBudget(requests_per_min=100, tokens_per_min=1000)
    gw, tr = gateway({"k1": [OK], "k2": [OK]}, budget=budget, clock=clock)
    gw.post({}, timeout_s=3, estimate_tokens=900)  # k1
    tr.calls.clear()
    gw.post({}, timeout_s=3, estimate_tokens=900)  # k1 would pass 1000 -> k2
    assert tr.calls == ["k2"]
    clock.now += 61  # the minute rolls over
    tr.calls.clear()
    gw.post({}, timeout_s=3, estimate_tokens=900)
    assert tr.calls == ["k1"]


def test_every_key_over_budget_is_rate_limited_not_called():
    gw, tr = gateway(
        {"k1": [OK]}, keys=("k1",), budget=KeyBudget(requests_per_min=1, tokens_per_min=10_000)
    )
    assert gw.post({}, timeout_s=3).ok
    again = gw.post({}, timeout_s=3)
    assert not again.ok and again.reason == "rate_limited"
    assert tr.calls == ["k1"]


def test_5xx_tries_the_next_key_once():
    gw, tr = gateway({"k1": [(503, {}, "down")], "k2": [OK]})
    assert gw.post({}, timeout_s=3).ok
    assert tr.calls == ["k1", "k2"]


def test_400_is_returned_to_the_caller_without_retrying():
    gw, tr = gateway({"k1": [(400, {}, "bad field")], "k2": [OK]})
    result = gw.post({}, timeout_s=3)
    assert not result.ok and result.status == 400 and result.text == "bad field"
    assert tr.calls == ["k1"]


def test_timeout_is_a_failure_and_does_not_cool_the_key():
    def slow(url, headers, body, timeout):  # noqa: ANN001
        raise TimeoutError

    gw = Gateway([Endpoint("g", "https://x.test", ("k1",))], transport=slow, clock=FakeClock())
    result = gw.post({}, timeout_s=0.1)
    assert not result.ok and result.reason == "timeout"
    assert gw.stats()["cooling_keys"] == 0


def test_no_keys_configured():
    gw = Gateway([Endpoint("g", "https://x.test", ())], transport=lambda *a: OK, clock=FakeClock())
    assert gw.post({}, timeout_s=1).reason == "no_keys"


def test_stats_count_calls_and_429s_and_never_show_a_key():
    gw, _ = gateway({"k1": [(429, {}, "x")], "k2": [OK]})
    gw.post({}, timeout_s=3)
    stats = gw.stats()
    assert stats["calls"] == 2 and stats["rate_limited"] == 1 and stats["cooling_keys"] == 1
    assert "k1" not in repr(stats)
