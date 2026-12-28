"""The whole of Kraing in a real browser, with the real Worker on this computer (wrangler dev) and made-up files.

    node scripts/build.mjs && pytest tests -q          (pytest -k "hand" runs one part)
Hugging Face is a stand-in inside the test: nothing is ever sent there.
"""
import base64
import hashlib
import io
import json
import math
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import struct
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
import zipfile
from contextlib import closing
from pathlib import Path

import pyarrow.parquet as pq
import pytest
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PASSWORD, FIRST, OWN = "Chief#Key12", "First#Pass12", "Mine#Pass12"
TEXTS = ["ខ្ញុំស្រឡាញ់អក្សរខ្មែរ", "ត្រូវរៀនឲ្យពូកែ", "សូមអរគុណ"]


# ---------- the website ----------
def run(*args, **more):
    env = {**os.environ, "CI": "1", "WRANGLER_SEND_METRICS": "false", "WRANGLER_HIDE_BANNER": "true", **more}
    subprocess.run(["node", *args], cwd=ROOT, env=env, check=True, capture_output=True, timeout=90)


@pytest.fixture(scope="session")
def site():
    if os.environ.get("KRAING_SITE"):                      # one website for several test runs at the same time: address|folder
        yield tuple(os.environ["KRAING_SITE"].split("|")); return
    state = tempfile.mkdtemp(prefix="kraing-test-")
    wrangler = "node_modules/wrangler/bin/wrangler.js"
    run(wrangler, "d1", "migrations", "apply", "kraing", "--local", "--persist-to", state)
    run("scripts/admin.mjs", "--local", "--persist-to", state, ADMIN_USERNAME="admin", ADMIN_PASSWORD=PASSWORD)
    with socket.socket() as s, socket.socket() as t:
        s.bind(("127.0.0.1", 0)); t.bind(("127.0.0.1", 0))
        port, inspect = s.getsockname()[1], t.getsockname()[1]
    log = open(Path(state) / "log.txt", "w", encoding="utf-8")
    group = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
    p = subprocess.Popen(["node", wrangler, "dev", "--local", "--port", str(port), "--host", f"localhost:{port}", "--inspector-port", str(inspect), "--persist-to", state, "--show-interactive-dev-session=false"],
                         cwd=ROOT, stdout=log, stderr=log, stdin=subprocess.DEVNULL, env={**os.environ, "WRANGLER_SEND_METRICS": "false", "WRANGLER_HIDE_BANNER": "true"}, **group)
    url = f"http://localhost:{port}"
    try:
        for _ in range(120):
            try:
                urllib.request.urlopen(url + "/api/auth/me", timeout=2); break
            except OSError:
                time.sleep(0.5)
        else:
            raise RuntimeError(Path(log.name).read_text("utf-8")[-2000:])
        yield url, state
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
        else:
            os.killpg(p.pid, signal.SIGKILL)
        p.wait(10); log.close(); shutil.rmtree(state, ignore_errors=True)


@pytest.fixture(scope="session")
def chrome():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


class Person:
    """One browser of one person. Any error in the browser's console fails the test."""
    def __init__(self, chrome, site, welcome=False, **options):
        self.url, self.errors = site[0], []
        self.context = chrome.new_context(**{"viewport": {"width": 1366, "height": 768}, "accept_downloads": True, **options})
        self.context.set_default_timeout(12_000)
        if not welcome:                                       # the window that explains how to connect Claude Code
            self.context.add_init_script("sessionStorage.setItem('kraing-connect-later', '1')")
        self.page = self.tab()

    def tab(self):
        page = self.context.new_page()
        page.on("console", lambda m: self.errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: self.errors.append(str(e)))
        return page

    def go(self, path, page=None):
        (page or self.page).goto(self.url + path)

    def api(self, method, path, body=None):
        r = self.context.request.fetch(self.url + path, method=method, data=body, headers={"Origin": self.url})
        assert r.ok, r.text()
        return r.json()

    def sign_in(self, name, password):
        salt = self.api("POST", "/api/auth/salt", {"username": name})["salt"]
        self.api("POST", "/api/auth/login", {"username": name, "key": key_of(password, salt)})
        return self


def key_of(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 600_000).hex()


@pytest.fixture
def people(chrome, site):
    """people("annotator") -> the browser of a new person who has signed in"""
    made = []

    def new(role="annotator", **options):
        p = Person(chrome, site, **options)
        made.append(p)
        if role == "admin":
            p.name = "admin"
            return p.sign_in("admin", PASSWORD)
        p.name, salt, key = "t" + secrets.token_hex(4), secrets.token_hex(16), None
        admin = Person(chrome, site).sign_in("admin", PASSWORD)
        admin.api("POST", "/api/users", {"username": p.name, "role": role, "salt": salt, "key": key_of(FIRST, salt)})
        admin.context.close()
        p.sign_in(p.name, FIRST)
        p.api("POST", "/api/auth/password", {"current": key_of(FIRST, salt), "salt": salt, "key": key_of(OWN, salt)})
        return p

    yield new
    errors = [e for p in made for e in p.errors]
    for p in made:
        p.context.close()
    assert not errors


# ---------- made-up files ----------
def photo(words=TEXTS, mark=1, size=(1000, 1300), kind="JPEG", **more):
    im = Image.new("RGB", size, (240, 235, 224))
    d, font = ImageDraw.Draw(im), ImageFont.truetype(str(ROOT / "hand/fonts/NotoSerifKhmer-400.ttf"), 54)
    for k, w in enumerate(words):
        d.text((90, 90 + k * 110), w, font=font, fill=(30, 40, 120))
    d.rectangle((0, 1290, mark, 1299), fill="red")
    out = io.BytesIO()
    im.save(out, kind, **more)
    return out.getvalue()


def talk(seconds=20, pitch=200):
    out, rate = io.BytesIO(), 22050
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int((9000 if i / rate % 4 < 3.2 else 20) * math.sin(2 * math.pi * pitch * i / rate))) for i in range(rate * seconds)))
    return out.getvalue()


def zipped(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


def payload(name, data):
    return {"name": name, "mimeType": "application/octet-stream", "buffer": data}


def upload(p, *files, page=None):
    g = page or p.page
    p.go("/handwriting?open=upload", g)
    expect(g.locator("#uploadDialog")).to_be_visible()
    g.set_input_files("#uploadFiles", [payload(n, d) for n, d in files])
    g.click("#uploadGo")
    expect(g.locator("#uploadGo")).to_be_hidden(timeout=60_000)
    said = g.inner_text("#uploadList") + g.inner_text("#uploadText")
    g.keyboard.press("Escape")
    return said


def draw_lines(g, texts=TEXTS):
    expect(g.locator("#pageState")).to_contain_text("lines")
    box, same = None, 0
    for _ in range(100):                                   # until the photo is on the screen and stands still
        now = g.locator("#canvas").bounding_box()
        same = same + 1 if now == box and now and now["width"] and now["height"] and abs(now["height"] / now["width"] - 1.3) < .02 else 0
        box = now
        if same > 5:
            break
        g.wait_for_timeout(100)
    k = box["width"] / 1000
    for n, text in enumerate(texts):
        y = box["y"] + (100 + n * 110) * k
        g.mouse.move(box["x"] + 75 * k, y); g.mouse.down(); g.mouse.move(box["x"] + 800 * k, y + 72 * k, steps=4); g.mouse.up()
        expect(g.locator("#lines textarea")).to_have_count(n + 1)
        g.locator("#lines textarea").nth(n).fill(text)


def download(g, act):
    with g.expect_download(timeout=60_000) as d:
        act()
    return zipfile.ZipFile(d.value.path())


def post(url, body, headers=None, form=False):
    data = urllib.parse.urlencode(body).encode() if form else json.dumps(body).encode()
    r = urllib.request.Request(url, data, {"Content-Type": "application/x-www-form-urlencoded" if form else "application/json", **(headers or {})})
    with urllib.request.urlopen(r, timeout=100) as a:
        return json.loads(a.read() or "null")


def connect(p):
    """Signs the person's own Claude Code in, as the program does it -> ask(tool, args) -> (text, data, pictures, is_error)"""
    back, verifier = "http://localhost:4567/callback", "v" * 50
    app = post(p.url + "/oauth/register", {"client_name": "Claude Code", "redirect_uris": [back]})["client_id"]
    q = {"client_id": app, "redirect_uri": back, "response_type": "code", "code_challenge_method": "S256", "state": "s", "resource": p.url + "/mcp",
         "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")}
    g = p.tab()
    p.go("/allow?" + urllib.parse.urlencode(q), g)
    with g.expect_request(lambda r: r.url.startswith(back)) as sent:
        g.get_by_role("button", name=re.compile("^Allow")).click()
    code = urllib.parse.parse_qs(urllib.parse.urlparse(sent.value.url).query)["code"][0]
    g.close()
    p.errors[:] = [e for e in p.errors if "4567" not in e and "ERR_CONNECTION" not in e]        # nobody listens on the made-up address
    token = post(p.url + "/oauth/token", {"grant_type": "authorization_code", "client_id": app, "code": code, "code_verifier": verifier, "redirect_uri": back}, form=True)["access_token"]

    def ask(tool, **args):
        r = post(p.url + "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}, {"Authorization": "Bearer " + token})["result"]
        texts = [c["text"] for c in r["content"] if c["type"] == "text"]
        try:
            data = json.loads(texts[-1])
        except ValueError:
            data = None
        return texts[0], data, [base64.b64decode(c["data"]) for c in r["content"] if c["type"] == "image"], r["isError"]
    return ask


class Hub:
    """Hugging Face as the browser sees it. way: "basic" or "xet", the two ways a file is sent."""
    def __init__(self, p, way):
        self.way, self.files, self.made, self.private, self.sent, self.commits = way, {}, None, None, [], []
        p.context.route(re.compile(r"https://([\w.-]+\.)?(huggingface\.co|hf\.co|amazonaws\.com)/"), self.answer)

    def answer(self, route):
        q = route.request
        u, body = urllib.parse.urlparse(q.url), None
        cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "*"}
        def say(data, status=200, **h):
            route.fulfill(status=status, headers={**cors, "Content-Type": "application/json", **h}, body=data if isinstance(data, (str, bytes)) else json.dumps(data))
        if q.method == "OPTIONS":
            return say("")
        if u.path == "/api/whoami-v2":
            return say({"name": "tester", "type": "user", "id": "1", "auth": {"accessToken": {"role": "write"}}}) if q.headers.get("authorization") == "Bearer hf_" + "a" * 20 else say({"error": "bad"}, 401)
        if u.path == "/api/repos/create":
            body = json.loads(q.post_data); assert self.made is None; self.made, self.private = body["name"], body.get("private", body.get("visibility") == "private")
            return say({"url": "https://huggingface.co/datasets/tester/x", "id": "1"})
        if u.path.endswith("/preupload/main"):
            return say({"files": [{"path": f["path"], "uploadMode": "lfs" if f["path"].endswith(".parquet") else "regular"} for f in json.loads(q.post_data)["files"]]})
        if u.path.endswith("/info/lfs/objects/batch"):
            head = {"X-Xet-Cas-Url": "https://cas-server.xethub.hf.co", "X-Xet-Access-Token": "t", "X-Xet-Token-Expiration": str(int(time.time()) + 3600), "X-Xet-Session-Id": "s"} if self.way == "xet" else {}
            href = "https://huggingface.co/api/datasets/tester/x/xet-write-token/main" if self.way == "xet" else "https://hf-hub-lfs-us-east-1.s3-accelerate.amazonaws.com/put"
            return say({"transfer": self.way, "objects": [{"oid": o["oid"], "size": o["size"], "actions": {"upload": {"href": href, "header": head}}} for o in json.loads(q.post_data)["objects"]]})
        if u.hostname.endswith("amazonaws.com"):
            self.sent.append(q.post_data_buffer); return say("")
        if u.hostname.startswith("cas-server"):
            self.sent.append(q.post_data_buffer)
            return say({}, 404) if q.method == "GET" else say({"was_inserted": True, "result": 1})
        if "/commit/" in u.path:
            lines = [json.loads(x) for x in q.post_data.split("\n") if x]
            self.commits.append(lines[0]["value"].get("parentCommit"))
            for o in lines[1:]:
                assert o["key"] in ("file", "lfsFile"), "a push never deletes"
                v = o["value"]
                self.files[v["path"]] = base64.b64decode(v["content"]) if o["key"] == "file" else next((b for b in self.sent if b and hashlib.sha256(b).hexdigest() == v["oid"]), b"?" * int(v["size"]))
            return say({"commitOid": "abc", "commitUrl": "https://huggingface.co/c", "hookOutput": ""})
        if self.made and "/revision/" in u.path:
            return say({"_id": "1", "id": self.made, "private": self.private, "sha": f"{len(self.commits):040d}", "downloads": 0, "likes": 0, "gated": False, "lastModified": "2026-12-27T00:00:00.000Z"})
        if self.made and "/tree/" in u.path:
            return say([{"type": "file", "path": n, "size": len(b), "oid": "x"} for n, b in self.files.items()])
        if self.made and "/resolve/" in u.path:
            data, part = self.files[u.path.split("/resolve/")[1].split("/", 1)[1]], re.match(r"bytes=(\d+)-(\d+)", q.headers.get("range", ""))
            a, b = (int(part[1]), min(int(part[2]) + 1, len(data))) if part else (0, len(data))
            return say(data[a:b], 206 if part else 200, **{"Content-Range": f"bytes {a}-{b - 1}/{len(data)}", "ETag": '"x"', "Content-Type": "application/octet-stream"})
        return say({"error": "Repository not found"}, 404)

    def rows(self):
        return [r for n in sorted(self.files) if n.endswith(".parquet") for r in pq.read_table(io.BytesIO(self.files[n])).to_pylist()]


# ---------- tests ----------
def test_accounts_and_activity(people, chrome, site):
    admin, bopha = people("admin"), "bopha" + secrets.token_hex(3)
    g = admin.page
    admin.go("/users")
    g.get_by_role("button", name=re.compile("Add user")).first.click()
    form = g.locator("form").last
    form.locator("input").nth(0).fill(bopha)
    first = "Long#Pass9-" + "x" * 20                      # typed key by key: no field may cut a long password
    form.get_by_label("First password").press_sequentially(first)
    form.locator("button[type=submit]").click()
    expect(g.locator("table")).to_contain_text(bopha)

    p = Person(chrome, site, welcome=True)
    b = p.page
    p.go("/handwriting")
    b.wait_for_url("**/login**")
    p.go("/")                                             # the home page is open to everybody
    expect(b.locator(".start-go")).to_have_text("Sign in")
    if os.environ.get("SHOT"):
        b.wait_for_timeout(500); b.screenshot(path=os.environ["SHOT"])
        b.set_viewport_size({"width": 390, "height": 780}); b.evaluate("document.documentElement.dataset.theme = 'dark'"); b.wait_for_timeout(300)
        b.screenshot(path=os.environ["SHOT"].replace(".png", "-phone.png")); b.set_viewport_size({"width": 1366, "height": 768})
    b.get_by_role("link", name="Speech").click()
    b.wait_for_url("**/login?next=**")
    b.fill("#lgUser", bopha); b.fill("#lgPass", "wrong"); b.click("#lgOk")
    expect(b.locator("[role=alert]").first).to_contain_text(re.compile("wrong|incorrect|not right", re.I))
    b.fill("#lgPass", first); b.click("#lgOk")
    b.wait_for_url("**/change-password**")
    for n, value in enumerate([first, OWN * 2, OWN * 2]):
        b.locator("form input").nth(n).press_sequentially(value)
    b.locator("form button[type=submit]").click()
    b.wait_for_url(re.compile("/(tools|handwriting)"))
    hello = b.locator("dialog.connect-welcome")           # the first thing a new person sees
    expect(hello).to_contain_text("claude mcp add --transport http --scope user kraing " + p.url + "/mcp")
    expect(hello).to_contain_text("Not connected yet")
    connect(p)
    expect(hello).to_contain_text("Claude Code is connected", timeout=10_000)
    hello.get_by_role("button", name="Close").click()
    p.go("/")
    expect(b.locator(".start-go")).to_have_text("Open the tools")
    b.get_by_role("link", name="Speech").click()
    b.wait_for_url("**/tools/speech")
    p.go("/speech")
    expect(b.locator("main")).to_contain_text("Recordings")
    expect(hello).to_have_count(0)
    p.go("/activity")
    b.wait_for_url("**/tools")                            # only the administrator sees the log
    p.errors[:] = [e for e in p.errors if "401" not in e and "403" not in e]
    assert not p.errors

    admin.go("/activity")
    log = g.locator("#actLog tbody")
    expect(log).to_contain_text(bopha)
    expect(log).to_contain_text("Wrong password")
    with g.expect_download() as d:
        g.get_by_role("button", name="Download for Excel").click()
    table = Path(d.value.path()).read_text("utf-8-sig")
    assert f'"{bopha}"' in table and FIRST not in table and OWN not in table
    p.context.close()

    # an administrator chooses another user name, and the work in the browser stays
    name = "boss" + secrets.token_hex(3)
    admin.api("POST", "/api/users", {"username": name, "role": "admin", "salt": "ab" * 16, "key": key_of(FIRST, "ab" * 16)})
    p = Person(chrome, site)
    b = p.page
    p.go("/login")
    b.fill("#lgUser", name); b.fill("#lgPass", FIRST); b.click("#lgOk")
    b.wait_for_url("**/change-password**")
    expect(b.get_by_label("User name")).to_have_value(name)
    for n, value in enumerate([name + "x", FIRST, OWN, OWN]):
        b.locator("form input").nth(n).fill(value)
    b.locator("form button[type=submit]").click()
    b.wait_for_url("**/tools")
    upload(p, ("1.jpg", photo()))
    p.go("/tools")
    b.locator(".avatar").click(); b.get_by_role("menuitem", name="Change user name or password").click()
    b.locator("dialog[open] input").nth(0).fill(name + "y"); b.locator("dialog[open] input").nth(1).fill(OWN)
    with b.expect_navigation():
        b.locator("dialog[open]").get_by_role("button", name="Change", exact=True).click()
    b.locator(".avatar").click()
    expect(b.locator(".me-who")).to_contain_text(name + "y")
    p.go("/handwriting")
    expect(b.locator("#list button")).to_have_count(1)
    assert not p.errors
    p.context.close()


def test_hand_upload_review_export(people):
    a = people()
    g = a.page
    pdf, tif = io.BytesIO(photo(["ទំព័រ"], 4, kind="PDF")), photo(["ស្កេន"], 5, kind="TIFF")
    turned = Image.Exif(); turned[0x112] = 6
    said = upload(a, ("1.jpg", photo()), ("2.zip", zipped({"ថត/3.jpg": photo(mark=2), "deep/more.zip": zipped({"4.png": photo(mark=3, kind="PNG")}), "notes.txt": "x"})),
                  ("book.pdf", pdf.getvalue()), ("scan.tif", tif), ("turned.jpg", photo(mark=6, exif=turned.tobytes())), ("again.jpg", photo()), ("broken.jpg", b"\xff\xd8no"))
    assert "6 pages added" in said
    expect(g.locator("#list button")).to_have_count(6)
    g.locator("#list button").first.click()
    draw_lines(g)
    expect(g.locator("#lines canvas:not(.rough)")).to_have_count(3, timeout=60_000)
    g.click("#btnReview")
    expect(g.locator("#progressText")).to_contain_text("1 of 6 pages reviewed")

    g.click("#btnExport")
    z = download(g, lambda: g.click("#exportDialog button[value=ok]"))
    rows = [json.loads(x) for x in z.read("lines/labels.jsonl").decode().splitlines()]
    assert [r["text"] for r in rows] == TEXTS
    im = Image.open(io.BytesIO(z.read("lines/" + rows[0]["file_name"]))).convert("L")
    assert im.width > 300 and im.getextrema()[0] < 120

    # the reviewer opens the work file in another browser, corrects a line and sends it back
    g.click("#btnExport"); g.check("input[value=work]")
    with g.expect_download() as d:
        g.click("#exportDialog button[value=ok]")
    first = Path(d.value.path()).read_bytes()
    r = people("inspector")
    assert "6 pages added" in upload(r, ("work.zip", first))
    h = r.page
    expect(h.locator("#progressText")).to_contain_text("1 of 6 pages reviewed")
    h.locator("#list button").first.click()
    assert h.locator("#lines textarea").nth(1).input_value() == TEXTS[1]
    # typed while the page is being opened again: the text stays on the screen
    h.evaluate("""() => { document.querySelector('#list button').click()
        const t = document.querySelectorAll('#lines textarea')[1]; t.value = 'កែរួច'; t.dispatchEvent(new Event('input', { bubbles: true })) }""")
    h.wait_for_timeout(500)
    expect(h.locator("#lines textarea").nth(1)).to_have_value("កែរួច")
    h.click("#btnSave")
    expect(h.locator("#unsaved")).not_to_contain_text("Unsaved")
    h.click("#btnExport"); h.check("input[value=work]")
    with h.expect_download() as d:
        h.click("#exportDialog button[value=ok]")
    upload(a, ("back.zip", Path(d.value.path()).read_bytes()))
    expect(g.locator("#list button")).to_have_count(6)
    g.locator("#list button").first.click()
    expect(g.locator("#lines textarea").nth(1)).to_have_value("កែរួច")
    a.go("/handwriting")                                    # still there after a reload
    expect(g.locator("#progressText")).to_contain_text("1 of 6 pages reviewed")


def test_hand_ink_undo_and_moving_out(people):
    a = people()
    g = a.page
    upload(a, ("1.jpg", photo()), ("2.jpg", photo(["គណិត"], 9)))
    g.locator("#list button").first.click()
    draw_lines(g, TEXTS[:1])
    expect(g.locator("#lines canvas:not(.rough)")).to_have_count(1, timeout=60_000)
    before = g.locator("#lines canvas").evaluate("c => c.toDataURL()")
    g.locator("#lines button[title*='ink' i], #lines button[aria-label*='ink' i], #lines button[title*='remove' i]").first.click()
    ink = g.locator("#inkCanvas")
    expect(ink).to_be_visible()
    b = ink.bounding_box()
    g.mouse.move(b["x"] + b["width"] * .1, b["y"] + b["height"] / 2); g.mouse.down(); g.mouse.move(b["x"] + b["width"] * .4, b["y"] + b["height"] / 2, steps=8); g.mouse.up()
    g.locator("#inkDialog button.primary").click()
    g.wait_for_timeout(1500)
    assert g.locator("#lines canvas").evaluate("c => c.toDataURL()") != before
    g.click("#btnSave")
    g.locator("#list button").nth(1).click()
    g.click("#btnMove")
    g.locator("#moveDialog button[value=ok]").click()
    expect(g.locator("#list button")).to_have_count(1)
    g.click("#btnRemoved")
    expect(g.locator("#removedList img[alt='2.jpg']")).to_be_visible()


@pytest.mark.parametrize("way", ["basic", "xet"])
def test_hub_push(people, way):
    a = people()
    g = a.page
    hub = Hub(a, way)
    upload(a, ("1.jpg", photo()))
    g.locator("#list button").first.click()
    draw_lines(g)
    g.click("#btnReview")
    expect(g.locator("#progressText")).to_contain_text("1 of 1 page reviewed")
    g.click("#btnHub")
    expect(g.get_by_label("Repo name")).to_be_visible()      # both fields in one window
    if os.environ.get("SHOT"):
        g.screenshot(path=os.environ["SHOT"])
    g.fill("#hubRepo", "tester/khmer-lines"); g.fill("#hubToken", "hf_" + "b" * 20); g.click("#hubPush")
    expect(g.locator("#hubError")).to_be_visible()
    assert not hub.files
    g.fill("#hubToken", "hf_" + "a" * 20)
    g.click("#hubPush")
    expect(g.locator("#hubDone")).to_be_visible(timeout=60_000)
    expect(g.locator("#hubDoneText")).to_contain_text("The dataset has 3 lines in 1 Parquet file now. 1 page removed from Kraing.")
    assert hub.private is True and set(hub.files) == {"README.md", "kraing.json", "data/train-00000.parquet"} and hub.sent
    readme = hub.files["README.md"].decode()
    assert "Khmer Handwriting Lines" in readme and "1.jpg" not in readme and "| `train` | 3 |" in readme
    if way == "xet":
        a.errors[:] = [e for e in a.errors if "401" not in e and "404" not in e]
        return
    t = hub.rows()
    assert [r["text"] for r in t] == TEXTS and Image.open(io.BytesIO(t[0]["image"]["bytes"])).width > 300

    # the space is free again, and the next push goes into the same file
    with g.expect_navigation():
        g.locator("#hubDone button").click()
    expect(g.locator("#uploadDialog")).to_be_visible()
    expect(g.locator("#list button")).to_have_count(0)

    def review(name, texts, mark):
        upload(a, (name, photo(texts, mark)))
        g.locator("#list button").last.click()
        draw_lines(g, texts)
        g.click("#btnReview")
        expect(g.locator("#progressText")).to_contain_text(re.compile("[1-9] of . pages? reviewed"))

    def push(says, remove=True):
        g.click("#btnHub")
        expect(g.locator("#hubForm")).to_be_visible()
        expect(g.locator("#hubRepo")).to_have_value("tester/khmer-lines")
        g.locator("#hubRemove").set_checked(remove)
        g.click("#hubPush")
        expect(g.locator("#hubDone")).to_be_visible(timeout=60_000)
        expect(g.locator("#hubDoneText")).to_contain_text(says)

    review("2.jpg", TEXTS[:2], 7)
    push("The dataset has 5 lines in 1 Parquet file now.", remove=False)
    g.keyboard.press("Escape")
    assert [r["text"] for r in hub.rows()] == TEXTS + TEXTS[:2] and set(hub.files) == {"README.md", "kraing.json", "data/train-00000.parquet"}
    assert hub.commits[1] == f"{1:040d}"                   # refused by Hugging Face if somebody else pushed meanwhile
    push("Nothing new to add")                             # the same page again: not twice in the dataset, but the space is freed
    assert len(hub.commits) == 2 and len(hub.rows()) == 5
    with g.expect_navigation():
        g.locator("#hubDone button").click()
    expect(g.locator("#list button")).to_have_count(0)
    a.errors[:] = [e for e in a.errors if "401" not in e and "404" not in e]


def test_run_claude(people):
    """Upload, Run, Claude drafts, review: the way through the website."""
    a = people()
    g = a.page
    a.go("/tools")
    expect(g.locator(".connect-chip")).to_have_text("Connect Claude")
    ask = connect(a)
    a.go("/tools/handwriting")
    expect(g.locator(".connect-chip.on")).to_have_text("Claude connected")
    a.go("/handwriting?open=upload")
    g.set_input_files("#uploadFiles", [payload(f"{n}.jpg", photo(mark=n)) for n in (21, 22, 23)])
    g.click("#uploadGo")
    g.click("#uploadDraft")
    expect(g.locator("#claudeChip.on")).to_have_text("Claude connected")
    expect(g.locator("#claudeState")).to_contain_text("is connected")
    expect(g.locator("#claudeMany")).to_have_value("3")
    g.fill("#claudeMany", "2")
    link = urllib.parse.urlparse(g.get_attribute("#claudeRun", "href"))
    assert link.scheme == "claude-cli" and urllib.parse.parse_qs(link.query)["q"][0].startswith("Draft the next 2 pages in Kraing")
    if os.environ.get("SHOT"):
        g.wait_for_timeout(400); g.screenshot(path=os.environ["SHOT"])
    g.evaluate("addEventListener('click', (e) => { if (e.target.closest('#claudeRun')) e.preventDefault() })")      # there is no Claude Code here
    g.click("#claudeRun")
    expect(g.locator("#claudeState")).to_have_text("0 of 2 pages drafted.")
    names = []
    for n in range(2):
        page = ask("open_page")[1]
        names.append(page["page"])
        assert not ask("save_draft", page=page["page"], rev=page["rev"], lines=[{"box": [60, 80, 700, 170], "text": TEXTS[0]}])[3]
        expect(g.locator("#claudeState")).to_contain_text(["1 of 2 pages drafted", "Done: 2 pages drafted"][n])
    assert names[0].endswith("21.jpg")                     # also the page that is on the screen, if nobody has worked on it
    g.click("#claudeReview")
    expect(g.locator("#list button")).to_have_count(2)
    expect(g.locator("#lines textarea")).to_have_value(TEXTS[0])
    g.click("#btnReview")
    expect(g.locator("#progressText")).to_contain_text("1 of 3 pages reviewed")


def test_claude_drafts(people):
    a = people()
    g = a.page
    ask = connect(a)
    text, _, _, bad = ask("open_page")
    assert bad and "open Kraing" in text                  # no tab is open
    upload(a, ("1.jpg", photo()), ("2.jpg", photo(TEXTS[:1], 7)), ("big.jpg", photo(mark=8, size=(3024, 4032))))
    counts = ask("list_pages")[1]["counts"]
    assert counts["todo"] == 3
    draw_lines(g, TEXTS[:1])
    g.wait_for_timeout(500)
    _, page, pictures, bad = ask("open_page")              # not the page that the person works on
    assert not bad and page["page"].endswith("2.jpg")
    seen = Image.open(io.BytesIO(pictures[0]))
    assert seen.size == (page["photo"]["width"], page["photo"]["height"])
    assert Image.open(io.BytesIO(ask("zoom_page", page=page["page"], box=[50, 60, 400, 150])[2][0])).width > 300
    while g.locator("#btnUndo").is_enabled():
        g.click("#btnUndo")
    line = {"box": [60, 80, 700, 170], "text": TEXTS[0]}
    assert ask("save_draft", page=page["page"], rev=page["rev"] + 5, lines=[line])[3]
    assert not ask("save_draft", page=page["page"], rev=page["rev"], lines=[line])[3]
    expect(g.locator("#progressText")).to_contain_text("1 to review")
    g.locator("#list button").nth(1).click()
    expect(g.locator("#lines textarea")).to_have_value(TEXTS[0])
    g.click("#btnReview")
    expect(g.locator("#progressText")).to_contain_text("1 of 3 pages reviewed")
    _, again, _, _ = ask("open_page", page=page["page"])
    text, _, _, bad = ask("save_draft", page=page["page"], rev=again["rev"], lines=[line], replace=True)
    assert bad and "reviewed" in text                     # people's work is safe
    assert ask("open_page", page="../x")[3] and ask("search_pages", text="ស្រឡាញ់")[1]["pages"]
    big = ask("open_page", page="uploads/big.jpg")
    assert max(big[1]["photo"].values()) <= 1568
    b = people()                                          # another person's app sees another person's browser
    upload(b, ("mine.jpg", photo(mark=11)))
    assert ask("list_pages")[1]["counts"]["todo"] == 2

    # Claude Code works while the person is on another page of Kraing, and stops when it is disconnected
    a.go("/connect")
    expect(g.locator("main")).to_contain_text("Claude Code")
    assert not ask("list_pages")[3]
    g.get_by_role("button", name="Disconnect").click()
    g.wait_for_timeout(800)
    with pytest.raises(urllib.error.HTTPError) as e:
        ask("list_pages")
    assert e.value.code == 401


def test_speech(people):
    a = people()
    g = a.page
    ask = connect(a)
    a.go("/speech")
    g.locator(".speech-drop").wait_for()
    g.set_input_files("#speechFiles", [payload("My talk.wav", talk(32)), payload("notes.txt", b"x")])
    expect(g.locator(".speech-list li")).to_have_count(1)
    g.click(".speech-list a")
    boxes = g.locator(".clips textarea")
    boxes.first.wait_for()
    many = boxes.count()
    assert many >= 2
    boxes.nth(0).fill("សួរស្តី"); boxes.nth(0).press("Enter")
    expect(boxes.nth(1)).to_be_focused()
    boxes.nth(1).fill("អរគុន")
    expect(g.locator(".save-state")).to_contain_text("All changes saved", timeout=10_000)
    name = ask("list_recordings")[1]["recordings"][0]
    assert name["with_text"] == 2
    clips = ask("read_clips", recording=name["recording"])[1]["clips"]
    done = ask("correct_clips", recording=name["recording"], clips=[
        {"id": clips[0]["id"], "before": clips[0]["text"], "text": "សួស្តី"}, {"id": clips[1]["id"], "before": clips[1]["text"], "text": "អរគុណ"},
        {"id": 999, "before": "x", "text": "y"}])[1]
    assert done == {"corrected": 2, "not_changed": [999]}
    expect(boxes.nth(0)).to_have_value("សួស្តី")
    expect(g.locator(".clip-ai")).to_have_count(2)
    g.locator(".clip-ai").nth(1).get_by_role("button", name="Take back").click()
    g.locator(".clip-ai").first.get_by_role("button", name="Keep").click()
    expect(boxes.nth(1)).to_have_value("អរគុន")
    expect(g.locator(".save-state")).to_contain_text("All changes saved", timeout=10_000)
    g.wait_for_timeout(1200)
    a.go("/speech")
    expect(g.locator(".speech-list")).to_contain_text(f"2 of {many} clips with text")

    a.go("/speech?open=export")
    z = download(g, lambda: g.locator("dialog[open] button[type=submit]").click())
    meta = json.loads(z.read("My_talk/metadata.json"))
    assert [m["text"] for m in meta] == ["សួស្តី", "អរគុន"]
    with wave.open(io.BytesIO(z.read("My_talk/" + meta[0]["file"]))) as w:
        assert w.getframerate() == 16000 and abs(w.getnframes() / 16000 - meta[0]["duration"]) < .01
    g.get_by_role("button", name="Export").last.click()
    g.locator("dialog[open] input[type=radio]").nth(1).check()
    with g.expect_download() as d:
        g.locator("dialog[open] button[type=submit]").click()
    r = people("inspector")
    r.go("/speech")
    r.page.locator(".speech-drop").wait_for()
    r.page.set_input_files("#speechFiles", [payload("work.zip", Path(d.value.path()).read_bytes())])
    expect(r.page.locator(".speech-list")).to_contain_text(f"2 of {many} clips with text")

    hub = Hub(a, "basic")
    a.go("/speech?open=push")
    g.locator("dialog[open] input[type=password]").fill("hf_" + "a" * 20)
    g.get_by_label("Repo name").fill("tester/my-speech")
    g.locator("dialog[open] button[type=submit]").click()
    expect(g.locator("dialog[open]")).to_contain_text("Pushed privately", timeout=60_000)
    t = hub.rows()
    assert [x["text"] for x in t] == ["សួស្តី", "អរគុន"] and t[0]["audio"]["bytes"][:4] == b"RIFF"
    g.locator("dialog[open] button", has_text="Close").click()
    left = many - 2
    if left:                                               # the other clips of the recording are not finished
        expect(g.locator(".speech-list")).to_contain_text(f"0 of {left} clip")
        g.click(".speech-list a")
        for n in range(2, many):
            boxes.nth(n).fill(f"ខ្មែរ {n}")
        expect(g.locator(".save-state")).to_contain_text("All changes saved", timeout=10_000)
        g.wait_for_timeout(1200)
        a.go("/speech?open=push")
        g.locator("dialog[open] input[type=radio]").first.wait_for()
        expect(g.get_by_label("Repo name")).to_have_value("tester/my-speech")
        g.locator("dialog[open] button[type=submit]").click()
        expect(g.locator("dialog[open]")).to_contain_text(f"The dataset has {many} clips in 1 Parquet file now", timeout=60_000)
        g.locator("dialog[open] button", has_text="Close").click()
        assert len(hub.rows()) == many
    expect(g.locator(".speech-list")).to_have_count(0)     # everything is on Hugging Face: the space is free
    a.errors[:] = [e for e in a.errors if "404" not in e]


def plate(khmer, number, english, mark=1, size=(640, 400)):
    im = Image.new("RGB", (900, 700), (60, 60, 60))
    font = lambda n: ImageFont.truetype(str(ROOT / "hand/fonts/NotoSerifKhmer-400.ttf"), n)
    p = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(p)
    for y, text, n in [(30, khmer, 60), (130, number, 110), (300, english, 50)]:
        d.text((size[0] / 2, y), text, font=font(n), fill=(30, 40, 120), anchor="ma")
    im.paste(p, (100, 150))
    ImageDraw.Draw(im).rectangle((0, 690, mark, 699), fill="red")
    out = io.BytesIO()
    im.save(out, "JPEG")
    return out.getvalue()


def test_plates(people, chrome, site):
    """Photos of plates: add, Claude reads them, a person reviews, export, push, and the same work in another browser."""
    a = people()
    g = a.page
    ask = connect(a)
    a.go("/plates")
    g.locator(".speech-drop").wait_for()
    good = [plate("ភ្នំពេញ", "2A-8268", "PHNOM PENH", 1), plate("កំពត", "1L-8936", "KAMPOT", 2), plate("កែប", "2Q-5038", "KEP", 3)]
    g.set_input_files("#plateFiles", [payload("1.jpg", good[0]), payload("more.zip", zipped({"a/2.jpg": good[1], "a/3.jpg": good[2], "a/labels.txt": b"x"})), payload("again.jpg", good[0]), payload("x.txt", b"x")])
    expect(g.locator(".plate-grid li")).to_have_count(3)

    # drafts made outside of Kraing: only for photos that wait
    code = hashlib.sha256(good[2]).hexdigest()[:32]
    drafts = json.dumps({"photo": code, "plates": [{"bbox": [100, 150, 740, 550], "number": "2q.5038", "khmer": "កែប", "english": "Kep", "type": "civil"}]}) + "\n" + json.dumps({"photo": "0" * 32, "plates": []})
    g.set_input_files("#plateFiles", [payload("drafts.jsonl", drafts.encode())])
    expect(g.locator(".plate-tabs button", has_text="To review")).to_contain_text("1")
    g.locator(".plate-tabs button", has_text="To review").click()
    expect(g.locator(".plate-card")).to_contain_text("2Q-5038")
    g.get_by_role("button", name="Remove 3.jpg").click()
    g.locator("dialog[open]").get_by_role("button", name="Remove").click()
    expect(g.locator(".plate-tabs button", has_text="To review")).to_contain_text("0")
    g.set_input_files("#plateFiles", [payload("3.jpg", good[2])])
    expect(g.locator(".plate-tabs button", has_text="Not started")).to_contain_text("3")

    # Claude reads
    g.get_by_role("button", name="Run Claude").click()
    box = g.locator("dialog[open]")
    expect(box).to_contain_text("is connected")
    g.evaluate("addEventListener('click', (e) => { if (e.target.closest('#plateRun')) e.preventDefault() })")
    link = urllib.parse.urlparse(g.get_attribute("#plateRun", "href"))
    assert link.scheme == "claude-cli" and "next 3 license plate photos in Kraing" in urllib.parse.parse_qs(link.query)["q"][0]
    g.click("#plateRun")
    expect(box).to_contain_text("0 of 3 photos read")
    assert ask("list_plates")[1]["counts"]["todo"] == 3
    r = ask("open_plates", many=2)
    assert not r[3] and len(r[2]) == 2 and r[1]["name"] == "2.jpg"
    assert Image.open(io.BytesIO(r[2][0])).size == (900, 700)
    third = ask("open_plates")                             # not the two that were given just now
    assert len(third[2]) == 1 and third[1]["name"] == "3.jpg"
    first = [p for p in ask_all(ask, a) if p["name"] == "1.jpg"][0]
    where = [100, 150, 740, 550]
    assert Image.open(io.BytesIO(ask("zoom_plate", photo=first["photo"], box=where)[2][0])).width > 900
    done = ask("save_plates", photos=[
        {"photo": first["photo"], "rev": first["rev"], "plates": [{"box": where, "number": "2a·8268", "khmer": "ភ្នំពេញ", "english": "Phnom Penh"}]},
        {"photo": r[1]["photo"], "rev": r[1]["rev"], "plates": [{"box": where, "number": "1I-8936", "khmer": "កំពត", "english": "KAMPOT", "type": "civil", "uncertain": True}]},
        {"photo": third[1]["photo"], "rev": 99, "plates": []}])[1]
    assert done["saved"] == 2 and "changed" in done["not_saved"][0]["problem"]
    expect(box).to_contain_text("2 of 3 photos read")
    assert not ask("save_plates", photos=[{"photo": third[1]["photo"], "rev": third[1]["rev"], "plates": []}])[3]
    expect(box).to_contain_text("Done: 3 photos read")
    g.get_by_role("button", name="Review the drafts").click()
    expect(g.locator(".plate-grid li")).to_have_count(2)
    expect(g.locator(".plate-check")).to_have_count(1)
    if os.environ.get("SHOT"):
        g.wait_for_timeout(4000); g.screenshot(path=os.environ["SHOT"] + "-grid.png")

    # a plate Claude cannot read is red
    blind = ask("open_plates", photo=third[1]["photo"])[1]
    assert not ask("save_plates", photos=[{"photo": blind["photo"], "rev": blind["rev"], "plates": [{"box": where, "number": "", "khmer": "", "english": "", "type": "police"}]}])[3]
    expect(g.locator(".plate-card.plate-red")).to_have_count(1)
    g.get_by_label("Kind of plate").select_option("police")
    expect(g.locator(".plate-grid li")).to_have_count(1)
    g.get_by_label("Kind of plate").select_option("")
    g.locator(".plate-tabs button", has_text="Cannot read").click()
    expect(g.locator(".plate-grid li")).to_have_count(1)
    if os.environ.get("SHOT"):
        g.wait_for_timeout(500); g.screenshot(path=os.environ["SHOT"] + "-red.png")
    g.locator(".plate-card").click()
    expect(g.locator(".plate-say")).to_be_visible()
    expect(g.locator("#plateReviewed")).to_be_disabled()
    expect(g.get_by_label("Kind of plate")).to_have_value("police")
    g.get_by_role("button", name="No plate").click()
    g.locator(".plate-tabs button", has_text="To review").click()
    expect(g.locator(".plate-grid li")).to_have_count(2)

    # a person reviews
    g.locator(".plate-card").first.click()
    expect(g.get_by_label("Number")).to_have_value("2A-8268")
    expect(g.get_by_label("English text")).to_have_value("PHNOM PENH")
    if os.environ.get("SHOT"):
        g.wait_for_timeout(500); g.screenshot(path=os.environ["SHOT"] + "-edit.png")
    g.click("#plateReviewed")
    expect(g.get_by_label("Number")).to_have_value("1I-8936")
    g.get_by_label("Number").fill("1l-8936")
    expect(g.locator(".save-state")).to_contain_text("All changes saved")
    frame = g.locator(".plate-photo > div").bounding_box()
    k = frame["width"] / 900
    g.mouse.move(frame["x"] + 100 * k, frame["y"] + 150 * k); g.mouse.down(); g.mouse.move(frame["x"] + 600 * k, frame["y"] + 500 * k, steps=4); g.mouse.up()
    g.get_by_label("Number").press("Control+Enter")        # the change just now is saved too
    expect(g.locator(".plate-tabs [aria-pressed=true]")).to_contain_text("To review")
    g.get_by_role("button", name=re.compile("^No plate")).click()
    expect(g.locator(".plate-grid li")).to_have_count(1)   # the photo without a plate
    text, _, _, bad = ask("save_plates", photos=[{"photo": first["photo"], "rev": first["rev"] + 2, "plates": [], "replace": True}])
    assert bad and "reviewed" in text                      # people's work is safe

    # another browser of the same person
    expect(g.locator("#syncChip, .sync-chip").first).to_contain_text("Saved online", timeout=20_000)
    b = Person(chrome, site).sign_in(a.name, OWN)
    b.go("/plates?show=reviewed")
    expect(b.page.locator(".plate-grid li")).to_have_count(2, timeout=20_000)
    expect(b.page.locator(".plate-thumb img")).to_have_count(2, timeout=20_000)
    assert not b.errors
    b.context.close()

    a.go("/plates?open=export")
    z = download(g, lambda: g.locator("dialog[open]").get_by_role("button", name="Export").click())
    rows = [json.loads(x) for x in z.read("metadata.jsonl").decode().splitlines()]
    assert [r["number"] for r in rows] == ["2A-8268", "1L-8936"] and rows[0]["text"] == "ភ្នំពេញ\n2A-8268\nPHNOM PENH" and rows[0]["bbox"] == where and rows[0]["type"] == "civil"
    assert Image.open(io.BytesIO(z.read(rows[0]["file_name"]))).size == (640, 400)
    assert all(abs(x - y) <= 3 for x, y in zip(rows[1]["bbox"], [100, 150, 600, 500])) and z.read(rows[0]["photo"]) == good[0]

    hub = Hub(a, "basic")
    a.go("/plates?open=push")
    g.locator("dialog[open] input[type=password]").fill("hf_" + "a" * 20)
    g.get_by_label("Repo name").fill("tester/plates")
    g.locator("dialog[open] button[type=submit]").click()
    expect(g.locator("dialog[open]")).to_contain_text("Pushed privately: 2 plates", timeout=60_000)
    assert [x["number"] for x in hub.rows()] == ["2A-8268", "1L-8936"] and b"Cambodian License Plates" in hub.files["README.md"]
    g.locator("dialog[open] button", has_text="Close").click()
    expect(g.locator(".plate-tabs button", has_text="Reviewed")).to_contain_text("0")      # the space is free
    a.errors[:] = [e for e in a.errors if "404" not in e]


def ask_all(ask, p):
    """The photos as Claude sees them, by their code online."""
    return [ask("open_plates", photo=i)[1] for i in p.page.evaluate("""() => new Promise((ok) => indexedDB.databases().then(([d]) => { const r = indexedDB.open(d.name); r.onsuccess = () => { const q = r.result.transaction('plates').objectStore('plates').getAllKeys(); q.onsuccess = () => { r.result.close(); ok(q.result) } } }))""")]


def parcel_rows(site):
    """How many parts of package files are on the server now."""
    rows = 0
    for f in Path(site[1]).rglob("*.sqlite"):
        if "do" in f.parts and f.stat().st_size:
            with closing(sqlite3.connect(f)) as db:            # an open connection would keep the server from deleting
                if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'parts'").fetchone():
                    rows += db.execute("SELECT count(*) FROM parts").fetchone()[0]
    return rows


def test_packages(people, site):
    boss, dara = people("manager"), people()
    g, d = boss.page, dara.page
    upload(boss, *[(f"page_{n}.jpg", photo(mark=n)) for n in (31, 32, 33)])
    dara.go("/packages?tool=handwriting")
    expect(d.locator("main")).to_contain_text("No packages for you yet")
    expect(d.get_by_role("button", name="New package")).to_have_count(0)

    boss.go("/packages?tool=handwriting")
    g.get_by_role("button", name="New package").click()
    form = g.locator("dialog[open] form")
    expect(form).to_contain_text("Pages without text (3)")
    form.get_by_label("For").select_option(dara.name)
    form.get_by_label("Name of the package").fill("Batch one")
    form.get_by_label("How many pages").fill("2")
    if os.environ.get("SHOT"):
        g.screenshot(path=os.environ["SHOT"].replace(".png", "-new.png"))
    form.get_by_role("button", name="Send package").click()
    row = g.locator("[data-package='Batch one']")
    expect(row).to_contain_text(f"Waiting for {dara.name}", timeout=20_000)
    assert parcel_rows(site) == 1
    g.get_by_role("button", name="New package").click()         # what is with somebody is not offered again
    expect(form).to_contain_text("Pages without text (1)")
    g.keyboard.press("Escape")

    dara.go("/tools")
    d.get_by_role("link", name="1 package is waiting for you").click()
    mine = d.locator("[data-package='Batch one']")
    expect(mine).to_contain_text("2 pages, from " + boss.name)
    mine.get_by_role("button", name="Receive").click()
    expect(mine).to_contain_text("0 of 2 pages done", timeout=20_000)
    assert parcel_rows(site) == 0                              # nothing stays on the server
    mine.get_by_role("button", name="Open").click()
    draw_lines(d)
    with d.expect_response(lambda r: "/api/packages/" in r.url and r.request.method == "PATCH"):      # the sender sees it without any click
        d.click("#btnReview")
    boss.go("/packages?tool=handwriting")
    expect(row).to_contain_text("1 of 2 pages done")
    if os.environ.get("SHOT"):
        g.screenshot(path=os.environ["SHOT"])

    # both change the same page; closing the question loses nothing
    boss.go("/handwriting#uploads/page_31.jpg")
    expect(g.locator("#pageState")).not_to_be_empty()
    draw_lines(g, ["របស់ខ្ញុំ"])
    g.click("#btnSave")
    expect(g.locator("#unsaved")).to_be_empty()
    dara.go("/packages?tool=handwriting")
    mine.get_by_role("button", name="Send back").click()
    expect(d.locator("dialog[open]")).to_contain_text("1 page is not finished yet")
    d.locator("dialog[open]").get_by_role("button", name="Send back").click()
    expect(mine).to_contain_text("Sent back, waiting for", timeout=20_000)
    boss.go("/packages?tool=handwriting")
    row.get_by_role("button", name="Receive the work").click()
    ask = g.locator("dialog[open]")
    expect(ask).to_contain_text("You also changed 1 page")
    g.keyboard.press("Escape")
    expect(row).to_contain_text("has sent it back")
    assert parcel_rows(site) == 1
    row.get_by_role("button", name="Receive the work").click()
    ask.get_by_role("button", name="Use the work of").click()
    expect(row).to_contain_text("Finished", timeout=20_000)
    assert parcel_rows(site) == 0
    boss.go("/handwriting?show=reviewed")
    expect(g.locator("#progressText")).to_contain_text("1 of 3")
    expect(g.locator("#lines textarea").first).to_have_value(TEXTS[0])
    dara.go("/packages?tool=handwriting")
    expect(mine).to_contain_text("Finished")
    dara.go("/handwriting")                                    # the copies are gone from the other browser
    expect(d.locator("#listEmpty")).to_contain_text("No pages yet")

    # recordings travel the same way
    boss.go("/speech")
    g.locator(".speech-drop").wait_for()
    g.set_input_files("#speechFiles", [payload("Radio.wav", talk(32))])
    expect(g.locator(".speech-list li")).to_have_count(1)
    boss.go("/packages?tool=speech")
    g.get_by_role("button", name="New package").click()
    form.get_by_label("For").select_option(dara.name)
    form.get_by_label("Name of the package").fill("Radio")
    form.get_by_label("Radio.wav").check()
    form.get_by_role("button", name="Send package").click()
    row, mine = g.locator("[data-package='Radio']"), d.locator("[data-package='Radio']")
    expect(row).to_contain_text("Waiting for", timeout=20_000)
    dara.go("/packages?tool=speech")
    mine.get_by_role("button", name="Receive").click()
    expect(mine).to_contain_text("clips done", timeout=20_000)
    mine.get_by_role("button", name="Open").click()
    d.click(".speech-list a")
    d.locator(".clips textarea").first.fill("សួស្តី")
    expect(d.locator(".save-state")).to_contain_text("All changes saved", timeout=10_000)
    dara.go("/packages?tool=speech")
    expect(mine).to_contain_text("1 of ")
    mine.get_by_role("button", name="Send back").click()
    d.locator("dialog[open]").get_by_role("button", name="Send back").click()
    expect(mine).to_contain_text("Sent back", timeout=20_000)
    boss.go("/packages?tool=speech")
    row.get_by_role("button", name="Receive the work").click()
    expect(row).to_contain_text("Finished", timeout=20_000)
    boss.go("/speech")
    expect(g.locator(".speech-list")).to_contain_text("1 of ")
    dara.go("/packages?tool=speech")
    expect(mine).to_contain_text("Finished")
    dara.go("/speech")
    expect(d.locator(".speech-drop")).to_be_visible()
    expect(d.locator(".speech-list li")).to_have_count(0)
    assert parcel_rows(site) == 0


def test_phone(people):
    a = people(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    upload(a, ("1.jpg", photo()))
    for path in ["/", "/tools", "/tools/handwriting", "/handwriting", "/tools/speech", "/speech", "/plates", "/connect"]:
        a.go(path); a.page.wait_for_timeout(500)
        assert a.page.evaluate("document.documentElement.scrollWidth") <= 391, path


def test_the_server_keeps_work_apart(people, site):
    """The database holds accounts, connections, packages and the log, and no work. The work is in the Store of its person."""
    a, b = people(), people()
    upload(a, ("very_secret_name.jpg", photo()))
    draw_lines(a.page)
    a.page.click("#btnReview")
    expect(a.page.locator("#progressText")).to_contain_text("1 of 1")
    expect(a.page.locator("#syncChip")).to_have_text("Saved online", timeout=15_000)
    mine = a.api("GET", "/api/store?since=0&me=x")["items"]
    assert [i["data"]["lines"][0]["text"] for i in mine if i["kind"] == "page"] == [TEXTS[0]]
    assert b.api("GET", "/api/store?since=0&me=x")["items"] == []
    assert b.context.request.get(f"{b.url}/api/store/file/{mine[0]['key']}/0").status == 404
    tables, everything, d1 = set(), b"", b""
    for f in [f for f in Path(site[1]).rglob("*.sqlite") if f.stat().st_size and {"d1", "do"} & set(f.parts)]:
        raw = f.read_bytes() + (Path(str(f) + "-wal").read_bytes() if Path(str(f) + "-wal").exists() else b"")
        everything += raw
        if "d1" in f.parts:
            d1 += raw
            with closing(sqlite3.connect(f)) as db:
                tables |= {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {t for t in tables if not t.startswith(("_", "sqlite", "d1_"))} == {"users", "sessions", "connections", "tokens", "codes", "activity", "limits", "meta", "packages"}
    for word in ["very_secret_name", TEXTS[0], "My talk"]:
        assert word.encode() not in d1, word
    for word in ["hf_aaaa", PASSWORD, FIRST, OWN]:
        assert word.encode() not in everything, word


def test_same_work_in_every_browser(people, chrome, site):
    one = people()
    two = Person(chrome, site).sign_in(one.name, OWN)          # the same account, another browser
    a, b = one.page, two.page
    upload(one, *[(f"page_{n}.jpg", photo(mark=n)) for n in (41, 42, 43)])
    one.go("/handwriting#uploads/page_41.jpg")
    expect(a.locator("#pageState")).not_to_be_empty()
    draw_lines(a)
    a.click("#btnReview")
    expect(a.locator("#progressText")).to_contain_text("1 of 3")
    expect(a.locator("#syncChip")).to_have_text("Saved online", timeout=15_000)

    two.go("/handwriting?show=reviewed")                       # everything is there, also the photo
    expect(b.locator("#progressText")).to_contain_text("1 of 3", timeout=15_000)
    expect(b.locator("#lines textarea").first).to_have_value(TEXTS[0])
    expect(b.locator("#canvas")).not_to_have_attribute("width", "0")
    if os.environ.get("SHOT"):
        b.wait_for_timeout(500); b.screenshot(path=os.environ["SHOT"])

    b.locator("#lines textarea").first.fill("កែក្នុងកម្មវិធីទីពីរ")     # and changes go back
    b.click("#btnSave")
    expect(b.locator("#syncChip")).to_have_text("Saved online", timeout=15_000)
    b.wait_for_timeout(500)
    a.locator("#list button").first.click()
    expect(a.locator("#pageName")).to_have_text("Page 1")
    a.evaluate("dispatchEvent(new Event('focus'))")
    expect(a.locator("#lines textarea").first).to_have_value("កែក្នុងកម្មវិធីទីពីរ", timeout=15_000)

    # without internet both go on; the reviewed page wins over a newer one that is not reviewed
    two.go("/handwriting#uploads/page_42.jpg")
    expect(b.locator("#pageName")).to_have_text("Page 2")
    draw_lines(b, ["ពិនិត្យហើយ"])
    expect(b.locator(".crop.rough")).to_have_count(0, timeout=90_000)      # the program that cuts the lines is loaded
    two.context.set_offline(True)
    b.click("#btnReview")
    expect(b.locator("#syncChip")).to_have_text("Not saved online", timeout=15_000)
    a.locator("#list button").nth(1).click()
    expect(a.locator("#pageName")).to_have_text("Page 2")
    draw_lines(a, ["ព្រាង"])
    a.click("#btnSave")
    expect(a.locator("#syncChip")).to_have_text("Saved online", timeout=15_000)
    a.wait_for_timeout(2500)
    two.context.set_offline(False)
    two.go("/handwriting?show=reviewed")
    expect(b.locator("#progressText")).to_contain_text("2 of 3", timeout=15_000)
    expect(b.locator("#syncChip")).to_have_text("Saved online", timeout=15_000)
    b.wait_for_timeout(2500)
    a.evaluate("dispatchEvent(new Event('focus'))")
    expect(a.locator("#progressText")).to_contain_text("2 of 3", timeout=15_000)
    expect(a.locator("#lines textarea").first).to_have_value("ពិនិត្យហើយ", timeout=15_000)

    # recordings too; what is removed in one browser goes in the other
    one.go("/speech")
    a.locator(".speech-drop").wait_for()
    a.set_input_files("#speechFiles", [payload("News.wav", talk(32))])
    expect(a.locator(".speech-list li")).to_have_count(1)
    expect(a.locator(".sync-chip")).to_have_text("Saved online", timeout=15_000)
    a.wait_for_timeout(2500)
    two.go("/speech")
    b.locator(".speech-list a").click(timeout=20_000)
    b.locator(".clips textarea").first.fill("សួស្តី")
    expect(b.locator(".save-state")).to_contain_text("All changes saved", timeout=10_000)
    b.wait_for_timeout(2500)
    one.go("/speech")
    expect(a.locator(".speech-list")).to_contain_text("1 of ", timeout=15_000)
    a.get_by_role("button", name="Remove News.wav").click()
    a.locator("dialog[open]").get_by_role("button", name="Remove").click()
    expect(a.locator(".speech-list li")).to_have_count(0)
    a.wait_for_timeout(2500)
    two.go("/speech")
    expect(b.locator(".speech-list li")).to_have_count(0, timeout=15_000)
    two.context.close()
    assert not [e for e in two.errors if "ERR_INTERNET_DISCONNECTED" not in e and "WebSocket" not in e]
