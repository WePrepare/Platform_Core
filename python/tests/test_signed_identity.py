"""The X-Identity header the shell signs, checked on the module side.

The two vectors below were produced by the shell's own `signIdentity`
(Platform_Shell `server/auth.ts`, secret "identity-secret", now = 1700000000000 ms)
so a drift in either language's format fails here and in the shell's tests.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json

import pytest

from ai_core import identity
from ai_core.identity import Principal, Role, may_see, principal_from_headers, set_resolver
from ai_core.signed_identity import (
    MAX_TTL_S,
    install_from_env,
    make_resolver,
    verify_identity,
)

SECRET = "identity-secret"
NOW = 1_700_000_000.0  # seconds; the vectors expire at NOW + 60
STUDENT = (
    "v1.eyJyb2xlIjoic3R1ZGVudCIsInN1YiI6IjdlODBhYmYwLWQ0OTItODNhOS04MzkwLTQxNWQ1YmQ1NTc0MCIsImV4cCI6MTcwMDAwMDA2MH0"
    ".a0KkPBWa3EWdzBez8muEGAS7g5uKRxeecpmb7N2vtVM"
)
ADMIN = (
    "v1.eyJyb2xlIjoiYWRtaW4iLCJzdWIiOiJvcHMtMSIsImV4cCI6MTcwMDAwMDA2MH0"
    ".l5FuMK84oiXU9jFt528EAVbNRRiIAxwEWN4GYlPnHnY"
)
STUDENT_ID = "7e80abf0-d492-83a9-8390-415d5bd55740"


@pytest.fixture(autouse=True)
def _reset_resolver():
    yield
    set_resolver(None)


def _forge(payload: dict, secret: str = SECRET) -> str:
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()
    mac = hmac.new(secret.encode(), f"v1.{body}".encode(), hashlib.sha256).digest()
    return f"v1.{body}." + base64.urlsafe_b64encode(mac).rstrip(b"=").decode()


def test_the_shells_student_vector_verifies():
    claim = verify_identity(STUDENT, SECRET, now=NOW)
    assert claim is not None
    assert (claim.role, claim.sub, claim.exp) == (Role.student, STUDENT_ID, 1_700_000_060)


def test_the_shells_admin_vector_verifies():
    claim = verify_identity(ADMIN, SECRET, now=NOW)
    assert claim is not None and (claim.role, claim.sub) == (Role.admin, "ops-1")


def test_a_different_secret_does_not_verify():
    assert verify_identity(STUDENT, "another", now=NOW) is None


def test_a_changed_payload_does_not_verify():
    head, _body, mac = STUDENT.split(".")
    swapped = (
        base64.urlsafe_b64encode(
            json.dumps({"role": "admin", "sub": STUDENT_ID, "exp": 1_700_000_060}).encode()
        )
        .rstrip(b"=")
        .decode()
    )
    assert verify_identity(f"{head}.{swapped}.{mac}", SECRET, now=NOW) is None


def test_expired_and_not_yet_expired():
    assert verify_identity(STUDENT, SECRET, now=NOW + 59) is not None
    assert verify_identity(STUDENT, SECRET, now=NOW + 61) is None


def test_a_lifetime_longer_than_the_cap_is_refused():
    """A signer that mints a day-long identity is misconfigured; do not honour it."""
    long_lived = _forge({"role": "student", "sub": STUDENT_ID, "exp": int(NOW) + MAX_TTL_S + 120})
    assert verify_identity(long_lived, SECRET, now=NOW) is None


@pytest.mark.parametrize(
    "header",
    [None, "", "v1", "v1.x", "v2.a.b", "a.b.c.d", "v1..", "v1.!!!.???", "Bearer v1.a.b"],
)
def test_garbage_is_nobody(header):
    assert verify_identity(header, SECRET, now=NOW) is None


def test_an_unknown_role_or_empty_subject_is_nobody():
    assert (
        verify_identity(_forge({"role": "root", "sub": "x", "exp": int(NOW) + 30}), SECRET, now=NOW)
        is None
    )
    assert (
        verify_identity(
            _forge({"role": "student", "sub": "", "exp": int(NOW) + 30}), SECRET, now=NOW
        )
        is None
    )
    assert verify_identity(_forge({"role": "student", "sub": "x"}), SECRET, now=NOW) is None


def test_an_empty_secret_never_verifies():
    assert (
        verify_identity(
            _forge({"role": "admin", "sub": "x", "exp": int(NOW) + 30}, ""), "", now=NOW
        )
        is None
    )


def test_resolver_makes_a_student_principal_who_is_their_own_candidate():
    principal = make_resolver(SECRET, clock=lambda: NOW)({"X-Identity": STUDENT})
    assert principal == Principal(subject=STUDENT_ID, role=Role.student, candidate_id=STUDENT_ID)
    assert may_see(principal, STUDENT_ID)
    assert not may_see(principal, "someone-else")


def test_resolver_header_name_is_case_insensitive():
    assert make_resolver(SECRET, clock=lambda: NOW)({"x-identity": STUDENT}) is not None


def test_staff_have_no_candidate_id():
    principal = make_resolver(SECRET, clock=lambda: NOW)({"X-Identity": ADMIN})
    assert principal is not None and principal.role is Role.admin and principal.candidate_id is None


def test_plain_role_headers_are_ignored_by_the_resolver():
    """The point of the whole change: X-Role no longer names anyone."""
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    assert resolve({"X-Role": "admin", "X-Candidate-Id": "someone"}) is None
    assert resolve({"X-Role": "admin", "X-Identity": "v1.junk.junk"}) is None


def test_installed_resolver_replaces_dev_trust(monkeypatch):
    monkeypatch.setattr(identity, "AUTH_MODE", "dev")
    set_resolver(make_resolver(SECRET, clock=lambda: NOW))
    assert principal_from_headers({"X-Role": "admin", "X-Candidate-Id": "x"}) is None
    assert principal_from_headers({"X-Identity": STUDENT}).candidate_id == STUDENT_ID


def test_install_from_env_registers_the_resolver(monkeypatch):
    import time

    long_secret = "k" * 32
    monkeypatch.setenv("IDENTITY_SECRET", long_secret)
    assert install_from_env() is True
    fresh = _forge({"role": "student", "sub": "s1", "exp": int(time.time()) + 30}, long_secret)
    assert principal_from_headers({"X-Identity": fresh}).subject == "s1"


def test_install_from_env_without_a_secret_installs_nothing(monkeypatch):
    monkeypatch.delenv("IDENTITY_SECRET", raising=False)
    monkeypatch.setattr(identity, "AUTH_MODE", "dev")
    assert install_from_env() is False
    # Dev trust is untouched: this is the laptop case.
    assert principal_from_headers({"X-Role": "student", "X-Candidate-Id": "d1"}).subject == "d1"


def test_install_from_env_refuses_a_short_secret(monkeypatch):
    monkeypatch.setenv("IDENTITY_SECRET", "short")
    with pytest.raises(ValueError, match="at least 32"):
        install_from_env()


def test_required_mode_fails_closed_without_a_secret(monkeypatch):
    """Production: a deployment that demands signed identity must not fall back to dev."""
    monkeypatch.delenv("IDENTITY_SECRET", raising=False)
    monkeypatch.setenv("AI_REQUIRE_SIGNED_IDENTITY", "1")
    with pytest.raises(RuntimeError, match="IDENTITY_SECRET"):
        install_from_env()


def test_required_mode_with_a_secret_ignores_dev_headers(monkeypatch):
    monkeypatch.setenv("IDENTITY_SECRET", "s" * 32)
    monkeypatch.setenv("AI_REQUIRE_SIGNED_IDENTITY", "1")
    monkeypatch.setattr(identity, "AUTH_MODE", "dev")
    assert install_from_env() is True
    assert principal_from_headers({"X-Role": "admin", "X-Candidate-Id": "x"}) is None


def test_a_guarded_route_obeys_the_signed_identity_and_not_x_role(monkeypatch):
    """End to end through `candidate_guard`: the header a browser can forge opens nothing."""
    import time

    from fastapi import APIRouter, Depends, FastAPI
    from fastapi.testclient import TestClient

    from ai_core.guard import candidate_guard

    router = APIRouter(prefix="/v1", dependencies=[Depends(candidate_guard({}))])

    @router.get("/candidates/{candidate_id}/graph")
    def graph(candidate_id: str):
        return {"candidate_id": candidate_id}

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)

    secret = "k" * 32
    monkeypatch.setenv("IDENTITY_SECRET", secret)
    monkeypatch.setattr(identity, "AUTH_MODE", "dev")
    install_from_env()
    url = f"/v1/candidates/{STUDENT_ID}/graph"
    mine = _forge({"role": "student", "sub": STUDENT_ID, "exp": int(time.time()) + 30}, secret)
    theirs = _forge(
        {"role": "student", "sub": "someone-else", "exp": int(time.time()) + 30}, secret
    )

    assert client.get(url, headers={"X-Identity": mine}).status_code == 200
    assert client.get(url, headers={"X-Identity": theirs}).status_code in (401, 403)
    assert client.get(
        url, headers={"X-Role": "admin", "X-Candidate-Id": STUDENT_ID}
    ).status_code in (401, 403)
    assert client.get(url).status_code in (401, 403)


# ── module-to-module calls ───────────────────────────────────────────────────
# A module acting for a student calls another with the service secret and plain
# X-Role / X-Candidate-Id (M20 -> M04, M22 -> upstreams, Jobs, Live_Coding). The shell
# strips both from every browser request, so a request that carries a valid service
# secret AND those headers came from a module, not from a person.

SERVICE_SECRET = "service-secret-for-tests"


@pytest.fixture
def service_secret(monkeypatch):
    monkeypatch.setenv("SERVICE_SECRET", SERVICE_SECRET)
    return {"X-Service-Secret": SERVICE_SECRET}


def test_a_module_call_with_the_service_secret_names_its_student(service_secret):
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    who = resolve({**service_secret, "X-Role": "student", "X-Candidate-Id": STUDENT_ID})
    assert who is not None
    assert who.role is Role.student and who.candidate_id == STUDENT_ID


def test_a_module_call_header_names_are_case_insensitive(service_secret):
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    who = resolve({"x-service-secret": SERVICE_SECRET, "x-candidate-id": STUDENT_ID})
    assert who is not None and who.candidate_id == STUDENT_ID


def test_a_wrong_or_missing_service_secret_still_names_nobody(service_secret):
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    plain = {"X-Role": "admin", "X-Candidate-Id": STUDENT_ID}
    assert resolve({**plain, "X-Service-Secret": "guess"}) is None
    assert resolve({**plain, "X-Service-Secret": ""}) is None
    assert resolve(plain) is None


def test_the_service_secret_alone_is_not_a_person(service_secret):
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    assert resolve(dict(service_secret)) is None


def test_a_valid_signed_identity_wins_over_module_headers(service_secret):
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    header = _forge({"role": "student", "sub": "signed-one", "exp": int(NOW) + 30})
    who = resolve(
        {**service_secret, "X-Identity": header, "X-Role": "admin", "X-Candidate-Id": "other"}
    )
    assert who is not None and who.subject == "signed-one"


def test_an_unusable_service_secret_setting_is_anonymous_not_an_error(monkeypatch):
    from ai_core import service

    def broken() -> str:
        raise RuntimeError("empty secret file")

    monkeypatch.setattr(service, "secret", broken)
    resolve = make_resolver(SECRET, clock=lambda: NOW)
    assert resolve({"X-Service-Secret": "x", "X-Role": "student", "X-Candidate-Id": "a"}) is None


def test_a_guarded_route_serves_a_module_call_but_not_a_browser(monkeypatch, service_secret):
    from fastapi import APIRouter, Depends, FastAPI
    from fastapi.testclient import TestClient

    from ai_core.guard import candidate_guard

    router = APIRouter(prefix="/v1", dependencies=[Depends(candidate_guard({}))])

    @router.get("/candidates/{candidate_id}/graph")
    def graph(candidate_id: str):
        return {"candidate_id": candidate_id}

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    monkeypatch.setenv("IDENTITY_SECRET", "k" * 32)
    monkeypatch.setattr(identity, "AUTH_MODE", "dev")
    install_from_env()
    url = f"/v1/candidates/{STUDENT_ID}/graph"
    student = {"X-Role": "student", "X-Candidate-Id": STUDENT_ID}

    assert client.get(url, headers={**service_secret, **student}).status_code == 200
    # a module acting for one student cannot read another's record
    assert client.get(
        url, headers={**service_secret, "X-Role": "student", "X-Candidate-Id": "someone-else"}
    ).status_code in (401, 403)
    # the same headers without the secret (a browser that slipped past) open nothing
    assert client.get(url, headers=student).status_code in (401, 403)
