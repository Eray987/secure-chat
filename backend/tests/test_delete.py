import os

from sqlalchemy import create_engine, inspect, text

from app.db import migrate

from .conftest import auth_header, b64, register
from .test_api import send_frame, ws_login


def _send(sock, to, cid):
    sock.send_json(send_frame(to, cid=cid))


def test_delete_for_everyone_wipes_ciphertext_and_notifies_both(client):
    alice, bob = register(client, "alice"), register(client, "bob")
    a_ctx, a = ws_login(client, alice)
    b_ctx, b = ws_login(client, bob)
    try:
        _send(a, bob["user"]["id"], "m1")
        msg_id = b.receive_json()["message"]["id"]
        a.receive_json()

        # Bob can't delete Alice's message for everyone
        b.send_json({"type": "delete", "id": msg_id})
        assert b.receive_json()["type"] == "error"

        a.send_json({"type": "delete", "id": msg_id})
        for sock in (a, b):
            ev = sock.receive_json()
            assert ev == {"type": "deleted", "message_id": msg_id, "sender_id": alice["user"]["id"], "recipient_id": bob["user"]["id"]}
    finally:
        a_ctx.__exit__(None, None, None)
        b_ctx.__exit__(None, None, None)

    hist = client.get(f"/api/messages/{alice['user']['id']}", headers=auth_header(bob)).json()
    assert hist[0]["deleted"] is True and hist[0]["ciphertext"] == "" and hist[0]["iv"] == ""
    # A deleted message doesn't count as unread
    assert client.get("/api/conversations", headers=auth_header(bob)).json()[0]["unread"] == 0


def test_delete_for_everyone_removes_the_attachment(client):
    alice, bob = register(client, "alice"), register(client, "bob")
    att = client.post(f"/api/attachments?to={bob['user']['id']}", content=os.urandom(200),
                      headers={**auth_header(alice), "Content-Type": "application/octet-stream"}).json()["id"]
    ctx, a = ws_login(client, alice)
    try:
        _send(a, bob["user"]["id"], "f1")
        msg_id = a.receive_json()["message"]["id"]
        a.send_json({"type": "delete", "id": msg_id, "attachment_id": att})
        assert a.receive_json()["type"] == "deleted"
    finally:
        ctx.__exit__(None, None, None)
    assert client.get(f"/api/attachments/{att}", headers=auth_header(bob)).status_code == 404


def test_delete_for_me_hides_only_for_that_user(client):
    alice, bob, carol = register(client, "alice"), register(client, "bob"), register(client, "carol")
    ctx, a = ws_login(client, alice)
    try:
        _send(a, bob["user"]["id"], "1")
        first = a.receive_json()["message"]["id"]
        _send(a, bob["user"]["id"], "2")
        second = a.receive_json()["message"]["id"]
    finally:
        ctx.__exit__(None, None, None)

    assert client.post(f"/api/messages/{second}/hide", headers=auth_header(carol)).status_code == 404
    assert client.post(f"/api/messages/{second}/hide", headers=auth_header(bob)).status_code == 204
    assert client.post(f"/api/messages/{second}/hide", headers=auth_header(bob)).status_code == 204  # idempotent

    bob_hist = client.get(f"/api/messages/{alice['user']['id']}", headers=auth_header(bob)).json()
    alice_hist = client.get(f"/api/messages/{bob['user']['id']}", headers=auth_header(alice)).json()
    assert [m["id"] for m in bob_hist] == [first]
    assert [m["id"] for m in alice_hist] == [first, second]
    # Bob's conversation preview falls back to the newest message he can still see
    conv = client.get("/api/conversations", headers=auth_header(bob)).json()[0]
    assert conv["last_message"]["id"] == first and conv["unread"] == 1


def test_migration_adds_column_to_an_old_database(tmp_path):
    url = f"sqlite:///{tmp_path / 'old.db'}"
    engine = create_engine(url)
    with engine.begin() as c:  # the messages table as the first release created it
        c.execute(text("CREATE TABLE messages (id INTEGER PRIMARY KEY, sender_id VARCHAR(36), recipient_id VARCHAR(36), "
                       "iv VARCHAR(32), ciphertext TEXT, created_at TIMESTAMP, read_at TIMESTAMP)"))
        c.execute(text("CREATE TABLE users (id VARCHAR(36) PRIMARY KEY, username VARCHAR(32), auth_hash VARCHAR(255), "
                       "public_key TEXT, wrapped_private_key TEXT, created_at TIMESTAMP)"))
        c.execute(text("INSERT INTO users (id, username) VALUES ('u1', 'old')"))
    migrate(engine)
    migrate(engine)  # running twice is harmless
    cols = {c["name"] for c in inspect(engine).get_columns("messages")}
    assert {"deleted_at", "edited_at"} <= cols
    with engine.connect() as c:  # existing users get token_version 0, so their sessions stay valid
        assert c.execute(text("SELECT token_version FROM users WHERE id = 'u1'")).scalar() == 0
