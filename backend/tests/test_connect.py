"""A person's own AI app connects to Kraing (api/auth/connect.py)."""
import base64
import hashlib
from urllib.parse import parse_qs, urlsplit

import pytest

from api.auth import connect
from conftest import ADMIN, login

WEB = {"X-Forwarded-Host": "kraing.example", "X-Forwarded-Proto": "https"}
LOCAL, GPT = "http://localhost:5123/callback", "https://chatgpt.com/connector_platform_oauth_redirect"
VERIFIER = "v" * 50
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()


def register(c, uri=LOCAL, name="Claude Code (kraing)"):
    return c.post("/oauth/register", json={"client_name": name, "redirect_uris": [uri]}, headers=WEB)


def ask(c, uri=LOCAL, **kw):
    return {"client_id": register(c, uri).json["client_id"], "redirect_uri": uri, "response_type": "code", "state": "s 1",
            "code_challenge": CHALLENGE, "code_challenge_method": "S256", "resource": "https://kraing.example/mcp", **kw}


def code_for(c, q):
    r = c.post("/api/connect/allow", json={**q, "allow": True}, headers=WEB)
    assert r.status_code == 200, r.json
    return parse_qs(urlsplit(r.json["to"]).query)["code"][0]


def change(c, q, code, **kw):
    return c.post("/oauth/token", data={"grant_type": "authorization_code", "code": code, "client_id": q["client_id"],
                                        "redirect_uri": q["redirect_uri"], "code_verifier": VERIFIER, **kw}, headers=WEB)


def renew(c, q, token):
    return c.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": token, "client_id": q["client_id"]}, headers=WEB)


def who(c, token):
    return c.get("/api/auth/app", headers={"Authorization": f"Bearer {token}"})


@pytest.fixture
def joined(client, anon):
    q = ask(client)
    return q, change(anon, q, code_for(client, q)).json


def test_apps_find_the_addresses(anon):
    r = anon.get("/.well-known/oauth-protected-resource/mcp", headers=WEB).json
    assert r["resource"] == "https://kraing.example/mcp" and r["authorization_servers"] == ["https://kraing.example"]
    m = anon.get("/.well-known/oauth-authorization-server", headers=WEB).json
    assert m["issuer"] == "https://kraing.example" and m["code_challenge_methods_supported"] == ["S256"]
    assert m["authorization_endpoint"] == "https://kraing.example/allow"
    assert anon.get("/.well-known/oauth-authorization-server", headers={"X-Forwarded-Host": "a b"}).status_code == 400


def test_connect_use_and_disconnect(client, anon):
    q = ask(client)
    assert client.get("/api/connect/request", query_string=q, headers=WEB).json == {"app": "Claude Code (kraing)", "local": True}
    r = client.post("/api/connect/allow", json={**q, "allow": True}, headers=WEB).json["to"]
    back = parse_qs(urlsplit(r).query)
    assert r.startswith(LOCAL + "?") and back["state"] == ["s 1"] and back["iss"] == ["https://kraing.example"]
    t = change(anon, q, back["code"][0]).json
    me = who(anon, t["access_token"]).json
    assert me["user"]["username"] == "admin" and "password_hash" not in str(me) and me["app"] == "Claude Code (kraing)"
    # the token opens /mcp only, not the API
    assert anon.get("/api/users", headers={"Authorization": "Bearer " + t["access_token"]}).status_code == 401
    assert who(anon, t["refresh_token"]).status_code == 401
    mine = client.get("/api/connect").json["connections"]
    assert [c["app"] for c in mine] == ["Claude Code (kraing)"] and t["access_token"] not in str(mine)
    assert client.delete("/api/connect/" + mine[0]["id"]).status_code == 200
    assert who(anon, t["access_token"]).status_code == 401 and renew(anon, q, t["refresh_token"]).status_code == 400
    assert client.get("/api/connect").json["connections"] == []


def test_only_known_places_get_a_code(client, anon):
    for bad in ("https://evil.example/x", "https://chatgpt.com.evil.example/x", "http://chatgpt.com/x", "https://a@chatgpt.com/x",
                "javascript:alert(1)", "http://192.168.1.5/x", "https://chatgpt.com:8443/x", "http://localhost\\@evil.example/", ""):
        assert register(anon, bad).status_code == 400, bad
    assert register(anon, GPT).status_code == 201
    q = ask(client)
    for change_ in ({"redirect_uri": GPT}, {"redirect_uri": "http://localhost:5123/other"}, {"resource": "https://evil.example/mcp"},
                    {"code_challenge_method": "plain"}, {"code_challenge": ""}, {"response_type": "token"}, {"client_id": "x.y"}):
        assert client.post("/api/connect/allow", json={**q, **change_, "allow": True}, headers=WEB).status_code in (400, 401), change_
    # a local program may use another port the next time
    assert code_for(client, {**q, "redirect_uri": "http://localhost:6001/callback"})
    # the name of an app on the web is its real one, whatever it says
    q = ask(client, GPT)
    assert client.get("/api/connect/request", query_string=q, headers=WEB).json == {"app": "ChatGPT", "local": False}


def test_a_person_must_agree(client, anon):
    q = ask(client)
    assert anon.post("/api/connect/allow", json={**q, "allow": True}, headers=WEB).status_code == 401
    to = client.post("/api/connect/allow", json={**q, "allow": False}, headers=WEB).json["to"]
    assert "error=access_denied" in to and "code=" not in to
    import json
    assert client.post("/api/connect/allow", data=json.dumps({**q, "allow": True}), content_type="text/plain", headers=WEB).status_code == 415


def test_a_code_works_once_and_for_its_app_only(client, anon, monkeypatch):
    q = ask(client)
    assert change(anon, q, code_for(client, q), code_verifier="w" * 50).status_code == 400
    assert change(anon, q, code_for(client, q), client_id=register(anon, name="Other").json["client_id"]).status_code == 400
    assert change(anon, q, code_for(client, q), redirect_uri=GPT).status_code == 400
    code = code_for(client, q)
    assert change(anon, q, code).status_code == 200 and change(anon, q, code).status_code == 400
    code = code_for(client, q)
    monkeypatch.setattr(connect.time, "time", lambda t=connect.time.time: t() + connect.CODE_SECONDS + 5)
    assert change(anon, q, code).status_code == 400


def test_renewing(joined, anon, monkeypatch):
    q, t = joined
    a, b = renew(anon, q, t["refresh_token"]).json, renew(anon, q, t["refresh_token"]).json     # two windows at once
    assert who(anon, a["access_token"]).status_code == who(anon, b["access_token"]).status_code == 200
    real = connect.time.time
    monkeypatch.setattr(connect.time, "time", lambda: real() + connect.ACCESS_SECONDS + 5)
    assert who(anon, a["access_token"]).status_code == 401
    fresh = renew(anon, q, a["refresh_token"]).json
    assert who(anon, fresh["access_token"]).status_code == 200
    # the first token again, much later: somebody copied it, so the whole connection ends
    assert renew(anon, q, t["refresh_token"]).status_code == 400
    assert who(anon, fresh["access_token"]).status_code == 401


def test_password_role_and_other_people(app, client, anon, add_user):
    dara = add_user("dara", "annotator")
    q = ask(dara)
    t = change(anon, q, code_for(dara, q)).json
    assert who(anon, t["access_token"]).json["user"]["username"] == "dara"
    key = dara.get("/api/connect").json["connections"][0]["id"]
    assert client.get("/api/connect").json["connections"] == [] and client.delete("/api/connect/" + key).status_code == 404
    assert client.patch("/api/users/dara", json={"active": False}).status_code == 200
    assert who(anon, t["access_token"]).status_code == 401 and renew(anon, q, t["refresh_token"]).status_code == 400
    client.patch("/api/users/dara", json={"active": True, "password": "Default#123"})
    assert who(anon, t["access_token"]).status_code == 401
    # still on the default password: no app either
    new = app.test_client()
    login(new, "dara", "Default#123")
    assert new.post("/api/connect/allow", json={**q, "allow": True}, headers=WEB).status_code == 403
    login(app.test_client(), *ADMIN)
