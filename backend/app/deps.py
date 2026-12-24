"""Shared FastAPI dependencies and helpers."""

from __future__ import annotations

import json
import logging

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from .db import get_db
from .models import Message, SecurityEvent, User
from .schemas import MessageOut, PeerOut, ReactionOut
from .security import decode_token

log = logging.getLogger("securechat")
_bearer = HTTPBearer(auto_error=False)


def get_current_user(
    request: Request,
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    claims = decode_token(creds.credentials, request.app.state.settings.secret_key)
    user = db.get(User, claims[0]) if claims else None
    if user is None or claims[1] != user.token_version:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    return user


def is_admin(request: Request, user: User) -> bool:
    return user.username in request.app.state.settings.admin_usernames


def require_admin(request: Request, user: User = Depends(get_current_user)) -> User:
    if not is_admin(request, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admins only")
    return user


def client_ip(request: Request) -> str:
    # Behind a reverse proxy, uvicorn's --proxy-headers sets request.client from
    # X-Forwarded-For for trusted proxies only. Reading the header ourselves would let
    # anyone spoof their IP and dodge the per-IP login lockout.
    return request.client.host if request.client else "unknown"


def record_event(db: Session, kind: str, *, user_id=None, username=None, ip=None, detail="") -> None:
    db.add(SecurityEvent(kind=kind, user_id=user_id, username=username, ip=ip, detail=detail[:255]))
    db.commit()
    log.warning("SECURITY %s user=%s ip=%s %s", kind, username or user_id, ip, detail)


def peer_out(user: User, online: bool) -> PeerOut:
    return PeerOut(id=user.id, username=user.username, public_key=json.loads(user.public_key), online=online)


def message_out(m: Message, reactions=()) -> MessageOut:
    if m.deleted_at is not None:
        return MessageOut(id=m.id, sender_id=m.sender_id, recipient_id=m.recipient_id, iv="", ciphertext="",
                          created_at=m.created_at, read_at=m.read_at, deleted=True)
    out = MessageOut.model_validate(m, from_attributes=True)
    out.reactions = [ReactionOut(user_id=r.user_id, iv=r.iv, ciphertext=r.ciphertext) for r in reactions]
    return out
