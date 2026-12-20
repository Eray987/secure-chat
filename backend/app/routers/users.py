from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user, peer_out
from ..models import User
from ..schemas import PeerOut, UserOut

router = APIRouter(prefix="/api/users", tags=["users"])


@router.get("/search", response_model=list[UserOut])
def search(
    q: str = Query(min_length=2, max_length=20),
    me: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[UserOut]:
    prefix = q.strip().lower().replace("\\", "").replace("%", "").replace("_", r"\_")
    rows = db.scalars(
        select(User)
        .where(User.username.like(f"{prefix}%", escape="\\"), User.id != me.id)
        .order_by(User.username)
        .limit(10)
    )
    return [UserOut(id=u.id, username=u.username) for u in rows]


@router.get("/{user_id}", response_model=PeerOut)
def get_user(user_id: str, request: Request, _: User = Depends(get_current_user), db: Session = Depends(get_db)) -> PeerOut:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    return peer_out(user, request.app.state.manager.is_online(user.id))
