import os

import pytest
from starlette.websockets import WebSocketDisconnect

from app.models import SecurityEvent

from .conftest import auth_header, b64, register
from .test_api import send_frame, ws_login


def change(client, user, current, new=None, wrapped=None):
    return client.post("/api/auth/password", headers=auth_header(user), json={
        "current_auth_key": current, "new_auth_key": new or b64(32),
        "wrapped_private_key": wrapped or {"iv": b64(12), "ct": b64(150)},
    })


def test_change_password_rewraps_key_and_signs_out_other_devices(client):
    alice = register(client, "alice")
    other_device = client.post("/api/auth/login", json={"username": "alice", "auth_key": alice["auth_key"]}).json()

    assert client.get("/api/auth/key", headers=auth_header(alice)).json()["wrapped_private_key"] == alice["wrapped_private_key"]

    new_key, new_wrapped = b64(32), {"iv": b64(12), "ct": b64(150)}
    r = change(client, alice, alice["auth_key"], new_key, new_wrapped)
    assert r.status_code == 200
    fresh = r.json()
    assert fresh["wrapped_private_key"] == new_wrapped and fresh["public_key"] == alice["public_key"]

    # Old tokens (this device's and the other device's) stop working; the new one works
    assert client.get("/api/auth/me", headers=auth_header(alice)).status_code == 401
    assert client.get("/api/auth/me", headers=auth_header(other_device)).status_code == 401
    assert client.get("/api/auth/me", headers=auth_header(fresh)).status_code == 200

    # Old password no longer logs in, the new one does and returns the re-wrapped key
    assert client.post("/api/auth/login", json={"username": "alice", "auth_key": alice["auth_key"]}).status_code == 401
    login = client.post("/api/auth/login", json={"username": "alice", "auth_key": new_key})
    assert login.status_code == 200 and login.json()["wrapped_private_key"] == new_wrapped


def test_old_token_is_refused_by_websocket_after_password_change(client):
    alice = register(client, "alice")
    fresh = change(client, alice, alice["auth_key"]).json()
    with client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "auth", "token": alice["token"]})
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4401
    ctx, sock = ws_login(client, fresh)
    ctx.__exit__(None, None, None)


def test_wrong_current_password_is_refused_and_rate_limited(client, app):
    alice = register(client, "alice")
    for _ in range(3):  # conftest: lock after 3 failures
        assert change(client, alice, b64(32)).status_code == 401
    assert change(client, alice, alice["auth_key"]).status_code == 429
    with app.state.sessionmaker() as db:
        assert db.query(SecurityEvent).filter_by(kind="brute_force").count() == 1


def test_delete_account_removes_everything_and_tells_partners(client, app):
    alice, bob, carol = register(client, "alice"), register(client, "bob"), register(client, "carol")
    att = client.post(f"/api/attachments?to={bob['user']['id']}", content=os.urandom(100),
                      headers={**auth_header(alice), "Content-Type": "application/octet-stream"}).json()["id"]
    a_ctx, a = ws_login(client, alice)
    b_ctx, b = ws_login(client, bob)
    try:
        a.send_json(send_frame(bob["user"]["id"], cid="1"))
        msg_id = b.receive_json()["message"]["id"]
        a.receive_json()
        b.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": b64(20)})
        a.receive_json(); b.receive_json()

        assert client.post("/api/auth/delete", headers=auth_header(alice), json={"auth_key": b64(32)}).status_code == 401
        assert client.post("/api/auth/delete", headers=auth_header(alice), json={"auth_key": alice["auth_key"]}).status_code == 204
        assert b.receive_json() == {"type": "account_deleted", "user_id": alice["user"]["id"]}
    finally:
        a_ctx.__exit__(None, None, None)
        b_ctx.__exit__(None, None, None)

    assert client.get("/api/auth/me", headers=auth_header(alice)).status_code == 401
    assert client.get("/api/conversations", headers=auth_header(bob)).json() == []
    assert client.get(f"/api/attachments/{att}", headers=auth_header(bob)).status_code == 404
    assert client.post("/api/auth/login", json={"username": "alice", "auth_key": alice["auth_key"]}).status_code == 401
    with app.state.sessionmaker() as db:
        ev = db.query(SecurityEvent).filter_by(kind="login_failed", detail="wrong password (settings)").one()
        assert ev.user_id is None and ev.username == "(deleted account)"
    register(client, "alice")  # the name is free again
    assert client.get("/api/conversations", headers=auth_header(carol)).status_code == 200
