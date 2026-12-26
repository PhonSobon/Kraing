"""All parts of Kraing running together, in a real browser. Uses made-up data in a temporary folder.

    cd frontend && npm ci && npx next build && cd ..      (once, and after a change of the web app)
    python -m pytest tests

Uses the ports 5100, 5200 and 3000, so stop Kraing first. Or use others: build the web app with API_URL and
HANDWRITING_URL of KRAING_TEST_PORTS=api,handwriting,web, and NEXT_DIST=.next-test to keep the build of a running Kraing. KRAING_REAL_ASR=1 also runs the real speech model.
"""
import base64
import hashlib
import io
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

pw = pytest.importorskip("playwright.sync_api")
expect = pw.expect
expect.set_options(timeout=20000)
ROOT = Path(__file__).resolve().parent.parent
API_PORT, HAND_PORT, WEB_PORT = (int(p) for p in os.environ.get("KRAING_TEST_PORTS", "5100,5200,3000").split(","))
WEB = f"http://localhost:{WEB_PORT}"
ADMIN, FIRST, OWN = "Chief#Key12", "Default#123", "Secret#123"


def photo(color="white", size=(600, 400)):
    img, b = Image.new("RGB", size, color), io.BytesIO()
    for y in range(60, 360, 60):
        ImageDraw.Draw(img).line((40, y, 400, y), fill="navy", width=5)
    img.save(b, "JPEG")
    return b.getvalue()


@pytest.fixture(scope="module")
def kraing(tmp_path_factory):
    if not (ROOT / "frontend/.next/BUILD_ID").exists():
        pytest.skip("build the web app first")
    for port in (API_PORT, HAND_PORT, WEB_PORT):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                pytest.skip(f"port {port} is in use: stop Kraing first")
    tmp = tmp_path_factory.mktemp("kraing")
    (tmp / "images").mkdir()
    for n in (1, 2):
        (tmp / f"images/{n}.jpg").write_bytes(photo(size=(600, 400 + n)))
    env = {**os.environ, "ASR_DATA_DIR": str(tmp / "data"), "DATABASE_URL": "sqlite:///" + (tmp / "app.db").as_posix(),
           "ADMIN_USERNAME": "admin", "ADMIN_PASSWORD": ADMIN, "SECRET_KEY": "test", "HOST": "127.0.0.1", "PORT": str(API_PORT),
           "KRAING_ENV": str(tmp / ".env"), "HF_TOKEN": "", "FLASK_DEBUG": "0", "NEXT_TELEMETRY_DISABLED": "1", "WEB_URL": WEB}
    cmds = [([sys.executable, "app.py"], "backend"),
            ([sys.executable, "-m", "hw_annotator", "serve", "--platform", f"http://127.0.0.1:{API_PORT}", "--port", str(HAND_PORT),
              "--images", str(tmp / "images"), "--work", str(tmp / "work")], "tools/handwriting"),
            ([shutil.which("node"), "node_modules/next/dist/bin/next", "start", "-p", str(WEB_PORT), "-H", "127.0.0.1"], "frontend")]
    log = (tmp / "log.txt").open("wb")
    procs = [subprocess.Popen(c, cwd=ROOT / d, env=env, stdout=log, stderr=log) for c, d in cmds]
    try:
        for url in (WEB + "/api/auth/me", WEB + "/handwriting"):
            for _ in range(120):
                try:
                    urllib.request.urlopen(url, timeout=5)
                    break
                except (urllib.error.URLError, OSError):
                    time.sleep(0.5)
            else:
                raise AssertionError("not started:\n" + (tmp / "log.txt").read_text(errors="replace")[-3000:])
        yield tmp
    finally:
        for p in procs:
            p.kill()
        for p in procs:
            p.wait(10)
        log.close()


@pytest.fixture(scope="module")
def browser():
    with pw.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def sign_in(browser, name, password, problems, **kw):
    ctx = browser.new_context(viewport=kw.pop("viewport", {"width": 1366, "height": 768}), **kw)
    ctx.set_default_timeout(20000)
    page = ctx.new_page()
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.on("console", lambda m: problems.append(m.text) if "Content Security" in m.text else None)
    page.goto(WEB + "/login")
    page.locator("#lgUser").fill(name)
    page.locator("#lgPass").fill(password)
    page.locator("#lgOk").click()
    return page


def shot(page, name):
    if folder := os.environ.get("KRAING_SHOTS"):
        page.wait_for_timeout(900)
        page.screenshot(path=str(Path(folder) / f"{name}.png"))


def no_sideways_scroll(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def test_admin_uses_both_tools(kraing, browser):
    problems = []
    page = sign_in(browser, "admin", ADMIN, problems)
    page.wait_for_url("**/tools")
    hand = page.locator('[data-tool="handwriting"]')
    expect(hand).to_contain_text("0 pages to review")
    expect(page.locator('[data-tool="speech"]')).to_contain_text("No tasks yet")
    no_sideways_scroll(page)
    shot(page, "tools")

    # Handwriting shows its own features, in the page and in the menu, and none of Speech
    hand.click()
    page.wait_for_url("**/tools/handwriting")
    expect(page.locator(".features li")).to_have_count(8)
    expect(page.locator(".nav-sub")).to_have_count(1)
    expect(page.locator(".nav-sub a")).to_have_count(8)
    shot(page, "handwriting_features")
    # each link opens its own window of the tool
    for name, window in (("Run draft pages", "#batchDialog"), ("Moved-out pages", "#removedDialog"), ("Export", "#exportDialog"),
                         ("Push to Hugging Face", "#hubDialog"), ("Upload pages", "#uploadDialog")):
        page.locator(".features").get_by_role("link", name=name).click()
        page.wait_for_url("**/handwriting**")
        expect(page.locator(window)).to_be_visible()
        if window != "#uploadDialog":
            page.go_back()
            page.wait_for_url("**/tools/handwriting")
    shot(page, "upload_empty")
    page.locator("#uploadDialog [data-close]").first.click()
    expect(page.locator("#list li")).to_have_count(2)
    for _ in range(200):
        if page.evaluate("img.naturalWidth > 0"):
            break
        page.wait_for_timeout(50)
    assert page.evaluate("document.fonts.check('15px \"Kantumruy Pro\"')")
    # a file of 12 MB goes through the web app whole
    page.locator("#btnUpload").click()
    big = photo("lightyellow", (800, 600)) + b"\0" * 12_000_000
    page.locator("#uploadFiles").set_input_files({"name": "new.jpg", "mimeType": "image/jpeg", "buffer": big})
    shot(page, "upload_chosen")
    page.locator("#uploadGo").click()
    expect(page.locator("#uploadText")).to_contain_text("1 page added")
    shot(page, "upload_done")
    assert (kraing / "images/uploads/new.jpg").stat().st_size == len(big)
    page.locator("#uploadDialog [data-close]").click()
    # draw a line, write its text, save, reload
    r = page.locator("#canvas").bounding_box()
    page.mouse.move(r["x"] + 30, r["y"] + 40)
    page.mouse.down()
    page.mouse.move(r["x"] + 330, r["y"] + 90, steps=4)
    page.mouse.up()
    page.get_by_label("Text of line 1", exact=True).fill("អក្សរខ្មែរ")
    page.locator("#btnSave").click()
    expect(page.locator("#toast")).to_contain_text("Saved")
    shot(page, "handwriting")
    page.reload()
    expect(page.get_by_label("Text of line 1", exact=True)).to_have_value("អក្សរខ្មែរ")
    no_sideways_scroll(page)
    # the same menu is in the handwriting tool: every feature under it can be clicked, without loading the page again
    page.evaluate("window.same = true")
    menu = page.locator("#menuDialog")
    for name, window in (("Export", "#exportDialog"), ("Moved-out pages", "#removedDialog"), ("Upload pages", "#uploadDialog"),
                         ("Run draft pages", "#batchDialog"), ("Push to Hugging Face", "#hubDialog")):
        page.get_by_role("button", name="Menu", exact=True).click()
        menu.get_by_role("link", name=name).click()
        expect(menu).to_be_hidden()
        expect(page.locator(window)).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator(window)).to_be_hidden()
    page.get_by_role("button", name="Menu", exact=True).click()
    menu.get_by_role("link", name="Review pages").click()
    expect(page.locator("#list li")).to_have_count(1)
    page.get_by_role("button", name="Menu", exact=True).click()
    expect(menu.locator("[aria-current]")).to_have_text("Review pages")
    menu.locator("summary", has_text="Handwriting").click()                      # a second click closes the list
    expect(menu.get_by_role("link", name="Export")).to_be_hidden()
    menu.locator("summary", has_text="Speech").click()
    expect(menu.get_by_role("link", name="Upload and cut audio")).to_be_visible()
    shot(page, "handwriting_menu")
    assert page.evaluate("window.same")
    menu.locator("summary", has_text="Handwriting").click()
    menu.get_by_role("link", name="Reviewed pages").click()
    expect(page.locator("#toast")).to_contain_text("No pages here")
    page.goto(WEB + "/tools/handwriting")
    expect(page.locator(".features li").first).to_contain_text("1")          # the page drawn above waits for review
    page.locator(".features").get_by_role("link", name="Review pages").click()
    page.wait_for_url("**/handwriting**")
    expect(page.locator("#list li")).to_have_count(1)
    page.get_by_role("button", name="Menu", exact=True).click()
    menu.get_by_role("link", name="All tools").click()
    page.wait_for_url("**/tools")
    # a click on a tool in the menu opens its list, another click closes it, and the page stays
    speech = page.locator(".side-menu").get_by_role("button", name="Speech")
    expect(speech).to_have_attribute("aria-expanded", "false")
    speech.click()
    expect(page.locator(".nav-sub a")).to_have_count(6)
    speech.click()
    expect(page.locator(".nav-sub a")).to_have_count(0)
    assert page.url.endswith("/tools")
    # Speech: its features, and the menu marks the one that is open
    page.locator('[data-tool="speech"]').click()
    page.wait_for_url("**/tools/speech")
    expect(page.locator(".features li")).to_have_count(6)
    expect(page.locator(".sidebar")).not_to_contain_text("Review pages")
    ends = page.locator(".features li > a > .i:last-child").evaluate_all("l => l.map(e => Math.round(e.getBoundingClientRect().right))")
    assert len(ends) == 6 and len(set(ends)) == 1                             # the arrows stand in one column
    shot(page, "speech_features")
    for name, path, title in (("Upload and cut audio", "/upload", "Upload and cut audio"), ("Load from a folder", "/upload?from=folder", "Load from a folder"),
                              ("Load from Hugging Face", "/upload?from=hub", "Load from Hugging Face"), ("Duplicates", "/duplicates", "Duplicates"),
                              ("Progress", "/dashboard", "Progress"), ("Tasks", "/tasks", "Tasks")):
        page.locator(".nav-sub").get_by_role("link", name=name, exact=True).click()
        page.wait_for_url("**" + path.replace("?", "[?]") if "?" not in path else lambda u, p=path: u.endswith(p))
        expect(page.locator(".nav-sub .on")).to_have_text(name)
        expect(page.locator("main h2").first).to_contain_text(title)
        no_sideways_scroll(page)
        if "folder" in path:
            shot(page, "speech_folder")
    shot(page, "speech")
    assert not problems


def test_connect_your_own_ai(kraing, browser):
    """An app registers, the person signs in and allows it in the browser, the app drafts a page, and is disconnected."""
    problems, back = [], "http://localhost:9/callback"
    app = browser.new_context().request
    say = lambda token=None, **m: app.post(WEB + "/mcp", data={"jsonrpc": "2.0", "id": 1, **m},
                                           headers={"Authorization": f"Bearer {token}"} if token else {})
    r = say(method="tools/list")
    where = re.search(r'resource_metadata="([^"]+)"', r.headers["www-authenticate"])[1]
    assert r.status == 401 and where == WEB + "/.well-known/oauth-protected-resource/mcp"
    assert app.get(where).json() == {**app.get(where).json(), "resource": WEB + "/mcp", "authorization_servers": [WEB]}
    meta = app.get(WEB + "/.well-known/oauth-authorization-server").json()
    client = app.post(meta["registration_endpoint"], data={"client_name": "Claude Code", "redirect_uris": [back]}).json()["client_id"]
    proof = "p" * 64
    challenge = base64.urlsafe_b64encode(hashlib.sha256(proof.encode()).digest()).rstrip(b"=").decode()
    link = meta["authorization_endpoint"] + "?" + urllib.parse.urlencode({
        "response_type": "code", "client_id": client, "redirect_uri": back, "state": "abc", "code_challenge": challenge,
        "code_challenge_method": "S256", "resource": WEB + "/mcp"})

    ctx = browser.new_context(viewport={"width": 1366, "height": 768})
    ctx.set_default_timeout(20000)
    came = []
    ctx.route("http://localhost:9/**", lambda route: (came.append(route.request.url), route.fulfill(body="done")))
    page = ctx.new_page()
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(link)
    page.wait_for_url("**/login?next=**")
    page.locator("#lgUser").fill("admin")
    page.locator("#lgPass").fill(ADMIN)
    page.locator("#lgOk").click()
    expect(page.locator("h1")).to_have_text("Connect Claude Code?")
    shot(page, "allow")
    page.get_by_role("button", name="Allow").click()
    page.wait_for_url("http://localhost:9/**")
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(came[-1]).query)
    assert q["state"] == ["abc"] and q["iss"] == [WEB]
    token = app.post(meta["token_endpoint"], form={"grant_type": "authorization_code", "code": q["code"][0], "client_id": client,
                                                   "redirect_uri": back, "code_verifier": proof}).json()["access_token"]
    use = lambda name, **a: say(token, method="tools/call", params={"name": name, "arguments": a}).json()["result"]
    got = use("open_page", page="2.jpg")["content"]
    assert got[0]["type"] == "image" and '"rev": 0' in got[1]["text"]
    assert not use("save_draft", page="2.jpg", rev=0, lines=[{"box": [30, 50, 410, 70], "text": "សាលារៀន"}])["isError"]
    page.goto(WEB + "/handwriting#2.jpg")
    expect(page.get_by_label("Text of line 1", exact=True)).to_have_value("សាលារៀន")

    page.goto(WEB + "/tools/handwriting")
    page.locator(".features").get_by_role("link", name="Connect your AI").click()
    page.wait_for_url("**/connect")
    expect(page.locator(".connect-steps")).to_contain_text(f"claude mcp add --transport http --scope user kraing {WEB}/mcp")
    expect(page.locator(".nav-sub .on")).to_have_text("Connect your AI")
    expect(page.locator(".connect-list li")).to_have_count(1)
    shot(page, "connect")
    page.get_by_role("button", name="ChatGPT").click()
    expect(page.locator(".connect")).to_contain_text("needs the internet address")
    page.set_viewport_size({"width": 390, "height": 800})
    page.get_by_role("button", name="Codex").click()
    no_sideways_scroll(page)
    shot(page, "connect_phone")
    page.get_by_role("button", name="Disconnect").click()
    expect(page.locator(".connect-list")).to_have_count(0)
    assert say(token, method="tools/list").status == 401
    # a changed link gives no Allow button, and no other address can be opened after the sign-in
    page.goto(link.replace("localhost%3A9", "evil.example"))
    expect(page.get_by_role("alert").first).to_contain_text("not the one it registered")
    expect(page.get_by_role("button", name="Allow")).to_have_count(0)
    page.goto(WEB + "/login?next=//evil.example")
    page.wait_for_url("**/tools")
    assert not problems


def test_http_from_the_internet_becomes_https(kraing):
    import http.client
    def get(path, **h):
        c = http.client.HTTPConnection("127.0.0.1", WEB_PORT, timeout=20)
        c.request("GET", path, headers={"Host": "kraing.example", **h})
        r = c.getresponse()
        return r.status, r.getheader("Location")
    assert get("/login?a=1", **{"CF-Visitor": '{"scheme":"http"}'}) == (307, "https://kraing.example/login?a=1")
    assert get("/api/auth/me", **{"CF-Visitor": '{"scheme":"http"}'})[0] == 307
    assert get("/login", **{"CF-Visitor": '{"scheme":"https"}'})[0] == 200 and get("/login")[0] == 200


def test_reviewer_and_visitor(kraing, browser):
    problems = []
    admin = sign_in(browser, "admin", ADMIN, problems)
    admin.wait_for_url("**/tools")
    made = admin.request.post(WEB + "/api/users", data={"username": "dara", "password": FIRST, "role": "annotator", "name": "Dara"})
    assert made.status == 201, made.text()
    api = browser.new_context().request
    assert api.post(WEB + "/api/auth/login", data={"username": "dara", "password": FIRST}).ok
    # still on the first password: not into the handwriting tool either
    assert api.get(WEB + "/handwriting/api/images").status == 401
    assert api.post(WEB + "/api/auth/password", data={"current": FIRST, "new": OWN}).ok

    page = sign_in(browser, "dara", OWN, problems)
    page.wait_for_url("**/tools")
    page.locator('[data-tool="speech"]').click()
    expect(page.locator(".features li")).to_have_count(1)                     # an annotator sees only what they may do
    page.goto(WEB + "/tools/admin")
    page.wait_for_url("**/tools")
    page.locator('[data-tool="handwriting"]').click()
    expect(page.locator(".features li")).to_have_count(3)
    page.goto(WEB + "/handwriting?open=upload")
    expect(page.locator("#whoAmI")).to_have_text("Signed in as dara")
    expect(page.locator("#uploadDialog")).to_be_hidden()
    for hidden in ("#btnUpload", "#btnBatch", "#btnHub", "#btnMove"):
        expect(page.locator(hidden)).to_be_hidden()
    assert page.request.post(WEB + "/handwriting/api/export").status == 403
    # signed out: the tool sends the person to the sign-in page
    page.request.post(WEB + "/api/auth/logout")
    page.wait_for_timeout(5500)
    page.goto(WEB + "/handwriting")
    page.wait_for_url("**/login")
    visitor = browser.new_context().request
    assert visitor.get(WEB + "/handwriting/api/images").status == 401
    assert visitor.get(f"http://127.0.0.1:{HAND_PORT}/api/images").status == 401
    evil = admin.request.post(WEB + "/handwriting/api/export", headers={"Origin": "https://evil.example"})
    assert evil.status == 403
    assert not problems


def test_speech_from_annotator_to_reviewer(kraing, browser):
    """One package: the start page leads to it, the annotator completes it, the reviewer returns it, then accepts it."""
    problems = []
    admin = browser.new_context().request
    assert admin.post(WEB + "/api/auth/login", data={"username": "admin", "password": ADMIN}).ok
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", ""))
        w.writeframes(b"\0\x10" * 32000)
    audio = admin.post(WEB + "/api/audios", multipart={"audio": {"name": "talk.wav", "mimeType": "audio/wav", "buffer": b.getvalue()}}).json()
    for name, role in (("vanna", "annotator"), ("rith", "inspector")):
        assert admin.post(WEB + "/api/users", data={"username": name, "password": FIRST, "role": role, "name": name.title()}).status == 201
        own = browser.new_context().request
        assert own.post(WEB + "/api/auth/login", data={"username": name, "password": FIRST}).ok
        assert own.post(WEB + "/api/auth/password", data={"current": FIRST, "new": OWN}).ok
    made = admin.post(WEB + "/api/tasks", data={"name": "Morning talk", "audio_ids": [audio["id"]],
                                                "members": {"annotator": ["vanna"], "inspector": ["rith"]}})
    assert made.ok, made.text()

    page = sign_in(browser, "vanna", OWN, problems)
    page.wait_for_url("**/tools")
    expect(page.locator('[data-tool="speech"]')).to_contain_text("1 package to annotate")
    page.get_by_role("link", name="Morning talk").click()
    page.get_by_role("button", name="Annotate next").click()
    text = page.get_by_label("Text of segment 1", exact=True)
    expect(text).to_be_visible()
    # on a laptop the text can be read and written without scrolling
    box, foot = text.bounding_box(), page.locator(".pkg-foot").bounding_box()
    assert box["y"] + box["height"] <= foot["y"], (box, foot)
    text.fill("សួស្តី ប្រទេសកម្ពុជា")
    expect(page.get_by_label("Normalized text of segment 1")).not_to_have_value("")
    expect(page.locator(".pkg-need")).to_contain_text("Still needed: Narrator: age group, gender, native speaker")
    page.get_by_label("Age group").select_option("18-35")
    page.get_by_label("Female").check()
    page.get_by_role("group", name="Native speaker").get_by_label("Yes").check()
    page.get_by_label("Accent").fill("Phnom Penh")
    page.locator("label.fld", has_text=re.compile("^Topic(?! in detail)")).locator("select").select_option(label="News and media")
    page.get_by_label("Speaking style").select_option("Read")
    expect(page.locator(".pkg-need")).to_have_text("Everything is filled in.")
    no_sideways_scroll(page)
    shot(page, "speech_package")
    page.get_by_role("button", name="Complete", exact=True).click()
    expect(page.get_by_role("tab", name="To review")).to_contain_text("1")
    expect(page.locator(".save-state")).to_contain_text("saved")

    check = sign_in(browser, "rith", OWN, problems)
    check.wait_for_url("**/tools")
    check.get_by_role("link", name="Morning talk").click()
    check.get_by_role("button", name="Review next").click()
    check.get_by_role("button", name="Return to annotator").click()
    window = check.get_by_role("dialog")
    window.get_by_role("button", name="Return to annotator").click()
    expect(window.get_by_role("alert")).to_have_text("Write what the annotator has to fix.")
    window.get_by_label("What has to be fixed").fill("សូមស្តាប់ម្តងទៀត")
    window.get_by_role("button", name="Return to annotator").click()
    expect(check.get_by_text("Nothing to review yet.")).to_be_visible()

    page.goto(WEB + "/tools")
    expect(page.locator(".features")).to_contain_text("1 returned to you")
    page.get_by_role("link", name="Morning talk").click()
    expect(page.locator(".pkg-table")).to_contain_text("សូមស្តាប់ម្តងទៀត")
    page.get_by_role("button", name="Annotate next").click()
    expect(page.locator(".review-bar")).to_contain_text("សូមស្តាប់ម្តងទៀត")
    expect(page.locator("details.fold summary")).to_contain_text("News and media")            # already filled in: closed
    page.get_by_role("button", name="Complete again").click()
    expect(page.get_by_role("tab", name="To review")).to_contain_text("1")
    expect(page.locator(".save-state")).to_contain_text("saved")

    check.reload()
    check.get_by_role("button", name="Review next").click()
    check.get_by_role("button", name="Accept").click()
    expect(check.get_by_role("tab", name="Done")).to_contain_text("1")
    # phone: the text is as wide as the screen allows
    page.reload()
    page.set_viewport_size({"width": 390, "height": 844})
    page.get_by_role("tab", name="Done").click()
    page.get_by_role("button", name="View talk_0001").click()
    shot(page, "speech_package_phone")
    assert page.get_by_label("Text of segment 1", exact=True).bounding_box()["width"] > 300
    no_sideways_scroll(page)
    assert not problems


def test_admin_menus(kraing, browser):
    """The actions behind More and Manage, and adding a user in a window."""
    problems = []
    page = sign_in(browser, "admin", ADMIN, problems)
    page.wait_for_url("**/tools")
    page.goto(WEB + "/users")
    page.get_by_role("button", name="Add user").click()
    window = page.get_by_role("dialog")
    window.get_by_label("User name").fill("mony")
    window.get_by_label("First password").fill(FIRST)
    window.get_by_role("button", name="Add user").click()
    row = page.locator("tr", has_text="mony")
    expect(row).to_contain_text("First password not changed yet")
    row.get_by_role("button", name="Manage").click()
    expect(row.get_by_role("button", name="Delete")).to_be_visible()
    page.keyboard.press("Escape")
    expect(row.get_by_role("button", name="Delete")).to_be_hidden()
    row.get_by_role("button", name="Manage").click()
    row.get_by_role("button", name="See activity").click()
    page.wait_for_url("**/activity?user=mony")
    no_sideways_scroll(page)
    page.goto(WEB + "/tasks")
    page.get_by_text("Morning talk").first.click()
    page.get_by_role("button", name="More").click()
    page.get_by_role("button", name="Members").click()
    expect(page.get_by_role("dialog")).to_contain_text("Vanna")
    assert not problems


def test_home_login_phone_and_dark(kraing, browser):
    problems = []
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    asked = []
    page.on("request", lambda r: asked.append(r.url))
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(WEB)
    page.wait_for_url("**/login")
    expect(page.locator("#lgUser")).to_be_visible()
    shot(page, "login")
    # only the logo, two boxes and the button
    assert page.locator("main.auth").inner_text().split() == ["ក្រាំង", "User", "name", "Password", "Sign", "in"]
    page.set_viewport_size({"width": 390, "height": 844})
    no_sideways_scroll(page)
    shot(page, "login_phone")
    page.evaluate("document.documentElement.dataset.theme = 'dark'")
    page.locator("#lgUser").fill("nobody")
    page.locator("#lgPass").fill("Wrong#123")
    page.locator("#lgOk").click()
    expect(page.get_by_role("alert").first).not_to_be_empty()
    shot(page, "login_error_dark")
    assert all(u.startswith((WEB, "data:", "blob:")) for u in asked), "something is loaded from another website"
    phone = sign_in(browser, "admin", ADMIN, problems, viewport={"width": 390, "height": 844}, color_scheme="dark")
    phone.wait_for_url("**/tools")
    expect(phone.locator('[data-tool="handwriting"]')).to_contain_text("to review")
    no_sideways_scroll(phone)
    shot(phone, "phone")
    phone.locator('[data-tool="handwriting"]').click()
    expect(phone.locator(".features li")).to_have_count(8)
    no_sideways_scroll(phone)
    shot(phone, "phone_features")
    phone.set_viewport_size({"width": 1366, "height": 768})
    phone.evaluate("document.documentElement.dataset.theme = 'dark'")
    shot(phone, "dark")
    for width in (1366, 390):
        phone.set_viewport_size({"width": width, "height": 800})
        for path in ("/dashboard", "/upload", "/users", "/activity", "/tasks", "/duplicates"):
            phone.goto(WEB + path)
            expect(phone.locator("main h2").first).to_be_visible()
            phone.wait_for_load_state("networkidle")
            no_sideways_scroll(phone)
            shot(phone, f"{path[1:]}_{width}")
    assert not problems


@pytest.mark.skipif(not os.environ.get("KRAING_REAL_ASR"), reason="KRAING_REAL_ASR is not set")
def test_real_speech(kraing, browser):
    req = browser.new_context().request
    assert req.post(WEB + "/api/auth/login", data={"username": "admin", "password": ADMIN}).ok
    b = io.BytesIO()
    if src := os.environ.get("KRAING_WAV"):
        b = io.BytesIO(Path(src).read_bytes())
    else:
        with wave.open(b, "wb") as w:
            w.setparams((1, 2, 16000, 0, "NONE", ""))
            w.writeframes(b"\0\0" * 32000)
    up = req.post(WEB + "/api/audios", multipart={"audio": {"name": "a.wav", "mimeType": "audio/wav", "buffer": b.getvalue()}})
    assert up.status == 201, up.text()
    r = req.post(WEB + f"/api/audios/{up.json()['id']}/transcribe", data={"start": 0, "end": 4}, timeout=120000)
    assert r.ok, r.text()
    if os.environ.get("KRAING_WAV"):
        assert re.search("[ក-៿]", r.json()["text"]) and r.json()["words"]
