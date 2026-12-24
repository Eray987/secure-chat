from app.ids import IDSConfig, IntrusionDetector


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def make(**kw):
    clock = FakeClock()
    return IntrusionDetector(IDSConfig(**kw), clock=clock), clock


def test_flood_blocks():
    ids, clock = make(rate_limit_messages=3, rate_limit_window=5)
    for i in range(3):
        assert ids.check_message("u", f"t{i}").allowed
    v = ids.check_message("u", "t9")
    assert not v.allowed and v.kind == "flood" and v.new_block


def test_rate_window_slides():
    ids, clock = make(rate_limit_messages=3, rate_limit_window=5)
    for i in range(3):
        assert ids.check_message("u", f"t{i}").allowed
    clock.t += 6
    assert ids.check_message("u", "x").allowed


def test_block_escalates_and_expires():
    ids, clock = make(repeat_threshold=2, base_block_seconds=30)
    ids.check_message("u", "a")
    first = ids.check_message("u", "a")
    assert first.blocked_until == clock.t + 30
    clock.t += 31
    assert ids.check_message("u", "a").allowed
    second = ids.check_message("u", "a")
    assert second.blocked_until == clock.t + 60  # doubled


def test_users_are_independent():
    ids, _ = make(repeat_threshold=2)
    ids.check_message("u1", "a")
    assert not ids.check_message("u1", "a").allowed
    assert ids.check_message("u2", "a").allowed


def test_login_lock_and_reset():
    ids, clock = make(login_max_failures=2, login_lock_seconds=60)
    assert ids.record_login_failure("bob", "1.1.1.1") == 0
    assert ids.record_login_failure("bob", "1.1.1.1") > 0
    assert ids.login_locked_until("bob", "2.2.2.2") > 0
    clock.t += 61
    assert ids.login_locked_until("bob", "2.2.2.2") == 0


def test_block_keeps_original_reason():
    ids, clock = make(rate_limit_messages=2, rate_limit_window=5)
    ids.check_message("u", "a")
    ids.check_message("u", "b")
    first = ids.check_message("u", "c")
    assert first.kind == "flood"
    again = ids.check_message("u", "d")
    assert not again.allowed and again.kind == "flood" and not again.new_block
    assert again.reason == first.reason
    assert ids.active_blocks()[0]["kind"] == "flood"
