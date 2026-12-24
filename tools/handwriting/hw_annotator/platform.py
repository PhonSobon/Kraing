"""Runs the tool inside Kraing: the web app forwards /handwriting/* here, and Kraing says who is asking.

The browser sends Kraing's sign-in cookie with every request. The tool does not read that cookie: it asks Kraing's
own /api/auth/me what the person may do, and remembers the answer for a few seconds.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
import urllib.error
import urllib.request

PREFIX = "/handwriting"
KEEP = 5  # seconds an answer is remembered; after that a sign-out or a new role counts


class PlatformDown(Exception):
    pass


class Platform:
    def __init__(self, url: str, ask=None):
        self.url = url.rstrip("/")
        self._ask = ask or self._fetch
        self._known: dict[str, tuple[float, dict | None]] = {}
        self._lock = threading.Lock()

    def _fetch(self, cookie: str) -> dict | None:
        req = urllib.request.Request(self.url + "/api/auth/me", headers={"Cookie": cookie})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return json.load(r).get("user")
        except (OSError, ValueError, urllib.error.URLError) as e:
            raise PlatformDown(str(e))

    def user(self, cookie: str) -> dict | None:
        """{"name", "manage"} of the signed-in person, or None if they may not use this tool."""
        if not cookie:
            return None
        key, now = hashlib.sha256(cookie.encode("utf-8", "replace")).hexdigest(), time.monotonic()
        with self._lock:
            at, user = self._known.get(key, (None, None))
        if at is not None and now - at < KEEP:
            return user
        me = self._ask(cookie)
        may = (me or {}).get("permissions", [])
        user = None
        if me and not me.get("must_change") and "handwriting.review" in may:
            user = {"name": me["username"], "manage": "handwriting.manage" in may}
        with self._lock:
            if len(self._known) > 500:
                self._known.clear()
            self._known[key] = (now, user)
        return user
