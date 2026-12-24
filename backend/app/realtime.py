"""WebSocket connection manager and the /ws endpoint."""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from sqlalchemy import or_, select
from starlette.concurrency import run_in_threadpool

from .deps import message_out, record_event
from .models import Attachment, Message, Reaction, User, utcnow
from .schemas import EditIn, ReactIn, SendIn
from .security import decode_token

log = logging.getLogger("securechat")
router = APIRouter()

MAX_FRAME_BYTES = 32 * 1024
MAX_SOCKETS_PER_USER = 5
AUTH_TIMEOUT_SECONDS = 10


class ConnectionManager:
    """Tracks open sockets per user. Messages go only to the sender and the recipient."""

    def __init__(self) -> None:
        self._sockets: dict[str, set[WebSocket]] = defaultdict(set)

    def is_online(self, user_id: str) -> bool:
        return bool(self._sockets.get(user_id))

    def online_count(self) -> int:
        return len(self._sockets)

    def count(self, user_id: str) -> int:
        return len(self._sockets.get(user_id, ()))

    def add(self, user_id: str, ws: WebSocket) -> bool:
        """Returns True if the user just came online."""
        first = not self._sockets[user_id]
        self._sockets[user_id].add(ws)
        return first

    def remove(self, user_id: str, ws: WebSocket) -> bool:
        """Returns True if the user just went offline."""
        socks = self._sockets.get(user_id)
        if not socks:
            return False
        socks.discard(ws)
        if not socks:
            del self._sockets[user_id]
            return True
        return False

    async def close_user(self, user_id: str, code: int = 4401, reason: str = "session ended") -> None:
        """Disconnect every socket of a user (after a password change or account deletion)."""
        for ws in list(self._sockets.get(user_id, ())):
            try:
                await ws.close(code=code, reason=reason)
            except Exception:  # noqa: BLE001
                pass

    async def send_to_user(self, user_id: str, payload: dict) -> None:
        text = json.dumps(payload, default=str)
        for ws in list(self._sockets.get(user_id, ())):
            try:
                await ws.send_text(text)
            except Exception:  # noqa: BLE001 - a dead socket is cleaned up by its own handler
                pass


def _partner_ids(sessionmaker, user_id: str) -> list[str]:
    with sessionmaker() as db:
        rows = db.execute(
            select(Message.sender_id, Message.recipient_id)
            .where(or_(Message.sender_id == user_id, Message.recipient_id == user_id))
            .distinct()
        ).all()
    return list({a if a != user_id else b for a, b in rows} - {user_id})


async def _notify_presence(app, user_id: str, online: bool) -> None:
    partners = await run_in_threadpool(_partner_ids, app.state.sessionmaker, user_id)
    for pid in partners:
        await app.state.manager.send_to_user(pid, {"type": "presence", "user_id": user_id, "online": online})


def _store_message(sessionmaker, sender_id: str, body: SendIn):
    with sessionmaker() as db:
        if db.get(User, body.to) is None:
            return None
        msg = Message(sender_id=sender_id, recipient_id=body.to, iv=body.iv, ciphertext=body.ciphertext)
        db.add(msg)
        db.commit()
        return message_out(msg).model_dump(mode="json")


def _log_event(sessionmaker, **kwargs) -> None:
    with sessionmaker() as db:
        record_event(db, **kwargs)


async def _authenticate(ws: WebSocket) -> User | None:
    """The first frame must be {"type":"auth","token":...}; tokens stay out of URLs and logs."""
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=AUTH_TIMEOUT_SECONDS)
        frame = json.loads(raw)
    except (asyncio.TimeoutError, ValueError, WebSocketDisconnect):
        return None
    if not isinstance(frame, dict) or frame.get("type") != "auth":
        return None
    claims = decode_token(str(frame.get("token", "")), ws.app.state.settings.secret_key)
    if not claims:
        return None

    def _load():
        with ws.app.state.sessionmaker() as db:
            user = db.get(User, claims[0])
            return user if user is not None and user.token_version == claims[1] else None

    return await run_in_threadpool(_load)


@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    app = ws.app
    manager: ConnectionManager = app.state.manager
    ids = app.state.ids

    await ws.accept()
    user = await _authenticate(ws)
    if user is None:
        await ws.close(code=4401, reason="unauthorized")
        return
    if manager.count(user.id) >= MAX_SOCKETS_PER_USER:
        await ws.close(code=4429, reason="too many connections")
        return

    came_online = manager.add(user.id, ws)
    await ws.send_text(json.dumps({"type": "ready", "user_id": user.id, "blocked_until": ids.blocked_until(user.id)}))
    if came_online:
        await _notify_presence(app, user.id, True)

    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > MAX_FRAME_BYTES:
                await ws.close(code=1009, reason="frame too large")
                break
            try:
                frame = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(frame, dict):
                continue

            ftype = frame.get("type")
            if ftype == "ping":
                await ws.send_text('{"type":"pong"}')
            elif ftype == "typing" and isinstance(frame.get("to"), str):
                await manager.send_to_user(frame["to"][:36], {"type": "typing", "from": user.id})
            elif ftype == "send":
                await _handle_send(ws, user, frame)
            elif ftype == "delete":
                await _handle_delete(ws, user, frame)
            elif ftype == "edit":
                await _handle_edit(ws, user, frame)
            elif ftype == "react":
                await _handle_react(ws, user, frame)
    except WebSocketDisconnect:
        pass
    finally:
        if manager.remove(user.id, ws):
            await _notify_presence(app, user.id, False)


async def _handle_send(ws: WebSocket, user: User, frame: dict) -> None:
    app = ws.app
    client_id = str(frame.get("client_id", ""))[:64]
    try:
        body = SendIn.model_validate(frame)
    except ValidationError:
        await ws.send_text(json.dumps({"type": "error", "client_id": client_id, "error": "invalid message"}))
        return
    if body.to == user.id:
        await ws.send_text(json.dumps({"type": "error", "client_id": client_id, "error": "cannot message yourself"}))
        return

    verdict = app.state.ids.check_message(user.id, body.repeat_tag)
    if not verdict.allowed:
        if verdict.new_block:
            await run_in_threadpool(
                _log_event, app.state.sessionmaker, kind=verdict.kind, user_id=user.id, username=user.username,
                ip=ws.client.host if ws.client else None,
                detail=f"{verdict.reason}; paused {int(verdict.duration)}s (block #{verdict.level} in 24h)",
            )
        await ws.send_text(json.dumps({
            "type": "blocked", "client_id": client_id, "kind": verdict.kind,
            "reason": verdict.reason, "blocked_until": verdict.blocked_until,
        }))
        return

    stored = await run_in_threadpool(_store_message, app.state.sessionmaker, user.id, body)
    if stored is None:
        await ws.send_text(json.dumps({"type": "error", "client_id": client_id, "error": "recipient not found"}))
        return

    payload = {"type": "message", "message": stored}
    await app.state.manager.send_to_user(body.to, payload)
    await app.state.manager.send_to_user(user.id, {**payload, "client_id": client_id})


def _delete_for_everyone(sessionmaker, user_id: str, message_id, attachment_id):
    """Wipe the ciphertext of the user's own message. Returns (sender, recipient) or None."""
    if not isinstance(message_id, int):
        return None
    with sessionmaker() as db:
        msg = db.get(Message, message_id)
        if msg is None or msg.sender_id != user_id:
            return None
        if msg.deleted_at is None:
            msg.deleted_at = utcnow()
            msg.iv, msg.ciphertext = "", ""
            for rx in db.scalars(select(Reaction).where(Reaction.message_id == msg.id)):
                db.delete(rx)
        # The server can't see which upload a message points to (that's inside the ciphertext),
        # so the sender's browser names it. Only the sender's own upload to this recipient goes.
        if isinstance(attachment_id, str):
            att = db.get(Attachment, attachment_id[:36])
            if att is not None and att.uploader_id == user_id and att.recipient_id == msg.recipient_id:
                db.delete(att)
        db.commit()
        return msg.sender_id, msg.recipient_id


async def _handle_delete(ws: WebSocket, user: User, frame: dict) -> None:
    result = await run_in_threadpool(
        _delete_for_everyone, ws.app.state.sessionmaker, user.id, frame.get("id"), frame.get("attachment_id")
    )
    if result is None:
        await ws.send_text(json.dumps({"type": "error", "client_id": str(frame.get("client_id", ""))[:64], "error": "cannot delete"}))
        return
    sender, recipient = result
    payload = {"type": "deleted", "message_id": frame["id"], "sender_id": sender, "recipient_id": recipient}
    await ws.app.state.manager.send_to_user(recipient, payload)
    await ws.app.state.manager.send_to_user(sender, payload)


async def _send_error(ws: WebSocket, frame: dict, error: str) -> None:
    await ws.send_text(json.dumps({"type": "error", "client_id": str(frame.get("client_id", ""))[:64], "error": error}))


def _apply_edit(sessionmaker, user_id: str, body: EditIn):
    with sessionmaker() as db:
        msg = db.get(Message, body.id)
        if msg is None or msg.sender_id != user_id or msg.deleted_at is not None:
            return None
        msg.iv, msg.ciphertext, msg.edited_at = body.iv, body.ciphertext, utcnow()
        db.commit()
        return message_out(msg).model_dump(mode="json")


async def _handle_edit(ws: WebSocket, user: User, frame: dict) -> None:
    try:
        body = EditIn.model_validate(frame)
    except ValidationError:
        return await _send_error(ws, frame, "invalid edit")
    # Edits count towards the flood limit, so editing can't be used to spam.
    verdict = ws.app.state.ids.check_message(user.id, None)
    if not verdict.allowed:
        await ws.send_text(json.dumps({"type": "blocked", "client_id": body.client_id or "", "kind": verdict.kind,
                                       "reason": verdict.reason, "blocked_until": verdict.blocked_until}))
        return
    stored = await run_in_threadpool(_apply_edit, ws.app.state.sessionmaker, user.id, body)
    if stored is None:
        return await _send_error(ws, frame, "cannot edit")
    payload = {"type": "edited", "message": stored}
    await ws.app.state.manager.send_to_user(stored["recipient_id"], payload)
    await ws.app.state.manager.send_to_user(user.id, payload)


def _apply_reaction(sessionmaker, user_id: str, body: ReactIn):
    with sessionmaker() as db:
        msg = db.get(Message, body.message_id)
        if msg is None or msg.deleted_at is not None or user_id not in (msg.sender_id, msg.recipient_id):
            return None
        existing = db.get(Reaction, (msg.id, user_id))
        if body.remove:
            if existing is not None:
                db.delete(existing)
        else:
            if not body.iv or not body.ciphertext:
                return None
            if existing is None:
                db.add(Reaction(message_id=msg.id, user_id=user_id, iv=body.iv, ciphertext=body.ciphertext))
            else:
                existing.iv, existing.ciphertext, existing.created_at = body.iv, body.ciphertext, utcnow()
        db.commit()
        return msg.sender_id, msg.recipient_id


async def _handle_react(ws: WebSocket, user: User, frame: dict) -> None:
    try:
        body = ReactIn.model_validate(frame)
    except ValidationError:
        return await _send_error(ws, frame, "invalid reaction")
    verdict = ws.app.state.ids.check_message(user.id, None)
    if not verdict.allowed:
        return
    result = await run_in_threadpool(_apply_reaction, ws.app.state.sessionmaker, user.id, body)
    if result is None:
        return await _send_error(ws, frame, "cannot react")
    payload = {
        "type": "reaction", "message_id": body.message_id, "user_id": user.id,
        "iv": None if body.remove else body.iv, "ciphertext": None if body.remove else body.ciphertext,
    }
    for uid in set(result):
        await ws.app.state.manager.send_to_user(uid, payload)
