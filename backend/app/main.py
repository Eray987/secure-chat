"""FastAPI application factory."""

from __future__ import annotations

import logging
import mimetypes

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .config import Settings
from .db import Base, make_engine, make_sessionmaker, migrate
from .ids import IDSConfig, IntrusionDetector
from .realtime import ConnectionManager
from .realtime import router as ws_router
from .routers import admin, attachments, auth, messages, users

mimetypes.add_type("application/manifest+json", ".webmanifest")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
    "connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)


def create_app(settings: Settings | None = None, ids_config: IDSConfig | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    is_prod = settings.env == "production"
    app = FastAPI(
        title="Secure Chat",
        version="2.0.0",
        docs_url=None if is_prod else "/api/docs",
        redoc_url=None,
        openapi_url=None if is_prod else "/api/openapi.json",
    )

    engine = make_engine(settings.database_url)
    Base.metadata.create_all(engine)
    migrate(engine)
    app.state.settings = settings
    app.state.engine = engine
    app.state.sessionmaker = make_sessionmaker(engine)
    app.state.ids = IntrusionDetector(ids_config)
    app.state.manager = ConnectionManager()

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_methods=["GET", "POST"],
            allow_headers=["Authorization", "Content-Type"],
        )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        if is_prod:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        path = request.url.path
        if path.startswith("/assets/"):
            # Vite puts a content hash in every asset name, so these never change.
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        elif not path.startswith(("/api/", "/ws")):
            # index.html, sw.js and the manifest must be revalidated so deploys reach users.
            response.headers.setdefault("Cache-Control", "no-cache")
        return response

    @app.get("/api/health", tags=["meta"])
    def health():
        return {"status": "ok"}

    @app.get("/api/health/db", tags=["meta"])
    def health_db():
        # Touches the database. A scheduled GitHub Action calls this so a free
        # hosted Postgres (e.g. Supabase) never looks idle and gets paused.
        from sqlalchemy import func, select

        from .models import User

        with app.state.sessionmaker() as db:
            users = db.scalar(select(func.count()).select_from(User)) or 0
        return {"status": "ok", "database": "ok", "users": users}

    app.include_router(auth.router)
    app.include_router(users.router)
    app.include_router(messages.router)
    app.include_router(admin.router)
    app.include_router(attachments.router)
    app.include_router(ws_router)

    _mount_frontend(app, settings)
    return app


def _mount_frontend(app: FastAPI, settings: Settings) -> None:
    """Serve the built React app (frontend/dist) from the same origin, if present."""
    dist = settings.static_dir
    index = dist / "index.html"
    if not index.exists():
        return
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and dist.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(index)
