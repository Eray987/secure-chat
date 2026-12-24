"""Application settings, read from environment variables."""

from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

log = logging.getLogger("securechat")

_DEFAULT_STATIC = Path(__file__).resolve().parents[2] / "frontend" / "dist"


def _normalize_db_url(url: str) -> str:
    # Render / Heroku hand out postgres:// URLs; SQLAlchemy needs a driver name.
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


@dataclass
class Settings:
    env: str = "development"
    database_url: str = "sqlite:///./securechat.db"
    secret_key: str = ""
    token_ttl_minutes: int = 720
    cors_origins: list[str] = field(default_factory=list)
    static_dir: Path = _DEFAULT_STATIC
    # Usernames allowed to open the security dashboard. Register the account first,
    # then add it here, so nobody else can claim the name.
    admin_usernames: frozenset[str] = frozenset()
    max_attachment_bytes: int = 8 * 1024 * 1024
    attachment_quota_bytes: int = 100 * 1024 * 1024  # per user; keeps a free database from filling up

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.getenv("APP_ENV", "development").strip().lower()
        secret = os.getenv("SECRET_KEY", "").strip()
        if not secret:
            if env == "production":
                raise RuntimeError("SECRET_KEY must be set in production")
            secret = secrets.token_urlsafe(48)
            log.warning("SECRET_KEY not set; using a random key (sessions reset on restart)")
        origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]
        return cls(
            env=env,
            database_url=_normalize_db_url(os.getenv("DATABASE_URL", "sqlite:///./securechat.db")),
            secret_key=secret,
            token_ttl_minutes=int(os.getenv("TOKEN_TTL_MINUTES", "720")),
            cors_origins=origins,
            static_dir=Path(os.getenv("STATIC_DIR", str(_DEFAULT_STATIC))),
            max_attachment_bytes=int(os.getenv("MAX_ATTACHMENT_BYTES", str(8 * 1024 * 1024))),
            attachment_quota_bytes=int(os.getenv("ATTACHMENT_QUOTA_BYTES", str(100 * 1024 * 1024))),
            admin_usernames=frozenset(
                u.strip().lower() for u in os.getenv("ADMIN_USERNAMES", "").split(",") if u.strip()
            ),
        )
