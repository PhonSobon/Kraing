"""The app has no login, so other websites and hostile files must not be able to use it."""
import json
import subprocess

import pytest

from hw_annotator.claude_engine import ClaudeCodeEngine

WRITES = ["/api/export", "/api/auto/1.jpg", "/api/auto-batch", "/api/auto-stop", "/api/hub/push",
          "/api/upload?name=x.jpg", "/api/move-out/1.jpg", "/api/bring-back/1.jpg"]


@pytest.mark.parametrize("url", WRITES)
@pytest.mark.parametrize("origin", ["https://evil.example", "null", "http://127.0.0.1:9999", "http://127.0.0.1.evil.example"])
def test_other_websites_cannot_write(api, env, url, origin):
    assert api.post(url, headers={"Origin": origin}, json={}).status_code == 403
    assert env.store.status_of("1.jpg") == "todo" and not env.hf.uploads


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8765", "127.0.0.1.evil.example", "127.0.0.1@evil.example", ""])
def test_dns_rebinding_host_is_refused(api, host):
    assert api.get("/api/images", headers={"Host": host}).status_code == 403


def test_other_sites_cannot_embed_photos(api):
    assert api.get("/api/file/1.jpg", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert api.get("/api/file/1.jpg", headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200


def test_own_page_is_allowed(api):
    assert api.post("/api/export", headers={"Origin": "http://127.0.0.1:8765"}).status_code == 200


@pytest.mark.parametrize("path", ["..%2F..%2Fsecret.jpg", "%2e%2e/secret.jpg", "C:%2FWindows%2Fwin.ini", "hashes.json",
                                  "1.jpg%00.png", "%5C%5Cserver%5Cshare%5Cx.jpg", "set%2F..%2F..%2Fsecret.jpg"])
def test_only_photos_inside_the_folder_are_served(api, env, path):
    (env.tmp / "secret.jpg").write_bytes(b"x")
    for kind in ("file", "annotation"):
        assert api.get(f"/api/{kind}/{path}").status_code == 404


def test_security_headers_on_pages_and_refusals(api):
    for r in (api.get("/"), api.get("/static/app.js"), api.get("/", headers={"Host": "evil.example"})):
        csp = r.headers["content-security-policy"]
        assert "default-src 'self'" in csp and "unsafe" not in csp and "frame-ancestors 'none'" in csp
        assert r.headers["x-content-type-options"] == "nosniff"


def test_no_outside_resources_and_no_api_browser(api):
    link = '<a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer">'
    assert "http" not in api.get("/").text.replace("http-equiv", "").replace(link, "")  # a link to click loads nothing
    for p in ("/docs", "/redoc", "/openapi.json"):
        assert api.get(p).status_code == 404


def test_oversized_requests_are_refused(api):
    assert api.put("/api/annotation/1.jpg", content=b" " * 2_000_001).status_code == 413
    assert api.put("/api/annotation/1.jpg", content=iter([b"{}"])).status_code == 413  # no declared size
    line = {"bbox": [0, 0, 50, 50], "text": "x"}
    assert api.put("/api/annotation/1.jpg", json={"lines": [line] * 1001}).status_code == 400
    assert api.put("/api/annotation/1.jpg", json={"lines": [{**line, "text": "x" * 5001}]}).status_code == 400


def test_token_never_reaches_the_browser(api):
    assert "hf_" not in api.get("/api/hub").text


def test_claude_is_confined_to_reading_one_folder(env, monkeypatch):
    seen = {}

    def run(cmd, **kw):
        seen.update(cmd=cmd, **kw)
        return subprocess.CompletedProcess(cmd, 0, json.dumps({"structured_output": {"lines": []}}), "")

    monkeypatch.setattr("hw_annotator.claude_engine.shutil.which", lambda n: "claude")
    monkeypatch.setattr("hw_annotator.claude_engine.subprocess.run", run)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    ClaudeCodeEngine().annotate(env.images / "1.jpg")
    cmd = seen["cmd"]
    assert "--restricted" in cmd and "--strict-mcp-config" in cmd and cmd[cmd.index("--tools") + 1] == "Read"
    assert "hwann_" in str(seen["cwd"]) and "ANTHROPIC_API_KEY" not in seen["env"] and not seen.get("shell")
