"""Lets reviewers in from the internet, through Cloudflare Tunnel with Cloudflare Access in front.

Cloudflare signs people in and adds a signed token to every request. The app checks that token itself,
so a mistake in the Cloudflare settings cannot open the app to everybody. It is off until all three
settings are in the .env file:

  SHARE_HOST=review.example.com                 # the address reviewers open
  ACCESS_TEAM=yourteam.cloudflareaccess.com     # Zero Trust team domain
  ACCESS_AUD=...                                # Application Audience (AUD) Tag of the Access application
"""
from __future__ import annotations

import re

from . import hub

NAMES = ("SHARE_HOST", "ACCESS_TEAM", "ACCESS_AUD")
HOST_RE = re.compile(r"([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
HEADER = "cf-access-jwt-assertion"

# All that a reviewer may use. Everything else (drafting, export, Hugging Face) is for the owner only.
_EXACT = {("GET", "/"), ("GET", "/api/me"), ("GET", "/api/images"), ("GET", "/api/search"),
          ("POST", "/api/here")}
_UNDER = (("GET", "/static/"), ("GET", "/api/file/"), ("GET", "/api/annotation/"),
          ("PUT", "/api/annotation/"), ("POST", "/api/crops/"))


class SettingsError(ValueError):
    pass


class NotAllowed(Exception):
    pass


def reviewer_may(method: str, path: str) -> bool:
    return (method, path) in _EXACT or any(method == m and path.startswith(p) for m, p in _UNDER)


class Access:
    def __init__(self, host: str, team: str, aud: str, key_for=None):
        self.host = _bare(host)
        self.issuer = "https://" + _bare(team)
        self.aud = aud.strip()
        if not HOST_RE.fullmatch(self.host):
            raise SettingsError("SHARE_HOST must be an address such as review.example.com")
        if not re.fullmatch(r"https://[a-z0-9-]+\.cloudflareaccess\.com", self.issuer):
            raise SettingsError("ACCESS_TEAM must look like yourteam.cloudflareaccess.com")
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,}", self.aud):
            raise SettingsError("ACCESS_AUD must be the Application Audience (AUD) Tag of the Access application")
        if key_for is None:
            from jwt import PyJWKClient
            # Cloudflare changes its keys every few weeks; the client fetches new ones by itself
            client = PyJWKClient(self.issuer + "/cdn-cgi/access/certs", timeout=10,
                                 headers={"User-Agent": "hw-annotator"})
            key_for = lambda token: client.get_signing_key_from_jwt(token).key  # noqa: E731
        self._key_for = key_for

    def email(self, token: str | None) -> str:
        """The signed-in person's email. Raises NotAllowed if the token is not good."""
        import jwt
        if not token:
            raise NotAllowed("no Cloudflare Access sign-in on the request")
        try:
            claims = jwt.decode(token, self._key_for(token), algorithms=["RS256"], audience=self.aud,
                                issuer=self.issuer, options={"require": ["exp", "iat", "aud", "iss"]})
        except jwt.PyJWTError as e:
            raise NotAllowed(f"{type(e).__name__}: {e}")
        email = claims.get("email")
        if not isinstance(email, str) or "@" not in email:
            raise NotAllowed("the sign-in has no email")
        return email.strip().lower()


def from_settings() -> Access | None:
    """The sharing settings from .env, or None if sharing is not set up."""
    values = [hub.setting(n) for n in NAMES]
    if not any(values):
        return None
    missing = [n for n, v in zip(NAMES, values) if not v]
    if missing:
        raise SettingsError(f"Sharing needs {', '.join(missing)} in the .env file too")
    return Access(*values)


def _bare(address: str) -> str:
    return address.strip().lower().removeprefix("https://").rstrip("/")
