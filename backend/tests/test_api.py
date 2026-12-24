import pytest
from starlette.websockets import WebSocketDisconnect

from app.models import SecurityEvent

from .conftest import auth_header, b64, register


def ws_login(client, user):
    ws = client.websocket_connect("/ws")
    sock = ws.__enter__()
    sock.send_json({"type": "auth", "token": user["token"]})
    assert sock.receive_json()["type"] == "ready"
    return ws, sock


def send_frame(to: str, tag: str | None = None, cid: str = "c1") -> dict:
    return {"type": "send", "to": to, "iv": b64(12), "ciphertext": b64(40), "repeat_tag": tag, "client_id": cid}


def test_register_and_login(client):
    alice = register(client, "Alice")
    assert alice["user"]["username"] == "alice"  # usernames are case-insensitive
    assert alice["wrapped_private_key"]["iv"]

    r = client.post("/api/auth/login", json={"username": "ALICE", "auth_key": alice["auth_key"]})
    assert r.status_code == 200
    assert r.json()["user"]["id"] == alice["user"]["id"]

    assert client.get("/api/auth/me", headers=auth_header(r.json())).json()["username"] == "alice"


def test_duplicate_username_rejected(client):
    register(client, "bob")
    r = client.post("/api/auth/register", json={
        "username": "bob", "auth_key": b64(32),
        "public_key": {"kty": "EC", "crv": "P-256", "x": "a", "y": "b"},
        "wrapped_private_key": {"iv": b64(12), "ct": b64(64)},
    })
    assert r.status_code == 409


@pytest.mark.parametrize("bad", [
    {"username": "ab"},
    {"username": "has space"},
    {"auth_key": "not base64!"},
    {"public_key": {"kty": "RSA", "crv": "P-256", "x": "a", "y": "b"}},
])
def test_register_validation(client, bad):
    body = {
        "username": "valid_name", "auth_key": b64(32),
        "public_key": {"kty": "EC", "crv": "P-256", "x": "a", "y": "b"},
        "wrapped_private_key": {"iv": b64(12), "ct": b64(64)},
    } | bad
    assert client.post("/api/auth/register", json=body).status_code == 422


def test_requires_auth(client):
    assert client.get("/api/conversations").status_code == 401
    assert client.get("/api/conversations", headers={"Authorization": "Bearer forged"}).status_code == 401


def test_brute_force_lockout(client, app):
    alice = register(client, "alice")
    for _ in range(3):
        r = client.post("/api/auth/login", json={"username": "alice", "auth_key": b64(32)})
        assert r.status_code == 401
    # Locked now, even with the right key
    r = client.post("/api/auth/login", json={"username": "alice", "auth_key": alice["auth_key"]})
    assert r.status_code == 429
    with app.state.sessionmaker() as db:
        assert db.query(SecurityEvent).filter_by(kind="brute_force").count() == 1


def test_unknown_user_same_error(client):
    r = client.post("/api/auth/login", json={"username": "ghost", "auth_key": b64(32)})
    assert r.status_code == 401
    assert r.json()["detail"] == "Username or password is incorrect"


def test_search(client):
    alice = register(client, "alice")
    register(client, "albert")
    register(client, "bob")
    names = [u["username"] for u in client.get("/api/users/search?q=al", headers=auth_header(alice)).json()]
    assert names == ["albert"]  # self excluded


def test_websocket_rejects_bad_token(client):
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": "nope"})
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4401


def test_message_flow_only_reaches_sender_and_recipient(client):
    alice, bob, carol = register(client, "alice"), register(client, "bob"), register(client, "carol")
    a_ctx, a = ws_login(client, alice)
    b_ctx, b = ws_login(client, bob)
    c_ctx, c = ws_login(client, carol)
    try:
        a.send_json(send_frame(bob["user"]["id"], cid="m1"))
        got_b = b.receive_json()
        assert got_b["type"] == "message" and got_b["message"]["sender_id"] == alice["user"]["id"]
        echo = a.receive_json()
        assert echo["client_id"] == "m1"

        # Carol must not have received anything (ping first, so we'd see a queued message before the pong)
        c.send_json({"type": "ping"})
        assert c.receive_json()["type"] == "pong"
    finally:
        for ctx in (a_ctx, b_ctx, c_ctx):
            ctx.__exit__(None, None, None)

    convs = client.get("/api/conversations", headers=auth_header(bob)).json()
    assert len(convs) == 1 and convs[0]["unread"] == 1 and convs[0]["peer"]["username"] == "alice"

    hist = client.get(f"/api/messages/{alice['user']['id']}", headers=auth_header(bob)).json()
    assert len(hist) == 1 and "ciphertext" in hist[0]

    assert client.post(f"/api/messages/{alice['user']['id']}/read", headers=auth_header(bob)).status_code == 204
    assert client.get("/api/conversations", headers=auth_header(bob)).json()[0]["unread"] == 0
    assert client.get("/api/conversations", headers=auth_header(carol)).json() == []


def test_repeat_spam_blocks_sender(client, app):
    alice, bob = register(client, "alice"), register(client, "bob")
    ctx, a = ws_login(client, alice)
    try:
        for i in range(4):
            a.send_json(send_frame(bob["user"]["id"], tag="same-tag", cid=str(i)))
            assert a.receive_json()["type"] == "message"
        a.send_json(send_frame(bob["user"]["id"], tag="same-tag", cid="5"))
        blocked = a.receive_json()
        assert blocked["type"] == "blocked" and blocked["kind"] == "repeat"
        # Still blocked for a different message, and the original reason is kept
        a.send_json(send_frame(bob["user"]["id"], tag="other", cid="6"))
        still = a.receive_json()
        assert still["type"] == "blocked" and still["kind"] == "repeat"
        assert still["reason"] == "Same message sent repeatedly"
    finally:
        ctx.__exit__(None, None, None)
    with app.state.sessionmaker() as db:
        assert db.query(SecurityEvent).filter_by(kind="repeat").count() == 1


def test_security_headers(client):
    r = client.get("/api/health")
    assert "default-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-content-type-options"] == "nosniff"


def test_db_health(client):
    register(client, "alice")
    assert client.get("/api/health/db").json() == {"status": "ok", "database": "ok", "users": 1}


def test_serves_pwa_files_with_right_headers(tmp_path):
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>x</title>")
    (dist / "manifest.webmanifest").write_text("{}")
    (dist / "sw.js").write_text("self.addEventListener('fetch', () => {})")
    (dist / "assets" / "app-abc123.js").write_text("console.log(1)")
    app = create_app(Settings(env="test", database_url=f"sqlite:///{tmp_path / 'x.db'}", secret_key="k" * 40, static_dir=dist))
    with TestClient(app) as c:
        man = c.get("/manifest.webmanifest")
        assert man.headers["content-type"].startswith("application/manifest+json")
        sw = c.get("/sw.js")
        assert "javascript" in sw.headers["content-type"] and sw.headers["cache-control"] == "no-cache"
        assert "immutable" in c.get("/assets/app-abc123.js").headers["cache-control"]
        assert c.get("/some/deep/link").text.startswith("<!doctype html>")
        assert "cache-control" not in {k.lower() for k in c.get("/api/health").headers}
