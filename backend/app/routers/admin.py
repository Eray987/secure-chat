"""Security dashboard API. Admins see intrusion-detection activity, never message content
(which the server couldn't read anyway)."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import require_admin
from ..models import Message, SecurityEvent, User, utcnow
from ..schemas import ActiveBlockOut, AdminOverviewOut, LoginLockOut, SecurityEventOut

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_admin)])

EVENT_KINDS = ("flood", "repeat", "brute_force", "login_failed", "upload_flood")


@router.get("/overview", response_model=AdminOverviewOut)
def overview(request: Request, db: Session = Depends(get_db)) -> AdminOverviewOut:
    since = utcnow() - timedelta(hours=24)
    counts = dict(
        db.execute(
            select(SecurityEvent.kind, func.count()).where(SecurityEvent.created_at >= since).group_by(SecurityEvent.kind)
        ).all()
    )
    blocks = request.app.state.ids.active_blocks()
    names = dict(db.execute(select(User.id, User.username).where(User.id.in_([b["user_id"] for b in blocks]))).all()) if blocks else {}
    return AdminOverviewOut(
        users=db.scalar(select(func.count()).select_from(User)) or 0,
        messages=db.scalar(select(func.count()).select_from(Message)) or 0,
        online=request.app.state.manager.online_count(),
        events_24h={k: counts.get(k, 0) for k in EVENT_KINDS},
        active_blocks=[ActiveBlockOut(username=names.get(b["user_id"]), **b) for b in blocks],
        login_locks=[LoginLockOut(**lock) for lock in request.app.state.ids.active_login_locks()],
    )


@router.get("/events", response_model=list[SecurityEventOut])
def events(
    kind: str | None = Query(default=None, max_length=32),
    before_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> list[SecurityEventOut]:
    stmt = select(SecurityEvent)
    if kind:
        stmt = stmt.where(SecurityEvent.kind == kind)
    if before_id:
        stmt = stmt.where(SecurityEvent.id < before_id)
    rows = db.scalars(stmt.order_by(SecurityEvent.id.desc()).limit(limit))
    return [SecurityEventOut.model_validate(e, from_attributes=True) for e in rows]
