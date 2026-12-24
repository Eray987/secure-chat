"""Encrypted file storage.

The browser encrypts a file with a fresh AES-GCM key before uploading. That key, the IV,
the file name and its type go inside the end-to-end encrypted message that references the
upload, so this endpoint only ever handles ciphertext and learns nothing but its size.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import client_ip, get_current_user, record_event
from ..models import Attachment, User
from ..schemas import AttachmentOut

router = APIRouter(prefix="/api/attachments", tags=["attachments"])

GCM_TAG_BYTES = 16


@router.post("", response_model=AttachmentOut, status_code=status.HTTP_201_CREATED)
async def upload(
    request: Request,
    to: str = Query(max_length=36),
    me: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttachmentOut:
    settings = request.app.state.settings
    limit = settings.max_attachment_bytes + GCM_TAG_BYTES

    if to == me.id or db.get(User, to) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unknown recipient")

    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "File is too large")

    verdict = request.app.state.ids.check_upload(me.id)
    if not verdict.allowed:
        if verdict.new_block:
            record_event(db, "upload_flood", user_id=me.id, username=me.username, ip=client_ip(request),
                         detail=f"{verdict.reason}; paused {int(verdict.duration)}s")
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Too many uploads. Try again later.",
            headers={"Retry-After": str(int(verdict.duration) + 1)},
        )

    # Read with a hard cap, even if Content-Length was missing or wrong.
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "File is too large")
        chunks.append(chunk)
    if size <= GCM_TAG_BYTES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Empty upload")

    used = db.scalar(select(func.coalesce(func.sum(Attachment.size), 0)).where(Attachment.uploader_id == me.id)) or 0
    if used + size > settings.attachment_quota_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Your storage quota is full")

    att = Attachment(uploader_id=me.id, recipient_id=to, size=size, data=b"".join(chunks))
    db.add(att)
    db.commit()
    return AttachmentOut(id=att.id, size=att.size)


@router.get("/{attachment_id}")
def download(attachment_id: str, me: User = Depends(get_current_user), db: Session = Depends(get_db)) -> Response:
    att = db.scalar(
        select(Attachment).where(
            Attachment.id == attachment_id,
            or_(Attachment.uploader_id == me.id, Attachment.recipient_id == me.id),
        )
    )
    if att is None:  # same answer for "doesn't exist" and "not yours"
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Attachment not found")
    return Response(
        content=att.data,
        media_type="application/octet-stream",
        headers={"Cache-Control": "private, max-age=86400"},
    )
