"""Password hashing and access tokens."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

_hasher = PasswordHasher()
# Used to spend the same time on unknown usernames as on wrong passwords.
_DUMMY_HASH = _hasher.hash("timing-equalizer")


def hash_secret(secret: str) -> str:
    return _hasher.hash(secret)


def verify_secret(secret_hash: str | None, secret: str) -> bool:
    try:
        return _hasher.verify(secret_hash or _DUMMY_HASH, secret) and secret_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def create_token(user_id: str, secret_key: str, ttl_minutes: int, version: int = 0) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "ver": version, "iat": now, "exp": now + timedelta(minutes=ttl_minutes), "typ": "access"}
    return jwt.encode(payload, secret_key, algorithm="HS256")


def decode_token(token: str, secret_key: str) -> tuple[str, int] | None:
    """Returns (user_id, token_version). A token whose version is behind the user's current
    one was issued before a password change and must be rejected by the caller."""
    try:
        payload = jwt.decode(token, secret_key, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None
    if payload.get("typ") != "access":
        return None
    sub, ver = payload.get("sub"), payload.get("ver", 0)
    return (sub, ver) if isinstance(sub, str) and isinstance(ver, int) else None
