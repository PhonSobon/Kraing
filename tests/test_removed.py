"""Moving pages out of the dataset and back, sorting math pages while drafting, and searching the text."""
import json
import subprocess

import pytest
from conftest import KM, make_page
from test_api import wait_job

from hw_annotator.autoannotate import annotate_batch, annotate_one
from hw_annotator.claude_engine import ClaudeCodeEngine


def ids(api):
    return [i["id"] for i in api.get("/api/images").json()["items"]]


def test_out_and_back_keeps_photo_and_lines(api, env):
    env.seed("set/4.jpg", status="reviewed", texts=("a", "b"))
    photo = (env.images / "set/4.jpg").read_bytes()
    r = api.post("/api/move-out/set/4.jpg", json={"folder": "math_science"})
    assert r.json() == {"id": "set/math_science/4.jpg"} and "set/4.jpg" not in ids(api)
    assert not (env.images / "set/4.jpg").exists()
    assert api.get("/api/removed").json()["items"] == [{"id": "set/math_science/4.jpg", "folder": "math_science"}]
    assert api.get("/api/thumb/set/math_science/4.jpg").headers["content-type"] == "image/jpeg"
    assert not list(env.store.ann_dir.glob("*.json"))
    r = api.post("/api/bring-back/set/math_science/4.jpg")
    assert r.json() == {"id": "set/4.jpg"} and "set/4.jpg" in ids(api)
    assert (env.images / "set/4.jpg").read_bytes() == photo
    page = api.get("/api/annotation/set/4.jpg").json()
    assert page["status"] == "reviewed" and [l["text"] for l in page["lines"]] == ["a", "b"] and page["image"] == "set/4.jpg"


def test_a_new_photo_with_the_same_name_is_separate(api, env):
    env.seed("1.jpg", texts=("old",))
    api.post("/api/move-out/1.jpg", json={"folder": "not_handwriting"})
    make_page(env.images / "1.jpg", (700, 500))
    api.get("/api/images?refresh=true")
    assert api.get("/api/annotation/1.jpg").json()["lines"] == []
    env.seed("1.jpg", texts=("new",))
    assert api.post("/api/move-out/1.jpg", json={"folder": "not_handwriting"}).json()["id"] == "not_handwriting/1 (2).jpg"
    assert api.post("/api/bring-back/not_handwriting/1.jpg").json()["id"] == "1.jpg"
    assert api.post("/api/bring-back/not_handwriting/1 (2).jpg").json()["id"] == "1 (2).jpg"
    assert env.texts("1.jpg") == ["old"] and env.texts("1 (2).jpg") == ["new"]


def test_bad_moves_are_refused(api, env):
    for folder in ("..", "x", None, "_duplicates"):
        assert api.post("/api/move-out/1.jpg", json={"folder": folder}).status_code == 400
    assert api.post("/api/move-out/nothing.jpg", json={"folder": "math_science"}).status_code == 404
    assert api.post("/api/bring-back/1.jpg").status_code == 400
    moved = api.post("/api/move-out/1.jpg", json={"folder": "math_science"}).json()["id"]
    assert api.post("/api/move-out/" + moved, json={"folder": "math_science"}).status_code == 400
    assert api.post("/api/bring-back/..%2Fsecret.jpg").status_code == 404


def test_a_failed_move_leaves_everything_in_place(env, monkeypatch):
    env.seed("1.jpg", texts=("a",))
    from pathlib import Path
    monkeypatch.setattr(Path, "replace", lambda *a: (_ for _ in ()).throw(PermissionError()))
    with pytest.raises(OSError):
        env.store.move_out("1.jpg", "math_science")
    monkeypatch.undo()
    assert (env.images / "1.jpg").exists() and env.texts("1.jpg") == ["a"]


def test_run_moves_math_pages_out(api, env):
    env.claude.math = {"2.jpg", "3.jpg"}
    env.seed("3.jpg", status="error")  # has lines: never moved
    api.post("/api/auto-batch?every=true")
    assert wait_job(api)["counts"]["moved"] == 1
    assert "2.jpg" not in ids(api) and (env.images / "math_science/2.jpg").exists()
    assert env.store.status_of("3.jpg") == "auto" and env.store.status_of("1.jpg") == "auto"


def test_run_can_keep_math_pages(api, env):
    env.claude.math = {"2.jpg"}
    api.post("/api/auto-batch?every=true&sort=false")
    wait_job(api)
    assert env.store.status_of("2.jpg") == "auto"


def test_one_page_by_hand_is_never_moved(api, env):
    env.claude.math = {"2.jpg"}
    assert api.post("/api/auto/2.jpg").json()["status"] == "auto"


def test_open_math_page_is_skipped_with_a_note(api, env):
    env.claude.math = {"2.jpg"}
    api.post("/api/here", json={"image": "2.jpg"})
    api.post("/api/auto-batch?every=true")
    wait_job(api)
    page = api.get("/api/annotation/2.jpg").json()
    assert page["status"] == "skipped" and "math" in page["note"]
    assert "note" not in api.put("/api/annotation/2.jpg", json=page).json()


def test_page_edited_or_moved_while_claude_reads(env):
    env.claude.math = {"1.jpg"}
    env.claude.during = lambda p: env.seed("1.jpg", texts=("mine",)) if p.name == "1.jpg" else (
        env.store.move_out("2.jpg", "math_science") if p.name == "2.jpg" else None)
    counts = annotate_batch(env.store, env.claude, sort=True, log=lambda m: None)
    assert env.texts("1.jpg") == ["mine"] and counts["kept"] == 2 and counts["error"] == 0


def test_moved_pages_are_not_exported(api, env):
    env.seed("1.jpg", status="reviewed", texts=("a",))
    env.seed("2.jpg", status="reviewed", texts=("b",))
    api.post("/api/move-out/1.jpg", json={"folder": "math_science"})
    assert api.post("/api/export").json()["pages"] == 1


def test_claude_is_asked_to_sort_only_in_runs(env, monkeypatch):
    asked = []

    def run(cmd, **kw):
        asked.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, json.dumps({"structured_output": {"math_science": True, "lines": []}}), "")
    monkeypatch.setattr("hw_annotator.claude_engine.shutil.which", lambda n: "claude")
    monkeypatch.setattr("hw_annotator.claude_engine.subprocess.run", run)
    engine = ClaudeCodeEngine()
    annotate_one(env.store, engine, "1.jpg")
    assert annotate_one(env.store, engine, "2.jpg", sort=True)["status"] == "moved"
    assert ["math_science" in " ".join(c) for c in asked] == [False, True]


def test_search_finds_text(api, env):
    env.seed("1.jpg", texts=(KM, "Hello World"))
    env.seed("3.jpg", texts=("ខ្ញុំ\u200bស្រឡាញ់",))
    find = lambda q: api.get("/api/search", params={"q": q}).json()["ids"]  # noqa: E731
    assert find("hello  world") == ["1.jpg"] and find("អក្សរ") == ["1.jpg"]
    assert find("ខ្ញុំស្រឡាញ់") == ["1.jpg", "3.jpg"] and find("nothing") == [] and find(" ") == []


def test_browser(live, tmp_path):
    pw = pytest.importorskip("playwright.sync_api")
    pw.expect.set_options(timeout=20000)
    live.seed("1.jpg", texts=("first",))
    live.seed("3.jpg", texts=(KM,))
    live.claude.math = {"5.jpg"}
    problems = []
    with pw.sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={"width": 1366, "height": 768})
        page.on("pageerror", lambda e: problems.append(str(e)))
        page.goto(live.url + "#1.jpg")
        rows, toast = page.locator("#list li"), page.locator("#toast")
        pw.expect(rows).to_have_count(6)
        page.locator("#search").fill("អក្សរខ្មែរ")
        pw.expect(page.locator('#list [data-id="3.jpg"]')).to_be_visible()
        pw.expect(rows).to_have_count(1)
        page.locator("#search").fill("")
        pw.expect(rows).to_have_count(6)

        page.get_by_label("Text of line 1", exact=True).fill("changed")  # saved before the move
        page.locator("#btnMove").click()
        page.locator("#moveDialog .primary").click()
        pw.expect(toast).to_contain_text("moved out")
        pw.expect(rows).to_have_count(5)
        pw.expect(page.locator('#list [aria-current="true"]')).to_have_attribute("data-id", "2.jpg")
        page.locator("#btnRemoved").click()
        pw.expect(page.locator("#removedList li")).to_have_count(1)
        page.wait_for_timeout(500)
        assert page.evaluate("document.querySelector('#removedList img').naturalWidth") > 0
        page.screenshot(path=str(tmp_path / "removed.png"))
        page.get_by_role("button", name="Bring back 1.jpg").click()
        pw.expect(page.locator("#removedNote")).to_have_text("1.jpg is back as page 1.")
        assert live.texts("1.jpg") == ["changed"]
        page.locator("#removedDialog .primary").click()

        page.locator("#btnBatch").click()
        page.screenshot(path=str(tmp_path / "batch.png"))
        page.locator("#batchDialog .primary").click()
        pw.expect(toast).to_contain_text("1 math, physics or chemistry moved out")
        pw.expect(rows).to_have_count(5)
        page.set_viewport_size({"width": 1024, "height": 700})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size({"width": 390, "height": 800})
        page.screenshot(path=str(tmp_path / "phone.png"))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        b.close()
    assert not problems
