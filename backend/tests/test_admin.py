from app.models import SecurityEvent

from .conftest import auth_header, b64, register
from .test_api import send_frame, ws_login


def test_me_reports_admin_flag(client):
    admin, user = register(client, "admin"), register(client, "alice")
    assert client.get("/api/auth/me", headers=auth_header(admin)).json()["is_admin"] is True
    assert client.get("/api/auth/me", headers=auth_header(user)).json()["is_admin"] is False


def test_admin_endpoints_require_admin(client):
    user = register(client, "alice")
    assert client.get("/api/admin/overview").status_code == 401
    assert client.get("/api/admin/overview", headers=auth_header(user)).status_code == 403
    assert client.get("/api/admin/events", headers=auth_header(user)).status_code == 403


def test_failed_logins_and_lock_are_logged(client):
    admin = register(client, "admin")
    register(client, "alice")
    for _ in range(3):  # conftest sets login_max_failures=3
        client.post("/api/auth/login", json={"username": "alice", "auth_key": b64(32)})
    client.post("/api/auth/login", json={"username": "nobody", "auth_key": b64(32)})

    events = client.get("/api/admin/events", headers=auth_header(admin)).json()
    kinds = [e["kind"] for e in events]
    assert kinds.count("login_failed") == 4 and kinds.count("brute_force") == 1
    assert {e["detail"] for e in events if e["kind"] == "login_failed"} == {"wrong password", "unknown username"}
    assert events[0]["created_at"].endswith(("Z", "+00:00"))

    only = client.get("/api/admin/events?kind=brute_force", headers=auth_header(admin)).json()
    assert len(only) == 1 and "locked" in only[0]["detail"]

    ov = client.get("/api/admin/overview", headers=auth_header(admin)).json()
    assert ov["users"] == 2
    assert ov["events_24h"]["login_failed"] == 4
    assert ov["login_locks"] == [{"target": "alice", "type": "username", "locked_until": ov["login_locks"][0]["locked_until"]}]


def test_overview_shows_active_spam_block(client, app):
    admin, alice, bob = register(client, "admin"), register(client, "alice"), register(client, "bob")
    ctx, a = ws_login(client, alice)
    try:
        for i in range(5):
            a.send_json(send_frame(bob["user"]["id"], tag="same", cid=str(i)))
            a.receive_json()
        ov = client.get("/api/admin/overview", headers=auth_header(admin)).json()
        assert ov["online"] == 1 and ov["messages"] == 4
        assert ov["active_blocks"][0]["username"] == "alice"
        assert ov["active_blocks"][0]["kind"] == "repeat"
    finally:
        ctx.__exit__(None, None, None)
    with app.state.sessionmaker() as db:
        ev = db.query(SecurityEvent).filter_by(kind="repeat").one()
        assert "paused 30s" in ev.detail and ev.ip
