"""Check the identity the shell signs, so a module need not trust `X-Role`.

The shell (Platform_Shell `server/prod.ts`) strips every identity header a browser
sends, then forwards the signed-in person as `X-Identity: v1.<payload>.<mac>`:

    payload  base64url(JSON {"role": ..., "sub": ..., "exp": <epoch seconds>})
    mac      base64url(HMAC-SHA256(IDENTITY_SECRET, "v1." + payload))

and good for 60 seconds. This module is the other half. A module calls
`install_from_env()` once at startup; from then on `principal_from_headers` (and so
every guard in `ai_core.guard`) believes only a header that verifies. `X-Role` and
`X-Candidate-Id` name nobody, unless the request also carries the platform's service
secret: that is a module acting for a student, and is believed as it always was.

    from ai_core.signed_identity import install_from_env
    install_from_env()          # reads IDENTITY_SECRET; no-op on a laptop without one

With no `IDENTITY_SECRET`, nothing changes: `AI_AUTH_MODE=dev` trust stays for a
laptop. A deployment sets `AI_REQUIRE_SIGNED_IDENTITY=1`, so a missing secret stops
the module from starting instead of quietly falling back to trusting headers.

The format is pinned by two vectors in `tests/test_signed_identity.py` that the
shell's own signer produced.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from ai_core import service
from ai_core.identity import Principal, Resolver, Role, _dev_principal, set_resolver

log = logging.getLogger(__name__)

__all__ = [
    "MAX_TTL_S",
    "MIN_SECRET_LENGTH",
    "SignedClaim",
    "install_from_env",
    "make_resolver",
    "verify_identity",
]

HEADER = "x-identity"
VERSION = "v1"
#: The shell signs for 60 s. Anything promising much longer is a misconfigured
#: signer, and honouring it would turn a leaked header into a long-lived key.
MAX_TTL_S = 120
MIN_SECRET_LENGTH = 32


@dataclass(frozen=True)
class SignedClaim:
    role: Role
    sub: str
    #: Seconds since the epoch.
    exp: int


def _b64decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def verify_identity(
    header: str | None, secret: str, *, now: float | None = None
) -> SignedClaim | None:
    """The claim in a genuine, unexpired header, or None. Never raises."""
    if not header or not secret:
        return None
    parts = header.split(".")
    if len(parts) != 3 or parts[0] != VERSION:
        return None
    _, payload, given = parts
    wanted = base64.urlsafe_b64encode(
        hmac.new(secret.encode(), f"{VERSION}.{payload}".encode(), hashlib.sha256).digest()
    ).rstrip(b"=")
    if not hmac.compare_digest(given.encode(), wanted):
        return None
    try:
        data = json.loads(_b64decode(payload))
        role, sub, exp = Role(data["role"]), data["sub"], data["exp"]
    except (binascii.Error, ValueError, KeyError, TypeError):
        return None
    if not isinstance(sub, str) or not sub or isinstance(exp, bool) or not isinstance(exp, int):
        return None
    moment = time.time() if now is None else now
    if exp < moment or exp > moment + MAX_TTL_S:
        return None
    return SignedClaim(role=role, sub=sub, exp=exp)


def _is_module_call(lowered: Mapping[str, str]) -> bool:
    """True when the request carries this platform's service secret. Never raises."""
    try:
        return service.matches(lowered.get(service.HEADER.lower()))
    except Exception:  # noqa: BLE001 - an unusable secret setting is anonymity, not a 500
        return False


def make_resolver(secret: str, clock: Callable[[], float] = time.time) -> Resolver:
    """A `Resolver` that believes `X-Identity`, and a module that proves it is one.

    A person is whoever the shell signed. Nothing a browser sends can name anybody,
    because the shell strips `X-Role`, `X-Candidate-Id` and `X-Service-Secret` before
    it adds the signature. The one other caller is a module acting for a student
    (M20 asking M04 about their graph): it presents the service secret, and then its
    plain `X-Role` / `X-Candidate-Id` are believed, exactly as they were before this
    module existed. A holder of that secret can already call every service-only route.
    """

    def resolve(headers: Mapping[str, str]) -> Principal | None:
        lowered = {key.lower(): value for key, value in headers.items()}
        claim = verify_identity(lowered.get(HEADER), secret, now=clock())
        if claim is None:
            if _is_module_call(lowered):
                return _dev_principal(lowered)
            return None
        return Principal(
            subject=claim.sub,
            role=claim.role,
            candidate_id=claim.sub if claim.role is Role.student else None,
        )

    return resolve  # type: ignore[return-value]


def install_from_env(env: Mapping[str, str] | None = None) -> bool:
    """Register the resolver when `IDENTITY_SECRET` is set. Returns whether it did.

    Raises `RuntimeError` when `AI_REQUIRE_SIGNED_IDENTITY=1` and there is no secret,
    and `ValueError` for a secret under 32 characters: both at startup, where a
    deployer sees them, not as an anonymous 401 on the first request.
    """
    source = os.environ if env is None else env
    secret = (source.get("IDENTITY_SECRET") or "").strip()
    required = (source.get("AI_REQUIRE_SIGNED_IDENTITY") or "").lower() in {"1", "true", "yes"}
    if not secret:
        if required:
            raise RuntimeError(
                "AI_REQUIRE_SIGNED_IDENTITY is set but IDENTITY_SECRET is not; "
                "set the same value the shell signs with."
            )
        return False
    if len(secret) < MIN_SECRET_LENGTH:
        raise ValueError(f"IDENTITY_SECRET must be at least {MIN_SECRET_LENGTH} characters.")
    set_resolver(make_resolver(secret))
    log.info("signed identity required: X-Role and X-Candidate-Id no longer name anyone")
    return True
