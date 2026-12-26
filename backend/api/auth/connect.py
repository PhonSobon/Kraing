"""Connecting a person's own AI (Claude Code, ChatGPT) to Kraing: OAuth 2.1 as the MCP specification asks for it.

    1. The app finds the addresses below at /.well-known/..., and registers itself (POST /oauth/register).
    2. It opens /allow in the browser. The person signs in to Kraing and clicks Allow.
    3. The app changes the code it got for tokens (POST /oauth/token) and sends one with every request to /mcp.

Kraing never sees the person's Claude or ChatGPT account, and the app never sees the Kraing password. The app may do
only what /mcp offers, with the permissions of the person. A token is not a sign-in: /api/ does not accept it.
Tokens are random and only their hashes are stored. A new password, a deactivated account or Disconnect ends them.
"""
import base64
import hashlib
import hmac
import re
import secrets
import threading
import time
from urllib.parse import urlencode, urlsplit

from flask import Blueprint, abort, current_app, jsonify, request
from itsdangerous import BadData, URLSafeSerializer
from sqlalchemy import delete, select

from ..core import db
from ..core.db import AiConnection, AiToken
from ..core.storage import now
from . import activity, guard, roles, users

bp = Blueprint("connect", __name__)

SCOPE = "handwriting"
CODE_SECONDS, ACCESS_SECONDS, REFRESH_SECONDS = 120, 3600, 30 * 86400
AGAIN_SECONDS = 60      # two windows of one app may renew with the same token at the same time; later it is a stolen one
HOSTS = {"chatgpt.com": "ChatGPT", "claude.ai": "Claude", "claude.com": "Claude"}     # apps on the web that may connect
LOCAL = {"localhost", "127.0.0.1", "::1"}                                            # programs on the person's computer
_lock = threading.Lock()


class OAuthError(Exception):
    def __init__(self, code, text, status=400):
        super().__init__(text)
        self.code, self.text, self.status = code, text, status


@bp.errorhandler(OAuthError)
def _refused(e):
    return jsonify(error=e.code, error_description=e.text), e.status


@bp.after_request
def _headers(response):
    response.headers["Cache-Control"] = "no-store"
    return response


def base():
    """The address the person or the app used, for example https://kraing.example.com (the web app passes it on)."""
    host = (request.headers.get("X-Forwarded-Host") or request.host).split(",")[0].strip().lower()
    proto = (request.headers.get("X-Forwarded-Proto") or request.scheme).split(",")[0].strip()
    if not re.fullmatch(r"[a-z0-9.-]+(:\d{1,5})?|\[::1\](:\d{1,5})?", host) or proto not in ("http", "https"):
        abort(400, "This address is not valid")
    return f"{proto}://{host}"


# ---------- what the apps read first ----------
@bp.get("/.well-known/oauth-protected-resource")
@bp.get("/.well-known/oauth-protected-resource/mcp")
def resource_metadata():
    b = base()
    return jsonify(resource=f"{b}/mcp", authorization_servers=[b], scopes_supported=[SCOPE],
                   bearer_methods_supported=["header"], resource_name="Kraing")


@bp.get("/.well-known/oauth-authorization-server")
def server_metadata():
    b = base()
    return jsonify(issuer=b, authorization_endpoint=f"{b}/allow", token_endpoint=f"{b}/oauth/token",
                   registration_endpoint=f"{b}/oauth/register", scopes_supported=[SCOPE],
                   response_types_supported=["code"], response_modes_supported=["query"],
                   grant_types_supported=["authorization_code", "refresh_token"],
                   token_endpoint_auth_methods_supported=["none"], code_challenge_methods_supported=["S256"],
                   authorization_response_iss_parameter_supported=True)


# ---------- the app registers ----------
def _signer():
    return URLSafeSerializer(current_app.config["SECRET_KEY"], salt="kraing-ai-app")


def _place(uri):
    """(kind, address without the port of a local program) of an address a code may be sent to, or None."""
    try:
        u = urlsplit(uri)
        port = u.port
    except (ValueError, TypeError, AttributeError):
        return None
    if u.username or u.password or u.fragment or re.search(r"[\s\\\x00-\x1f]", uri):
        return None
    if u.scheme == "http" and u.hostname in LOCAL:
        return "local", (u.path, u.query)                 # a local program may choose another port every time
    if u.scheme == "https" and u.hostname in HOSTS and port in (None, 443):
        return u.hostname, (u.path, u.query)
    return None


@bp.post("/oauth/register")
def register():
    """Nothing is stored: the client_id is the registration itself, signed."""
    data = request.get_json(force=True, silent=True)
    uris = data.get("redirect_uris") if isinstance(data, dict) else None
    if not isinstance(uris, list) or not 1 <= len(uris) <= 5 or not all(isinstance(u, str) and len(u) <= 300 for u in uris):
        raise OAuthError("invalid_redirect_uri", "Send 1 to 5 redirect_uris")
    if not all(_place(u) for u in uris):
        raise OAuthError("invalid_redirect_uri", "Only Claude, ChatGPT and programs on the person's own computer can connect")
    name = re.sub(r"[^\w .()-]", "", str(data.get("client_name") or ""))[:40].strip() or "AI app"
    return jsonify(client_id=_signer().dumps([name, uris]), client_id_issued_at=int(time.time()), client_name=name,
                   redirect_uris=uris, grant_types=["authorization_code", "refresh_token"], response_types=["code"],
                   token_endpoint_auth_method="none", scope=SCOPE), 201


def _client(client_id):
    try:
        return _signer().loads(client_id or "")
    except BadData:
        raise OAuthError("invalid_client", "This app is not registered here. Connect it again", 401)


# ---------- the person allows it (the page /allow of the web app) ----------
def _wanted(q):
    """Checks what the app asks for -> (app name, where the code goes: a host, or "local")."""
    get = lambda k: q.get(k) if isinstance(q.get(k), str) else ""
    name, uris = _client(get("client_id"))
    place = _place(get("redirect_uri"))
    if not place or place not in [_place(u) for u in uris]:
        raise OAuthError("invalid_redirect_uri", "The address of this app is not the one it registered")
    if get("response_type") != "code":
        raise OAuthError("unsupported_response_type", "Only response_type=code works here")
    if get("code_challenge_method") != "S256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", get("code_challenge")):
        raise OAuthError("invalid_request", "The app must use PKCE with S256")
    if get("resource").rstrip("/") not in ("", base(), base() + "/mcp"):
        raise OAuthError("invalid_target", "The app asks for another website")
    return HOSTS.get(place[0]) or name, place[0]


@bp.get("/api/connect/request")
def asked():
    app, place = _wanted(request.args)
    return jsonify(app=app, local=place == "local")


@bp.post("/api/connect/allow")
def allow():
    """{allow: true|false, ...the query of /allow} -> {to: the address of the app, with the code}"""
    if not request.is_json:             # a page of another website cannot send this type without asking first
        abort(415, "Send JSON")
    q = request.get_json()
    if not isinstance(q, dict):
        abort(400, "Send an object")
    app, _ = _wanted(q)
    user, back = guard.current_user(), {"iss": base()}
    if isinstance(q.get("state"), str):
        back["state"] = q["state"]
    if q.get("allow") is not True:
        back["error"] = "access_denied"
    elif not guard.can("handwriting.review"):
        abort(403, "Your role cannot use handwriting")
    else:
        code = secrets.token_urlsafe(32)
        with _lock:
            codes, t = current_app.extensions.setdefault("ai_codes", {}), time.time()
            for old in [k for k, c in codes.items() if c["until"] < t]:
                del codes[old]
            codes[_hash(code)] = {"until": t + CODE_SECONDS, "user": user["username"], "sv": user.get("sv", 1), "app": app,
                                  "client": q["client_id"], "uri": q["redirect_uri"], "challenge": q["code_challenge"]}
        back["code"] = code
    uri = q["redirect_uri"]
    return jsonify(to=uri + ("&" if urlsplit(uri).query else "?") + urlencode(back))


# ---------- tokens ----------
def _hash(token):
    return hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()


def _new_tokens(s, connection):
    t = int(time.time())
    s.execute(delete(AiToken).where(AiToken.until < t))
    out = {}
    for kind, seconds in (("access", ACCESS_SECONDS), ("refresh", REFRESH_SECONDS)):
        out[kind] = secrets.token_urlsafe(32)
        s.add(AiToken(hash=_hash(out[kind]), connection=connection, kind=kind, until=t + seconds))
    return jsonify(access_token=out["access"], refresh_token=out["refresh"], token_type="Bearer",
                   expires_in=ACCESS_SECONDS, scope=SCOPE)


def _person(c):
    """The active user of a connection, or None: a new password ends the connection, as it ends every sign-in."""
    try:
        user = users.get(c.username)
    except users.UserNotFound:
        return None
    good = user.get("active", True) and user.get("sv", 1) == c.sv and not user.get("must_change")
    return user if good and roles.has(user, "handwriting.review") else None


@bp.post("/oauth/token")
def token():
    f = request.form
    grant = f.get("grant_type")
    if grant == "authorization_code":
        _client(f.get("client_id"))
        with _lock:                                        # a code works once
            c = current_app.extensions.get("ai_codes", {}).pop(_hash(f.get("code", "")), None)
        proof = base64.urlsafe_b64encode(hashlib.sha256(f.get("code_verifier", "").encode("utf-8", "replace")).digest()).rstrip(b"=")
        if (not c or c["until"] < time.time() or c["client"] != f.get("client_id") or c["uri"] != f.get("redirect_uri")
                or not hmac.compare_digest(proof, c["challenge"].encode())):
            raise OAuthError("invalid_grant", "This sign-in is not valid any more. Connect again")
        row = AiConnection(id=secrets.token_hex(8), username=c["user"], app=c["app"], sv=c["sv"], client=_hash(c["client"]),
                           created=now(), last_used=now())
        if not (user := _person(row)):
            raise OAuthError("invalid_grant", "This account cannot connect an app")
        with db.transaction() as s:
            s.add(row)
            s.flush()
            answer = _new_tokens(s, row.id)
        activity.log(user, "ai.connect", c["app"])
        return answer
    if grant == "refresh_token":
        stolen = False
        with db.transaction() as s:
            t = db.locked(s, AiToken, _hash(f.get("refresh_token", "")))
            c = s.get(AiConnection, t.connection) if t and t.kind == "refresh" and t.until >= time.time() else None
            if c and c.client == _hash(f.get("client_id", "")) and _person(c):
                stolen = bool(t.used and time.time() - t.used > AGAIN_SECONDS)
                if not stolen:
                    t.used = t.used or int(time.time())
                    c.last_used = now()
                    return _new_tokens(s, c.id)
                s.delete(c)
        raise OAuthError("invalid_grant", "Connect the app to Kraing again")
    raise OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token")


@bp.get("/api/auth/app")
def app_user():
    """For the tools of Kraing: who stands behind the token of an AI app -> {user, app, id}. 401: nobody."""
    kind, _, value = request.headers.get("Authorization", "").partition(" ")
    if kind.lower() == "bearer" and value:
        with db.transaction() as s:
            t = s.get(AiToken, _hash(value.strip()))
            c = s.get(AiConnection, t.connection) if t and t.kind == "access" and t.until >= time.time() else None
            if c and (user := _person(c)):
                if c.last_used[:16] != now()[:16]:
                    c.last_used = now()
                return jsonify(user=guard.profile(user), app=c.app, id=c.id)
    return jsonify(error="Connect the app to Kraing again"), 401


# ---------- the person's own list ----------
@bp.get("/api/connect")
def mine():
    with db.transaction() as s:
        alive = select(AiToken.connection).where(AiToken.kind == "refresh", AiToken.until >= time.time())
        rows = list(s.scalars(select(AiConnection).where(AiConnection.username == guard.username(), AiConnection.id.in_(alive))
                              .order_by(AiConnection.created.desc())))
    sv = guard.current_user().get("sv", 1)
    return jsonify(connections=[{"id": c.id, "app": c.app, "created": c.created, "last_used": c.last_used}
                                for c in rows if c.sv == sv])


@bp.delete("/api/connect/<key>")
def disconnect(key):
    with db.transaction() as s:
        c = s.get(AiConnection, key)
        if not c or c.username != guard.username():
            abort(404, "This app is not connected")
        app = c.app
        s.delete(c)
    activity.log(guard.current_user(), "ai.disconnect", app)
    return jsonify(ok=True)
