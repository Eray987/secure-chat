from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user, message_out, peer_out
from ..models import HiddenMessage, Message, Reaction, User, utcnow
from ..schemas import ConversationOut, MessageOut

router = APIRouter(prefix="/api", tags=["messages"])


def _pair(a: str, b: str):
    return or_(
        and_(Message.sender_id == a, Message.recipient_id == b),
        and_(Message.sender_id == b, Message.recipient_id == a),
    )


def _not_hidden(user_id: str):
    return ~Message.id.in_(select(HiddenMessage.message_id).where(HiddenMessage.user_id == user_id))


@router.get("/conversations", response_model=list[ConversationOut])
def conversations(request: Request, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    # Latest message id per direction, then reduced to latest per peer. Kept simple and
    # portable across SQLite and PostgreSQL.
    last_by_peer: dict[str, int] = {}
    for sender, recipient, last_id in db.execute(
        select(Message.sender_id, Message.recipient_id, func.max(Message.id))
        .where(or_(Message.sender_id == me.id, Message.recipient_id == me.id), _not_hidden(me.id))
        .group_by(Message.sender_id, Message.recipient_id)
    ):
        peer_id = recipient if sender == me.id else sender
        last_by_peer[peer_id] = max(last_by_peer.get(peer_id, 0), last_id)
    if not last_by_peer:
        return []
    rows = db.execute(
        select(Message, User)
        .join(User, or_(
            and_(Message.sender_id == me.id, User.id == Message.recipient_id),
            and_(Message.recipient_id == me.id, User.id == Message.sender_id),
        ))
        .where(Message.id.in_(last_by_peer.values()))
        .order_by(Message.id.desc())
    ).all()

    unread = dict(
        db.execute(
            select(Message.sender_id, func.count())
            .where(Message.recipient_id == me.id, Message.read_at.is_(None), Message.deleted_at.is_(None), _not_hidden(me.id))
            .group_by(Message.sender_id)
        ).all()
    )
    manager = request.app.state.manager
    return [
        ConversationOut(peer=peer_out(peer, manager.is_online(peer.id)), last_message=message_out(msg), unread=unread.get(peer.id, 0))
        for msg, peer in rows
    ]


@router.get("/messages/{peer_id}", response_model=list[MessageOut])
def history(
    peer_id: str,
    before_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    me: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    stmt = select(Message).where(_pair(me.id, peer_id), _not_hidden(me.id))
    if before_id:
        stmt = stmt.where(Message.id < before_id)
    msgs = list(db.scalars(stmt.order_by(Message.id.desc()).limit(limit)))
    msgs.reverse()
    by_message: dict[int, list[Reaction]] = {}
    if msgs:
        for rx in db.scalars(select(Reaction).where(Reaction.message_id.in_([m.id for m in msgs])).order_by(Reaction.created_at)):
            by_message.setdefault(rx.message_id, []).append(rx)
    return [message_out(m, by_message.get(m.id, ())) for m in msgs]


@router.post("/messages/{peer_id}/read", status_code=204)
async def mark_read(peer_id: str, request: Request, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if db.get(User, peer_id) is None:
        raise HTTPException(404, "User not found")
    now = utcnow()
    result = db.execute(
        update(Message)
        .where(Message.sender_id == peer_id, Message.recipient_id == me.id, Message.read_at.is_(None))
        .values(read_at=now)
    )
    db.commit()
    if result.rowcount:
        await request.app.state.manager.send_to_user(peer_id, {"type": "read", "by": me.id, "at": now.isoformat()})


@router.post("/messages/{message_id}/hide", status_code=204)
def hide(message_id: int, me: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Delete for me."""
    msg = db.get(Message, message_id)
    if msg is None or me.id not in (msg.sender_id, msg.recipient_id):
        raise HTTPException(404, "Message not found")
    if db.get(HiddenMessage, (me.id, message_id)) is None:
        db.add(HiddenMessage(user_id=me.id, message_id=message_id))
        db.commit()
