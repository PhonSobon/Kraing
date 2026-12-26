"""Reviewers from the internet: only with a good Cloudflare Access sign-in, and only to review."""
import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from hw_annotator import hub
from hw_annotator.access import Access, SettingsError, from_settings
from hw_annotator.server import create_app

KEY, OTHER_KEY = (rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2))
HOST, TEAM, AUD = "review.example.com", "myteam.cloudflareaccess.com", "a1" * 32


def token(key=KEY, alg="RS256", drop=(), **change):
    now = int(time.time())
    claims = {"iss": "https://" + TEAM, "aud": [AUD], "email": "Dara@example.com", "iat": now, "exp": now + 600, **change}
    return jwt.encode({k: v for k, v in claims.items() if k not in drop}, key, algorithm=alg)


@pytest.fixture
def shared(env):
    return create_app(env.store, lambda: env.claude, lambda token=None: env.hf,
                      access=Access(HOST, TEAM, AUD, key_for=lambda t: KEY.public_key()))


def visitor(app, tok=None, **headers):
    h = {"Cf-Ray": "1", **({"Cf-Access-Jwt-Assertion": tok} if tok else {}), **headers}
    return TestClient(app, base_url=f"https://{HOST}", headers=h)


def test_reviewer_can_review(shared, env):
    env.seed("1.jpg")
    c = visitor(shared, token(), Origin=f"https://{HOST}")
    assert c.get("/").status_code == c.get("/static/app.js").status_code == c.get("/api/file/1.jpg").status_code == 200
    assert c.get("/api/me").json() == {"owner": False, "draft": False, "name": "dara"}
    page = c.get("/api/annotation/1.jpg").json()
    assert c.post("/api/crops/1.jpg", json={"lines": page["lines"]}).status_code == 200
    r = c.put("/api/annotation/1.jpg", json={**page, "status": "reviewed"})
    assert r.status_code == 200 and r.json()["reviewed_by"] == "dara"
    assert env.store.load("1.jpg")["reviewed_by"] == "dara@example.com"


@pytest.mark.parametrize("method,url", [
    ("POST", "/api/auto/1.jpg"), ("POST", "/api/auto-batch"), ("POST", "/api/auto-stop"), ("GET", "/api/job"),
    ("POST", "/api/export"), ("GET", "/api/hub"), ("POST", "/api/hub/token"), ("POST", "/api/hub/check"),
    ("POST", "/api/hub/push"), ("POST", "/api//hub/push"), ("POST", "/static/../api/export")])
def test_reviewer_cannot_do_what_the_owner_can(shared, env, method, url):
    env.seed("1.jpg", "reviewed")
    r = visitor(shared, token()).request(method, url, json={} if method == "POST" else None)
    assert r.status_code == 403 and not env.hf.uploads and not hub.ENV_FILE.exists()


def test_every_address_of_the_app_is_sorted_into_owner_or_reviewer(shared):
    """A new address must be closed to reviewers until somebody decides otherwise."""
    from hw_annotator.access import reviewer_may
    routes = {(m, r.path) for r in shared.routes for m in (getattr(r, "methods", None) or ()) if m != "HEAD"}
    assert {x for x in routes if reviewer_may(*x)} == {
        ("GET", "/"), ("GET", "/api/me"), ("GET", "/api/images"), ("GET", "/api/search"), ("POST", "/api/here"),
        ("GET", "/api/file/{image_id:path}"), ("GET", "/api/annotation/{image_id:path}"),
        ("PUT", "/api/annotation/{image_id:path}"), ("POST", "/api/crops/{image_id:path}")}


@pytest.mark.parametrize("make", [
    lambda: None, lambda: "rubbish", lambda: token(OTHER_KEY), lambda: token(aud=["b2" * 32]),
    lambda: token(iss="https://evil.cloudflareaccess.com"), lambda: token(exp=int(time.time()) - 5),
    lambda: token(drop=["exp"]), lambda: token(drop=["email"]), lambda: token("x" * 32, "HS256"),
    lambda: jwt.encode({"email": "a@b.c"}, None, algorithm="none")])
def test_no_entry_without_a_good_sign_in(shared, make):
    for url in ("/", "/api/images", "/static/app.js", "/api/file/1.jpg"):
        assert visitor(shared, make()).get(url).status_code == 403


@pytest.mark.parametrize("header", ["Cf-Ray", "Cf-Connecting-Ip", "X-Forwarded-For", "Forwarded"])
def test_visitor_cannot_pretend_to_be_on_this_computer(shared, header):
    c = TestClient(shared, base_url="http://127.0.0.1:8765", headers={header: "1"})
    assert c.get("/api/images").status_code == 403 and c.post("/api/export").status_code == 403


def test_other_websites_cannot_use_a_reviewers_sign_in(shared):
    for origin in ("https://evil.example", f"http://{HOST}", "http://127.0.0.1:8765"):
        assert visitor(shared, token(), Origin=origin).post("/api/here", json={}).status_code == 403


def test_owner_is_unchanged_and_sharing_is_off_by_default(shared, env, api):
    assert TestClient(shared, base_url="http://127.0.0.1:8765").get("/api/me").json()["owner"] is True
    assert visitor(env.app, token()).get("/").status_code == 403


def test_who_has_a_page_open(shared, api):
    owner = TestClient(shared, base_url="http://127.0.0.1:8765")
    dara, sok = visitor(shared, token()), visitor(shared, token(email="sok@example.com"))
    assert dara.post("/api/here", json={"image": "1.jpg"}).json() == {"others": [], "busy": []}
    assert sok.post("/api/here", json={"image": "1.jpg"}).json() == {"others": ["dara"], "busy": ["1.jpg"]}
    dara.post("/api/here", json={"image": "2.jpg"})
    assert owner.post("/api/here", json={"image": None}).json() == {"others": [], "busy": ["1.jpg", "2.jpg"]}
    assert owner.post("/api/here", json={"image": "../x.jpg"}).status_code == 404


def test_reviewer_does_not_see_folder_names_in_errors(shared, env):
    (env.images / "1.jpg").write_bytes(b"broken")
    r = visitor(shared, token()).get("/api/annotation/1.jpg")
    assert r.status_code == 422 and str(env.images.name) not in r.text


def test_settings(env):
    assert from_settings() is None
    hub.ENV_FILE.write_text(f"SHARE_HOST=https://{HOST}/\nACCESS_TEAM={TEAM}\n", encoding="utf-8")
    with pytest.raises(SettingsError, match="ACCESS_AUD"):
        from_settings()
    hub.ENV_FILE.write_text(f"SHARE_HOST=https://{HOST}/\nACCESS_TEAM={TEAM}\nACCESS_AUD={AUD}\n", encoding="utf-8")
    assert from_settings().host == HOST
    for bad in (("localhost", TEAM, AUD), (HOST, "evil.example", AUD), (HOST, TEAM, "short")):
        with pytest.raises(SettingsError):
            Access(*bad)


def test_reviewer_email_never_reaches_export_or_hub(shared, env, api):
    env.seed("1.jpg")
    c = visitor(shared, token())
    c.put("/api/annotation/1.jpg", json={**c.get("/api/annotation/1.jpg").json(), "status": "reviewed"})
    assert api.post("/api/export").status_code == 200
    assert api.post("/api/hub/check", json={"repo_id": "tester/x"}).status_code == 200
    for d in ("export", "hf_upload"):
        files = [p for p in (env.tmp / "work" / d).rglob("*") if p.is_file()]
        assert files and not any(b"dara" in p.read_bytes() for p in files)
