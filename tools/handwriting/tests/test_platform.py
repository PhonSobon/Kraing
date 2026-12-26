"""The tool inside Kraing: the platform says who is signed in and what they may do."""
import re

import pytest
from fastapi.testclient import TestClient

from hw_annotator.platform import Platform, PlatformDown
from hw_annotator.server import create_app

PEOPLE = {
    "session=boss": {"username": "boss", "permissions": ["handwriting.review", "handwriting.manage", "handwriting.draft"]},
    "session=lead": {"username": "lead", "permissions": ["handwriting.review", "handwriting.manage"]},
    "session=dara": {"username": "dara", "permissions": ["handwriting.review"]},
    "session=new": {"username": "new", "must_change": True, "permissions": ["handwriting.review", "handwriting.manage"]},
    "session=other": {"username": "other", "permissions": ["task.annotate"]},
}


@pytest.fixture
def inside(env):
    app = create_app(env.store, lambda: env.claude, lambda token=None: env.hf, platform=Platform("http://x", PEOPLE.get))
    return lambda who=None, **headers: TestClient(app, base_url="http://127.0.0.1:5200", follow_redirects=False, headers={
        "X-Forwarded-Host": "kraing.example", **({"Cookie": "session=" + who} if who else {}), **headers})


def test_nobody_enters_without_signing_in(inside):
    for who in (None, "wrong", "new", "other"):
        c = inside(who)
        assert c.get("/api/images").status_code == 401 and c.get("/static/app.js").status_code == 401
        r = c.get("/")
        assert r.status_code == 303 and r.headers["location"] == "/login"
    # being on this computer is not enough here
    assert inside(**{"X-Forwarded-Host": "127.0.0.1:5200"}).get("/api/images").status_code == 401


def test_manager_may_do_everything_and_reviewer_only_review(inside, env):
    boss, dara = inside("boss"), inside("dara")
    assert boss.get("/api/me").json() == {"owner": True, "draft": True, "name": "boss"}
    assert dara.get("/api/me").json() == {"owner": False, "draft": False, "name": "dara"}
    env.seed("1.jpg")
    page = dara.get("/api/annotation/1.jpg").json()
    assert dara.put("/api/annotation/1.jpg", json={**page, "status": "reviewed"}).json()["reviewed_by"] == "dara"
    for method, url in (("POST", "/api/export"), ("POST", "/api/auto/1.jpg"), ("POST", "/api/upload?name=a.jpg"),
                        ("GET", "/api/hub"), ("POST", "/api/hub/token"), ("GET", "/api/removed")):
        assert dara.request(method, url, json={}).status_code == 403
    assert boss.post("/api/export").status_code == 200
    assert boss.post("/api/here", json={"image": "1.jpg"}).json()["others"] == []
    assert dara.post("/api/here", json={"image": "1.jpg"}).json()["others"] == ["boss"]


def test_only_the_administrator_uses_the_plan_of_this_computer(inside, env):
    lead = inside("lead")
    assert lead.get("/api/me").json() == {"owner": True, "draft": False, "name": "lead"}
    assert lead.post("/api/export").status_code == 200 and lead.get("/api/job").status_code == 200
    for url in ("/api/auto/1.jpg", "/api/auto-batch", "/api/auto-stop"):
        assert lead.post(url).status_code == 403
    assert inside("boss").post("/api/auto/1.jpg").status_code == 200


def test_other_websites_are_refused(inside, env):
    for origin in ("https://evil.example", "null", "http://kraing.example.evil.example"):
        assert inside("boss", Origin=origin).post("/api/export").status_code == 403
    assert inside("boss", **{"Sec-Fetch-Site": "cross-site"}).get("/api/images").status_code == 403
    assert inside("boss", Origin="https://kraing.example").post("/api/export").status_code == 200


def test_page_finds_its_files_below_the_prefix(inside):
    r = inside("dara").get("/")
    assert '<base href="/handwriting/">' in r.text and 'src="/' not in r.text and 'href="/static' not in r.text
    assert re.search(r'static/app\.js\?v=\d+"', r.text) and re.search(r'static/style\.css\?v=\d+"', r.text)
    assert "base-uri 'self'" in r.headers["content-security-policy"] and "unsafe" not in r.headers["content-security-policy"]


def test_photos_are_not_kept_anywhere_on_the_way(inside, env):
    c = inside("dara")
    for url in ("/api/file/1.jpg", "/api/annotation/1.jpg", "/api/images", "/"):
        assert c.get(url).headers["cache-control"] == "private, no-store"
    assert c.get("/static/app.js").headers["cache-control"] == "no-cache"


def test_platform_not_answering(env):
    def down(cookie):
        raise PlatformDown("x")
    app = create_app(env.store, lambda: env.claude, platform=Platform("http://x", down))
    c = TestClient(app, headers={"Cookie": "session=boss"})
    assert c.get("/api/images").status_code == 503


def test_answer_is_remembered_only_briefly(monkeypatch):
    asked, now = [], [100.0]
    monkeypatch.setattr("hw_annotator.platform.time.monotonic", lambda: now[0])
    p = Platform("http://x", lambda c: asked.append(c) or PEOPLE["session=dara"])
    p.user("a"), p.user("a")
    now[0] += 6
    p.user("a")
    assert len(asked) == 2 and p.user("") is None
