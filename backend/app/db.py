"""Database engine and session helpers."""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import Request
import logging

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Base(DeclarativeBase):
    pass


def make_engine(url: str) -> Engine:
    kwargs: dict = {"pool_pre_ping": True}
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
    return create_engine(url, **kwargs)


# Columns added after the first release. create_all() makes new tables but never alters
# existing ones, so a database created by an older version gets these added on startup.
_ADDED_COLUMNS = {
    "users": {"token_version": "INTEGER NOT NULL DEFAULT 0"},
    "messages": {"deleted_at": "TIMESTAMP WITH TIME ZONE", "edited_at": "TIMESTAMP WITH TIME ZONE"},
}


def migrate(engine: Engine) -> None:
    log = logging.getLogger("securechat")
    with engine.begin() as conn:
        # Inspect on the same connection: a second one would wait on the locks this one takes.
        insp = inspect(conn)
        for table, columns in _ADDED_COLUMNS.items():
            if not insp.has_table(table):
                continue
            existing = {c["name"] for c in insp.get_columns(table)}
            for name, ddl in columns.items():
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
                    log.info("migrated: added %s.%s", table, name)

    if engine.dialect.name == "postgresql":
        # Hosted Postgres such as Supabase also exposes tables through its own REST API.
        # Row-level security with no policies closes that door; this app connects as the
        # tables' owner, which RLS doesn't restrict. Best effort: never block startup.
        for table in Base.metadata.tables:
            try:
                with engine.begin() as conn:
                    conn.execute(text(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY'))
            except Exception as exc:  # noqa: BLE001
                log.warning("could not enable row-level security on %s: %s", table, exc)


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def get_db(request: Request) -> Iterator[Session]:
    session: Session = request.app.state.sessionmaker()
    try:
        yield session
    finally:
        session.close()
