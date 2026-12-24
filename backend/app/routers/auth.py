from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import client_ip, get_current_user, is_admin, record_event
from ..models import User
from ..schemas import AuthOut, LoginIn, MeOut, RegisterIn, UserOut
from ..security import create_token, hash_secret, verify_secret

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _auth_out(request: Request, user: User) -> AuthOut:
    s = request.app.state.settings
    return AuthOut(
        token=create_token(user.id, s.secret_key, s.token_ttl_minutes),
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
