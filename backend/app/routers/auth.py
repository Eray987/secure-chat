from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import Response
from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import client_ip, get_current_user, is_admin, record_event
from ..models import Attachment, HiddenMessage, Message, Reaction, SecurityEvent, User
from ..schemas import AuthOut, ChangePasswordIn, DeleteAccountIn, LoginIn, MeOut, RegisterIn, UserOut
from ..security import create_token, hash_secret, verify_secret

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _auth_out(request: Request, user: User) -> AuthOut:
    s = request.app.state.settings
    return AuthOut(
        token=create_token(user.id, s.secret_key, s.token_ttl_minutes, user.token_version),
        user=UserOut(id=user.id, username=user.username),
        public_key=json.loads(user.public_key),
        wrapped_private_key=json.loads(user.wrapped_private_key),
    )


@router.post("/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(body: RegisterIn, request: Request, db: Session = Depends(get_db)) -> AuthOut:
    if db.scalar(select(User.id).where(User.username == body.username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Username is already taken")
    user = User(
        username=body.username,
        auth_hash=hash_secret(body.auth_key),
        public_key=body.public_key.to_json(),
        wrapped_private_key=body.wrapped_private_key.model_dump_json(),
    )
    db.add(user)
    db.commit()
    return _auth_out(request, user)


@router.post("/login", response_model=AuthOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> AuthOut:
    ids = request.app.state.ids
    ip = client_ip(request)

    locked = ids.login_locked_until(body.username, ip)
    if locked:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many failed attempts. Try again later.",
            headers={"Retry-After": str(int(locked - ids._clock()) + 1)},
        )

    user = db.scalar(select(User).where(User.username == body.username))
    if not verify_secret(user.auth_hash if user else None, body.auth_key):
        record_event(
            db, "login_failed", user_id=user.id if user else None, username=body.username[:32], ip=ip,
            detail="wrong password" if user else "unknown username",
        )
        locked_until = ids.record_login_failure(body.username, ip)
        if locked_until:
            minutes = round((locked_until - ids._clock()) / 60)
            record_event(db, "brute_force", user_id=user.id if user else None, username=body.username[:32], ip=ip,
                         detail=f"Too many failed logins; locked for {minutes} min")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Username or password is incorrect")

    ids.record_login_success(body.username)
    return _auth_out(request, user)


@router.get("/me", response_model=MeOut)
def me(request: Request, user: User = Depends(get_current_user)) -> MeOut:
    return MeOut(id=user.id, username=user.username, is_admin=is_admin(request, user))


def _confirm_password(request: Request, db: Session, user: User, auth_key: str) -> None:
    """Re-check the password for sensitive actions, with the same brute-force limits as login."""
    ids = request.app.state.ids
    ip = client_ip(request)
    if ids.login_locked_until(user.username, ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many failed attempts. Try again later.")
    if not verify_secret(user.auth_hash, auth_key):
        record_event(db, "login_failed", user_id=user.id, username=user.username, ip=ip, detail="wrong password (settings)")
        if ids.record_login_failure(user.username, ip):
            record_event(db, "brute_force", user_id=user.id, username=user.username, ip=ip, detail="Too many failed attempts in settings")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Current password is incorrect")
    ids.record_login_success(user.username)


@router.get("/key")
def wrapped_key(user: User = Depends(get_current_user)) -> dict:
    """The user's private key in wrapped form, needed to re-wrap it on a password change."""
    return {"wrapped_private_key": json.loads(user.wrapped_private_key)}


@router.post("/password", response_model=AuthOut)
async def change_password(body: ChangePasswordIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> AuthOut:
    _confirm_password(request, db, user, body.current_auth_key)
    user.auth_hash = hash_secret(body.new_auth_key)
    user.wrapped_private_key = body.wrapped_private_key.model_dump_json()
    user.token_version += 1  # signs out every other device
    db.commit()
    await request.app.state.manager.close_user(user.id, reason="password changed")
    return _auth_out(request, user)


@router.post("/delete", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(body: DeleteAccountIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    _confirm_password(request, db, user, body.auth_key)
    uid = user.id
    mine = or_(Message.sender_id == uid, Message.recipient_id == uid)
    partners = {a if a != uid else b for a, b in db.execute(select(Message.sender_id, Message.recipient_id).where(mine)).all()} - {uid}
    msg_ids = select(Message.id).where(mine)

    # Explicit deletes (SQLite doesn't enforce ON DELETE CASCADE by default).
    db.execute(delete(Reaction).where(or_(Reaction.user_id == uid, Reaction.message_id.in_(msg_ids))))
    db.execute(delete(HiddenMessage).where(or_(HiddenMessage.user_id == uid, HiddenMessage.message_id.in_(msg_ids))))
    db.execute(delete(Message).where(mine))
    db.execute(delete(Attachment).where(or_(Attachment.uploader_id == uid, Attachment.recipient_id == uid)))
    # Keep the security log for the admin, but without who it was.
    db.execute(update(SecurityEvent).where(SecurityEvent.user_id == uid).values(user_id=None, username="(deleted account)"))
    db.delete(user)
    db.commit()

    manager = request.app.state.manager
    await manager.close_user(uid, reason="account deleted")
    for pid in partners:
        await manager.send_to_user(pid, {"type": "account_deleted", "user_id": uid})
    return Response(status_code=status.HTTP_204_NO_CONTENT)
