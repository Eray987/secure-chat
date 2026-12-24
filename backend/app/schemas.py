"""Request / response schemas."""

from __future__ import annotations

import base64
import json
from datetime import datetime, timezone

from pydantic import BaseModel, Field, field_validator

USERNAME_PATTERN = r"^[a-z0-9_]{3,20}$"


def _check_b64(value: str, *, min_bytes: int = 1, max_bytes: int) -> str:
    try:
        raw = base64.b64decode(value, validate=True)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("must be base64") from exc
    if not (min_bytes <= len(raw) <= max_bytes):
        raise ValueError(f"must decode to {min_bytes}..{max_bytes} bytes")
    return value


class PublicKeyJWK(BaseModel):
    kty: str
    crv: str
    x: str = Field(max_length=64)
    y: str = Field(max_length=64)

    @field_validator("kty")
    @classmethod
    def _kty(cls, v: str) -> str:
        if v != "EC":
            raise ValueError("kty must be EC")
        return v

    @field_validator("crv")
    @classmethod
    def _crv(cls, v: str) -> str:
        if v != "P-256":
            raise ValueError("crv must be P-256")
        return v

    def to_json(self) -> str:
        return json.dumps({"kty": self.kty, "crv": self.crv, "x": self.x, "y": self.y}, separators=(",", ":"))


class WrappedKey(BaseModel):
    iv: str
    ct: str

    @field_validator("iv")
    @classmethod
    def _iv(cls, v: str) -> str:
        return _check_b64(v, min_bytes=12, max_bytes=12)

    @field_validator("ct")
    @classmethod
    def _ct(cls, v: str) -> str:
        return _check_b64(v, min_bytes=16, max_bytes=512)


class RegisterIn(BaseModel):
    username: str = Field(pattern=USERNAME_PATTERN)
    auth_key: str  # derived from the password in the browser; the raw password never leaves it
    public_key: PublicKeyJWK
    wrapped_private_key: WrappedKey

    @field_validator("username", mode="before")
    @classmethod
    def _lower(cls, v):
        return v.strip().lower() if isinstance(v, str) else v

    @field_validator("auth_key")
    @classmethod
    def _auth(cls, v: str) -> str:
        return _check_b64(v, min_bytes=32, max_bytes=32)


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=32)
    auth_key: str = Field(min_length=1, max_length=128)

    @field_validator("username", mode="before")
    @classmethod
    def _lower(cls, v):
        return v.strip().lower() if isinstance(v, str) else v


class UserOut(BaseModel):
    id: str
    username: str


class MeOut(UserOut):
    is_admin: bool = False


class PeerOut(UserOut):
    public_key: dict
    online: bool = False


class AuthOut(BaseModel):
    token: str
    user: UserOut
    public_key: dict
    wrapped_private_key: dict


class ReactionOut(BaseModel):
    user_id: str
    iv: str
    ciphertext: str


class MessageOut(BaseModel):
    id: int
    sender_id: str
    recipient_id: str
    iv: str
    ciphertext: str
    created_at: datetime
    read_at: datetime | None = None
    deleted: bool = False
    edited_at: datetime | None = None
    reactions: list[ReactionOut] = []

    @field_validator("created_at", "read_at", "edited_at")
    @classmethod
    def _utc(cls, v: datetime | None) -> datetime | None:
        # SQLite drops tzinfo; always emit explicit UTC so browsers don't read it as local time.
        if v is None:
            return None
        return v.replace(tzinfo=timezone.utc) if v.tzinfo is None else v.astimezone(timezone.utc)


class ConversationOut(BaseModel):
    peer: PeerOut
    last_message: MessageOut
    unread: int


class SendIn(BaseModel):
    """WebSocket 'send' frame."""

    type: str
    to: str = Field(max_length=36)
    iv: str
    ciphertext: str
    repeat_tag: str | None = Field(default=None, max_length=64)
    client_id: str | None = Field(default=None, max_length=64)

    @field_validator("iv")
    @classmethod
    def _iv(cls, v: str) -> str:
        return _check_b64(v, min_bytes=12, max_bytes=12)

    @field_validator("ciphertext")
    @classmethod
    def _ct(cls, v: str) -> str:
        # 16 KiB of ciphertext is plenty for chat text.
        return _check_b64(v, min_bytes=17, max_bytes=16 * 1024)


class SecurityEventOut(BaseModel):
    id: int
    kind: str
    user_id: str | None
    username: str | None
    ip: str | None
    detail: str
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _utc(cls, v: datetime) -> datetime:
        return v.replace(tzinfo=timezone.utc) if v.tzinfo is None else v.astimezone(timezone.utc)


class ActiveBlockOut(BaseModel):
    user_id: str
    username: str | None
    kind: str
    reason: str
    blocked_until: float
    level: int


class LoginLockOut(BaseModel):
    target: str
    type: str
    locked_until: float


class AdminOverviewOut(BaseModel):
    users: int
    messages: int
    online: int
    events_24h: dict[str, int]
    active_blocks: list[ActiveBlockOut]
    login_locks: list[LoginLockOut]


class AttachmentOut(BaseModel):
    id: str
    size: int


class EditIn(BaseModel):
    """WebSocket 'edit' frame: the sender's re-encrypted text."""

    type: str
    id: int
    iv: str
    ciphertext: str
    client_id: str | None = Field(default=None, max_length=64)

    @field_validator("iv")
    @classmethod
    def _iv(cls, v: str) -> str:
        return _check_b64(v, min_bytes=12, max_bytes=12)

    @field_validator("ciphertext")
    @classmethod
    def _ct(cls, v: str) -> str:
        return _check_b64(v, min_bytes=17, max_bytes=16 * 1024)


class ReactIn(BaseModel):
    """WebSocket 'react' frame. An encrypted emoji, or remove=true to take the reaction back."""

    type: str
    message_id: int
    iv: str | None = None
    ciphertext: str | None = None
    remove: bool = False

    @field_validator("iv")
    @classmethod
    def _iv(cls, v: str | None) -> str | None:
        return None if v is None else _check_b64(v, min_bytes=12, max_bytes=12)

    @field_validator("ciphertext")
    @classmethod
    def _ct(cls, v: str | None) -> str | None:
        # An emoji is at most a few dozen bytes, plus the 16-byte GCM tag.
        return None if v is None else _check_b64(v, min_bytes=17, max_bytes=80)


class ChangePasswordIn(BaseModel):
    current_auth_key: str = Field(min_length=1, max_length=128)
    new_auth_key: str
    wrapped_private_key: WrappedKey  # the same private key, re-wrapped with the new password in the browser

    @field_validator("new_auth_key")
    @classmethod
    def _auth(cls, v: str) -> str:
        return _check_b64(v, min_bytes=32, max_bytes=32)


class DeleteAccountIn(BaseModel):
    auth_key: str = Field(min_length=1, max_length=128)
