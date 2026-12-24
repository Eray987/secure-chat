import base64
import os

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.ids import IDSConfig
from app.main import create_app


def _url(u: str) -> str:
    from app.config import _normalize_db_url

    return _normalize_db_url(u)


def b64(n: int) -> str:
    return base64.b64encode(os.urandom(n)).decode()


@pytest.fixture
def app(tmp_path):
    # Set TEST_DATABASE_URL to run the suite against PostgreSQL instead of SQLite.
    pg_url = os.getenv("TEST_DATABASE_URL")
    if pg_url:
        from sqlalchemy import create_engine

        from app.config import _normalize_db_url
        from app.db import Base
        import app.models  # noqa: F401

        engine = create_engine(_normalize_db_url(pg_url))
        Base.metadata.drop_all(engine)
        engine.dispose()
    settings = Settings(
        env="test",
        database_url=_url(pg_url) if pg_url else f"sqlite:///{tmp_path / 'test.db'}",
        secret_key="test-secret-key-that-is-long-enough-for-hs256",
        static_dir=tmp_path / "no-frontend",
        admin_usernames=frozenset({"admin"}),
    )
    return create_app(settings, IDSConfig(login_max_failures=3))


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


def register(client, username: str, auth_key: str | None = None) -> dict:
    body = {
        "username": username,
        "auth_key": auth_key or b64(32),
        "public_key": {"kty": "EC", "crv": "P-256", "x": "x" * 43, "y": "y" * 43},
        "wrapped_private_key": {"iv": b64(12), "ct": b64(150)},
    }
    r = client.post("/api/auth/register", json=body)
    assert r.status_code == 201, r.text
    data = r.json()
    data["auth_key"] = body["auth_key"]
    return data


def auth_header(user: dict) -> dict:
    return {"Authorization": f"Bearer {user['token']}"}
