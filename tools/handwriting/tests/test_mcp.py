"""/mcp: a person's own AI app reads pages and saves drafts."""
import base64
import io
import json

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from conftest import KM, make_page
from hw_annotator.platform import Platform, PlatformDown
from hw_annotator.server import create_app

PEOPLE = {"Bearer good": {"user": {"username": "dara", "permissions": ["handwriting.review"]}, "app": "Claude Code"},
          "Bearer other": {"user": {"username": "eva", "permissions": ["task.annotate"]}, "app": "ChatGPT"}}


@pytest.fixture
def site(env):
    p = Platform("http://x", {"session=boss": {"username": "boss", "permissions": ["handwriting.review", "handwriting.manage"]},
                              "session=dara": {"username": "dara", "permissions": ["handwriting.review"]}}.get)
    p._get = lambda path, headers: PEOPLE.get(headers["Authorization"], {})
    app = create_app(env.store, lambda: env.claude, platform=p)
    return lambda **h: TestClient(app, base_url="http://127.0.0.1:5200", headers={"X-Forwarded-Host": "kraing.example", **h})


@pytest.fixture
def call(site):
    c = site(Authorization="Bearer good")

    def run(name, **args):
        r = c.post("/mcp", json={"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": name, "arguments": args}})
        assert r.status_code == 200, r.text
        out = r.json()["result"]
        texts = [x["text"] for x in out["content"] if x["type"] == "text"]
        out["photo"] = next((Image.open(io.BytesIO(base64.b64decode(x["data"]))) for x in out["content"] if x["type"] == "image"), None)
        out["data"] = json.loads(texts[-1]) if texts[-1].startswith("{") else texts[-1]
        return out
    return run


def test_an_app_without_a_good_token_learns_where_to_sign_in(site):
    for token in (None, "Bearer bad", "Bearer other", "Basic good", "Bearer é"):
        c = site(**({"Authorization": token.encode("latin-1")} if token else {}), **{"X-Forwarded-Proto": "https"})
        r = c.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        assert r.status_code == 401
        assert 'resource_metadata="https://kraing.example/.well-known/oauth-protected-resource/mcp"' in r.headers["www-authenticate"]
    # a sign-in cookie is not enough: another website could make a browser send it
    assert site(Cookie="session=boss").post("/mcp", json={}).status_code == 401
    assert site(**{"X-Forwarded-Host": 'x"y'}).post("/mcp", json={}).status_code == 400
    # and the token opens nothing but /mcp
    assert site(Authorization="Bearer good").get("/api/images").status_code == 401


def test_the_protocol(site):
    c = site(Authorization="Bearer good")
    say = lambda **m: c.post("/mcp", json={"jsonrpc": "2.0", **m})
    r = say(id=1, method="initialize", params={"protocolVersion": "2025-06-18"}).json()["result"]
    assert r["protocolVersion"] == "2025-06-18" and r["serverInfo"]["name"] == "kraing"
    assert say(id=1, method="initialize", params={"protocolVersion": "1999-01-01"}).json()["result"]["protocolVersion"] == "2025-11-25"
    assert say(method="notifications/initialized").status_code == 202
    tools = say(id=2, method="tools/list").json()["result"]["tools"]
    assert [t["name"] for t in tools] == ["list_pages", "open_page", "zoom_page", "search_pages", "save_draft"]
    assert [t["annotations"]["readOnlyHint"] for t in tools] == [True] * 4 + [False]
    assert say(id="a", method="nothing").json() == {"jsonrpc": "2.0", "id": "a", "error": {"code": -32601, "message": "Method not found"}}
    assert say(id=3, method="tools/call", params={"name": "answer"}).json()["error"]["code"] == -32602
    assert c.post("/mcp", content=b"{").json()["error"]["code"] == -32700
    assert c.post("/mcp", json=[1]).json()["error"]["code"] == -32600
    assert c.get("/mcp").status_code == 405
    assert c.post("/mcp", content=b" " * 2_100_000).status_code == 413


def test_draft_a_page(call, env):
    make_page(env.images / "big.jpg", (3000, 4000))
    p = call("open_page", page="big.jpg")
    w, h = p["data"]["photo"]["width"], p["data"]["photo"]["height"]
    assert p["photo"].size == (w, h) and h <= 1568 and p["data"]["lines"] == [] and p["data"]["rev"] == 0
    zoom = call("zoom_page", page="big.jpg", box=[0, 0, w / 2, h / 10])["photo"]
    assert zoom.width > w / 2
    r = call("save_draft", page="big.jpg", rev=0, lines=[{"box": [10, 20, w, 60], "text": f" {KM}\n", "uncertain": True}])
    assert not r["isError"], r
    ann = env.store.load("big.jpg")
    assert ann["status"] == "auto" and ann["engine"] == "own_ai" and ann["model"] == "Claude Code" and "reviewed_by" not in ann
    line = ann["lines"][0]
    assert line["text"] == KM and line["uncertain"] and line["bbox"][2] == 3000 and abs(line["bbox"][1] - 20 * 4000 / h) <= 1
    # what was saved comes back in the pixels of the photo that was shown
    again = call("open_page", page="big.jpg")["data"]
    assert again["rev"] == 1 and again["lines"][0]["box"] == [10, 20, w, 60]


def test_work_of_people_is_safe(call, env, site):
    env.seed("1.jpg")
    before = env.store.load("1.jpg")
    new = [{"box": [1, 1, 50, 50], "text": "x"}]
    assert "lines already" in call("save_draft", page="1.jpg", rev=before["rev"], lines=new)["data"]
    assert "sent none" in call("save_draft", page="1.jpg", rev=before["rev"], lines=[], replace=True)["data"]
    assert "changed this page" in call("save_draft", page="1.jpg", rev=99, lines=new, replace=True)["data"]
    site(Cookie="session=boss").post("/api/here", json={"image": "1.jpg"})
    assert "Somebody is working" in call("save_draft", page="1.jpg", rev=before["rev"], lines=new, replace=True)["data"]
    assert env.store.load("1.jpg") == before
    env.store.save({**before, "status": "reviewed", "reviewed_by": "boss"})
    r = call("save_draft", page="1.jpg", rev=before["rev"] + 1, lines=new, replace=True)
    assert r["isError"] and "reviewed" in r["data"] and env.store.load("1.jpg")["reviewed_by"] == "boss"


def test_next_page_is_given_to_one_app_only(call, env):
    names = [i for i in env.store.images() if env.store.status_of(i) == "todo"]
    got = [call("open_page")["data"] for _ in range(len(names) + 1)]
    assert [g["page"] for g in got[:-1]] == names and "No page" in got[-1]


def test_nothing_to_read_and_math(call, env):
    assert "skipped" in call("save_draft", page="1.jpg", rev=0, lines=[], math_science=True)["content"][0]["text"]
    ann = env.store.load("1.jpg")
    assert ann["status"] == "skipped" and "Claude Code thinks" in ann["note"]
    assert call("list_pages", status="skipped")["data"]["pages"] == ["1.jpg"]


def test_bad_input_is_explained(call, env):
    for page in ("../../secret.jpg", "nothing.jpg", "a\0.jpg", ""):
        assert call("zoom_page", page=page, box=[0, 0, 100, 100])["isError"]
        assert call("save_draft", page=page, rev=0, lines=[])["isError"]
    for line in ({"box": [1, 2, 3], "text": "x"}, {"box": [1, 1, "a", 9], "text": "x"}, {"box": [5, 5, 5, 5], "text": "x"}, "x",
                 {"box": [1, 1, 90, 90], "text": 5}, {"box": [1, 1, float(10**7), 9], "text": "x"}):
        assert call("save_draft", page="1.jpg", rev=0, lines=[line])["isError"], line
    assert call("zoom_page", page="1.jpg", box=[1, 1, 2, 2])["isError"] and call("list_pages", status="x")["isError"]
    (env.images / "1.jpg").write_bytes(b"broken")
    r = call("open_page", page="1.jpg")
    assert r["isError"] and str(env.images) not in str(r["content"])


def test_kraing_not_answering(env):
    p = Platform("http://127.0.0.1:9")
    r = TestClient(create_app(env.store, lambda: env.claude, platform=p), base_url="http://127.0.0.1").post(
        "/mcp", json={}, headers={"Authorization": "Bearer good"})
    assert r.status_code == 503
    with pytest.raises(PlatformDown):
        p.app("Bearer x")
