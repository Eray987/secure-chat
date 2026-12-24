import os

from app.ids import IDSConfig
from app.models import SecurityEvent

from .conftest import auth_header, register


def up(client, user, to, data: bytes):
    return client.post(
        f"/api/attachments?to={to}", content=data,
        headers={**auth_header(user), "Content-Type": "application/octet-stream"},
    )


def test_upload_and_download_by_both_parties_only(client):
    alice, bob, carol = register(client, "alice"), register(client, "bob"), register(client, "carol")
    blob = os.urandom(5000)
    r = up(client, alice, bob["user"]["id"], blob)
    assert r.status_code == 201 and r.json()["size"] == 5000
    att = r.json()["id"]

    for who in (alice, bob):
        got = client.get(f"/api/attachments/{att}", headers=auth_header(who))
        assert got.status_code == 200 and got.content == blob
        assert got.headers["content-type"] == "application/octet-stream"
    # A third user gets the same 404 as for a made-up id
    assert client.get(f"/api/attachments/{att}", headers=auth_header(carol)).status_code == 404
    assert client.get("/api/attachments/nope", headers=auth_header(carol)).status_code == 404
    assert client.get(f"/api/attachments/{att}").status_code == 401


def test_upload_validation(client):
    alice, bob = register(client, "alice"), register(client, "bob")
    assert up(client, alice, alice["user"]["id"], os.urandom(100)).status_code == 400  # to self
    assert up(client, alice, "missing", os.urandom(100)).status_code == 400
    assert up(client, alice, bob["user"]["id"], b"x" * 10).status_code == 400  # shorter than a GCM tag


def test_size_limit_and_quota(app, client):
    app.state.settings.max_attachment_bytes = 1000
    app.state.settings.attachment_quota_bytes = 2500
    alice, bob = register(client, "alice"), register(client, "bob")
    assert up(client, alice, bob["user"]["id"], os.urandom(2000)).status_code == 413
    assert up(client, alice, bob["user"]["id"], os.urandom(1000)).status_code == 201
    assert up(client, alice, bob["user"]["id"], os.urandom(1000)).status_code == 201
    r = up(client, alice, bob["user"]["id"], os.urandom(1000))
    assert r.status_code == 413 and "quota" in r.json()["detail"]


def test_upload_rate_limit_is_logged_once(app, client):
    app.state.ids.config = IDSConfig(upload_limit=2)
    alice, bob = register(client, "alice"), register(client, "bob")
    for _ in range(2):
        assert up(client, alice, bob["user"]["id"], os.urandom(100)).status_code == 201
    for _ in range(3):
        r = up(client, alice, bob["user"]["id"], os.urandom(100))
        assert r.status_code == 429 and int(r.headers["retry-after"]) > 0
    with app.state.sessionmaker() as db:
        assert db.query(SecurityEvent).filter_by(kind="upload_flood").count() == 1


def test_csp_allows_blob_images(client):
    assert "img-src 'self' data: blob:" in client.get("/api/health").headers["content-security-policy"]
