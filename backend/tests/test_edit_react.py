from .conftest import auth_header, b64, register
from .test_api import send_frame, ws_login


def _setup(client):
    alice, bob = register(client, "alice"), register(client, "bob")
    a_ctx, a = ws_login(client, alice)
    b_ctx, b = ws_login(client, bob)
    a.send_json(send_frame(bob["user"]["id"], cid="m"))
    msg_id = b.receive_json()["message"]["id"]
    a.receive_json()
    return alice, bob, (a_ctx, a), (b_ctx, b), msg_id


def _close(*ctxs):
    for ctx, _ in ctxs:
        ctx.__exit__(None, None, None)


def test_sender_can_edit_and_both_sides_are_told(client):
    alice, bob, A, B, msg_id = _setup(client)
    a, b = A[1], B[1]
    try:
        b.send_json({"type": "edit", "id": msg_id, "iv": b64(12), "ciphertext": b64(40)})
        assert b.receive_json() == {"type": "error", "client_id": "", "error": "cannot edit"}

        new_ct = b64(48)
        a.send_json({"type": "edit", "id": msg_id, "iv": b64(12), "ciphertext": new_ct})
        for sock in (a, b):
            ev = sock.receive_json()
            assert ev["type"] == "edited" and ev["message"]["ciphertext"] == new_ct and ev["message"]["edited_at"]
    finally:
        _close(A, B)
    hist = client.get(f"/api/messages/{alice['user']['id']}", headers=auth_header(bob)).json()
    assert hist[0]["ciphertext"] == new_ct and hist[0]["edited_at"]


def test_reactions_are_encrypted_one_per_user_and_removable(client):
    alice, bob, A, B, msg_id = _setup(client)
    a, b = A[1], B[1]
    try:
        ct1 = b64(20)
        b.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": ct1})
        for sock in (a, b):
            ev = sock.receive_json()
            assert ev["type"] == "reaction" and ev["user_id"] == bob["user"]["id"] and ev["ciphertext"] == ct1

        ct2 = b64(20)  # changing the reaction replaces it
        b.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": ct2})
        a.receive_json(); b.receive_json()
        a.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": b64(20)})
        a.receive_json(); b.receive_json()

        hist = client.get(f"/api/messages/{bob['user']['id']}", headers=auth_header(alice)).json()
        rx = {r["user_id"]: r["ciphertext"] for r in hist[0]["reactions"]}
        assert len(rx) == 2 and rx[bob["user"]["id"]] == ct2

        b.send_json({"type": "react", "message_id": msg_id, "remove": True})
        ev = a.receive_json(); b.receive_json()
        assert ev["ciphertext"] is None
        hist = client.get(f"/api/messages/{bob['user']['id']}", headers=auth_header(alice)).json()
        assert [r["user_id"] for r in hist[0]["reactions"]] == [alice["user"]["id"]]

        # Too long to be an emoji
        b.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": b64(200)})
        assert b.receive_json()["error"] == "invalid reaction"
    finally:
        _close(A, B)


def test_outsider_cannot_react_and_delete_clears_reactions(client):
    alice, bob, A, B, msg_id = _setup(client)
    a, b = A[1], B[1]
    carol = register(client, "carol")
    c_ctx, c = ws_login(client, carol)
    try:
        c.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": b64(20)})
        assert c.receive_json()["error"] == "cannot react"

        b.send_json({"type": "react", "message_id": msg_id, "iv": b64(12), "ciphertext": b64(20)})
        a.receive_json(); b.receive_json()
        a.send_json({"type": "delete", "id": msg_id})
        a.receive_json(); b.receive_json()
        a.send_json({"type": "edit", "id": msg_id, "iv": b64(12), "ciphertext": b64(40)})
        assert a.receive_json()["error"] == "cannot edit"  # deleted messages can't be edited
    finally:
        _close(A, B, (c_ctx, c))
    hist = client.get(f"/api/messages/{alice['user']['id']}", headers=auth_header(bob)).json()
    assert hist[0]["deleted"] and hist[0]["reactions"] == []
