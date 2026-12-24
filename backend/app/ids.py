"""Intrusion detection: message flooding, repeated-message spam, login brute force.

Everything is keyed by the authenticated user id (not a self-chosen nickname),
so changing your display name cannot reset a block.

State is in memory, which is fine for a single server process. Running several
instances would need a shared store such as Redis.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass, field


@dataclass
class IDSConfig:
    rate_limit_messages: int = 10
    rate_limit_window: float = 5.0
    repeat_threshold: int = 5
    base_block_seconds: float = 30.0
    max_block_seconds: float = 15 * 60.0
    block_level_reset: float = 24 * 3600.0
    login_max_failures: int = 5
    login_window: float = 15 * 60.0
    login_lock_seconds: float = 5 * 60.0
    login_max_failures_per_ip: int = 30
    upload_limit: int = 30
    upload_window: float = 10 * 60.0


@dataclass
class Verdict:
    allowed: bool
    kind: str = ""  # "flood" | "repeat" | "blocked"
    reason: str = ""
    blocked_until: float = 0.0
    new_block: bool = False  # True when this call created the block (log it once)
    duration: float = 0.0
    level: int = 0


@dataclass
class _UserState:
    times: deque = field(default_factory=deque)
    last_tag: str = ""
    repeat_count: int = 0
    blocked_until: float = 0.0
    block_kind: str = ""
    block_reason: str = ""
    block_level: int = 0
    last_block_at: float = 0.0


class IntrusionDetector:
    def __init__(self, config: IDSConfig | None = None, clock=time.time):
        self.config = config or IDSConfig()
        self._clock = clock
        self._lock = threading.Lock()
        self._users: dict[str, _UserState] = {}
        self._login_fail: dict[str, deque] = {}
        self._login_locked: dict[str, float] = {}
        self._uploads: dict[str, deque] = {}
        self._upload_logged: dict[str, float] = {}

    # ---------- messages ----------

    def check_message(self, user_id: str, repeat_tag: str | None) -> Verdict:
        cfg = self.config
        now = self._clock()
        with self._lock:
            st = self._users.setdefault(user_id, _UserState())

            if now < st.blocked_until:
                # Keep reporting why the block started, not a generic "you are blocked".
                return Verdict(False, st.block_kind, st.block_reason, st.blocked_until)

            st.times.append(now)
            while st.times and now - st.times[0] > cfg.rate_limit_window:
                st.times.popleft()
            if len(st.times) > cfg.rate_limit_messages:
                return self._block(st, now, "flood", "Sending messages too quickly")

            if repeat_tag:
                if repeat_tag == st.last_tag:
                    st.repeat_count += 1
                else:
                    st.last_tag, st.repeat_count = repeat_tag, 1
                if st.repeat_count >= cfg.repeat_threshold:
                    st.repeat_count = 0
                    return self._block(st, now, "repeat", "Same message sent repeatedly")

            return Verdict(True)

    def _block(self, st: _UserState, now: float, kind: str, reason: str) -> Verdict:
        cfg = self.config
        if now - st.last_block_at > cfg.block_level_reset:
            st.block_level = 0
        st.block_level += 1
        duration = min(cfg.base_block_seconds * 2 ** (st.block_level - 1), cfg.max_block_seconds)
        st.blocked_until = now + duration
        st.block_kind, st.block_reason = kind, reason
        st.last_block_at = now
        st.times.clear()
        return Verdict(False, kind, reason, st.blocked_until, new_block=True, duration=duration, level=st.block_level)

    def blocked_until(self, user_id: str) -> float:
        with self._lock:
            st = self._users.get(user_id)
            return st.blocked_until if st and st.blocked_until > self._clock() else 0.0

    def active_blocks(self) -> list[dict]:
        """Users blocked right now, for the admin view."""
        now = self._clock()
        with self._lock:
            return [
                {"user_id": uid, "kind": st.block_kind, "reason": st.block_reason,
                 "blocked_until": st.blocked_until, "level": st.block_level}
                for uid, st in self._users.items() if st.blocked_until > now
            ]

    def active_login_locks(self) -> list[dict]:
        now = self._clock()
        with self._lock:
            return [
                {"target": key.split(":", 1)[1], "type": "username" if key.startswith("u:") else "ip", "locked_until": until}
                for key, until in self._login_locked.items() if until > now
            ]

    # ---------- uploads ----------

    def check_upload(self, user_id: str) -> Verdict:
        """Sliding-window cap on uploads. new_block is True once per window, so it's logged once."""
        cfg = self.config
        now = self._clock()
        with self._lock:
            q = self._uploads.setdefault(user_id, deque())
            while q and now - q[0] > cfg.upload_window:
                q.popleft()
            if len(q) >= cfg.upload_limit:
                retry = q[0] + cfg.upload_window
                first = now - self._upload_logged.get(user_id, 0.0) > cfg.upload_window
                if first:
                    self._upload_logged[user_id] = now
                return Verdict(False, "upload_flood", "Too many uploads", retry, new_block=first, duration=retry - now)
            q.append(now)
            return Verdict(True)

    # ---------- login brute force ----------

    def login_locked_until(self, username: str, ip: str) -> float:
        now = self._clock()
        with self._lock:
            until = max(self._login_locked.get(f"u:{username}", 0.0), self._login_locked.get(f"ip:{ip}", 0.0))
            return until if until > now else 0.0

    def record_login_failure(self, username: str, ip: str) -> float:
        """Record a failed login. Returns lock-until timestamp if this failure triggered a lock."""
        cfg = self.config
        now = self._clock()
        triggered = 0.0
        with self._lock:
            for key, limit in ((f"u:{username}", cfg.login_max_failures), (f"ip:{ip}", cfg.login_max_failures_per_ip)):
                q = self._login_fail.setdefault(key, deque())
                q.append(now)
                while q and now - q[0] > cfg.login_window:
                    q.popleft()
                if len(q) >= limit:
                    self._login_locked[key] = now + cfg.login_lock_seconds
                    q.clear()
                    triggered = max(triggered, now + cfg.login_lock_seconds)
        return triggered

    def record_login_success(self, username: str) -> None:
        with self._lock:
            self._login_fail.pop(f"u:{username}", None)
