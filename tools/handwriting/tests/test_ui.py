"""The web app in a real browser (Chromium)."""
import re

import pytest
from conftest import KM

pw = pytest.importorskip("playwright.sync_api")
expect = pw.expect
WAIT = 20000  # ms; long enough for a computer that is busy with other work
expect.set_options(timeout=WAIT)


@pytest.fixture(scope="module")
def browser():
    with pw.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


@pytest.fixture
def ui(browser, live):
    ctx = browser.new_context(viewport={"width": 1366, "height": 768})
    ctx.set_default_timeout(WAIT)
    problems = []

    def new_page(hash_="1.jpg"):
        page = ctx.new_page()
        page.on("pageerror", lambda e: problems.append(str(e)))
        page.on("console", lambda m: problems.append(m.text) if "Content Security" in m.text else None)
        page.goto(live.url + "#" + hash_)
        for _ in range(WAIT // 50):  # wait_for_function needs eval, which the app's security policy blocks
            if page.evaluate("img.naturalWidth > 0 && canvas.width > 10"):
                break
            page.wait_for_timeout(50)
        else:
            raise AssertionError("the photo did not appear")
        return page

    live.new_page = new_page
    live.ctx = ctx
    yield live
    ctx.close()
    assert not problems


def field(page, n):
    return page.get_by_label(f"Text of line {n}", exact=True)


def state(page):
    return page.locator("#pageState")


def saved(page):
    expect(page.locator("#toast")).to_contain_text("Saved")
    expect(page.locator("#unsaved")).to_have_text("")


def at(page, x, y):
    r = page.locator("#canvas").bounding_box()
    s = page.evaluate("scale")
    return r["x"] + x * s, r["y"] + y * s


def drag(page, a, b):
    page.mouse.move(*at(page, *a))
    page.mouse.down()
    page.mouse.move(*at(page, *b), steps=4)
    page.mouse.up()


def boxes(page):
    return page.evaluate("ann.lines.map(l => l.bbox)")


def test_typing_after_a_save_is_not_lost(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    for text in ("first", KM):
        field(p, 1).fill(text)
        expect(p.locator("#unsaved")).to_have_text("Unsaved changes")
        p.keyboard.press("Control+s")
        saved(p)
    assert ui.texts("1.jpg") == [KM, "two", "three"]


def test_typing_during_a_slow_save_stays_unsaved(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    p.route("**/api/annotation/**", lambda r: (p.wait_for_timeout(400), r.continue_()) if r.request.method == "PUT" else r.continue_())
    field(p, 1).fill("a")
    p.keyboard.press("Control+s")
    field(p, 1).fill("ab")
    expect(p.locator("#toast")).to_contain_text("Saved")
    expect(p.locator("#unsaved")).to_have_text("Unsaved changes")
    p.unroute_all(behavior="wait")
    p.keyboard.press("Control+s")
    expect(p.locator("#unsaved")).to_have_text("")
    assert ui.texts("1.jpg")[0] == "ab"


def test_opening_another_page_while_claude_reads(ui):
    ui.seed("2.jpg", texts=("mine",))
    ui.claude.delay = 0.6
    p = ui.new_page("3.jpg")
    p.click("#btnAutoEmpty")
    p.click('#list button[data-id="2.jpg"]')
    expect(field(p, 1)).to_have_value("mine")
    expect(p.locator("#toast")).to_contain_text("page 3")
    expect(field(p, 1)).to_have_value("mine")
    p.keyboard.press("Control+s")
    saved(p)
    assert ui.texts("2.jpg") == ["mine"] and ui.texts("3.jpg")[0] == "draft 3.jpg"


def test_clicking_through_pages_quickly_shows_the_last_one(ui):
    ui.seed("1.jpg", texts=("p1",))
    ui.seed("2.jpg", texts=("p2",))
    ui.seed("3.jpg", texts=("p3",))
    p = ui.new_page()
    p.route("**/api/annotation/2.jpg", lambda r: (p.wait_for_timeout(500), r.continue_()))
    p.click('#list button[data-id="2.jpg"]')
    p.click('#list button[data-id="3.jpg"]')
    expect(p.locator("#pageName")).to_have_text("Page 3")
    p.wait_for_timeout(700)
    expect(p.locator("#pageName")).to_have_text("Page 3")
    expect(field(p, 1)).to_have_value("p3")


def test_changes_are_saved_when_moving_on(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    field(p, 2).fill("changed")
    p.click("#btnNext")
    expect(p.locator("#pageName")).to_have_text("Page 2")
    assert ui.texts("1.jpg")[1] == "changed"


def test_draw_move_resize_nudge_delete_undo(ui):
    ui.seed("1.jpg", texts=("one",))
    p = ui.new_page()
    drag(p, (350, 200), (550, 260))
    assert len(boxes(p)) == 2
    expect(field(p, 2)).to_be_focused()
    drag(p, (450, 230), (450, 290))
    x1, y1, x2, y2 = boxes(p)[1]
    assert abs(y1 - 260) <= 3 and abs(x1 - 350) <= 3
    drag(p, (x2, y2), (x2 - 60, y2 + 20))
    assert abs(boxes(p)[1][2] - (x2 - 60)) <= 3
    before = boxes(p)[1]
    p.keyboard.press("ArrowRight")
    assert boxes(p)[1][0] == before[0] + 2
    p.keyboard.press("Alt+ArrowDown")
    assert boxes(p)[1][3] == before[3] + 2
    p.keyboard.press("Delete")
    assert len(boxes(p)) == 1
    p.keyboard.press("Control+z")
    assert len(boxes(p)) == 2
    for _ in range(5):
        p.click("#btnUndo")
    assert boxes(p) == [[40, 40, 300, 90]]
    expect(p.locator("#btnUndo")).to_be_disabled()


def test_a_click_or_collapsed_corner_changes_nothing(ui):
    ui.seed("1.jpg", texts=("one",))
    p = ui.new_page()
    p.mouse.click(*at(p, 450, 300))
    p.mouse.click(*at(p, 150, 60))
    drag(p, (300, 90), (41, 41))
    assert boxes(p) == [[40, 40, 300, 90]]
    expect(p.locator("#unsaved")).to_have_text("")


def test_boxes_stay_inside_the_photo(ui):
    ui.seed("1.jpg", texts=("one",))
    p = ui.new_page()
    drag(p, (150, 60), (-400, -400))
    assert boxes(p)[0] == [0, 0, 260, 50]


def test_enter_moves_on_and_pasted_breaks_become_spaces(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    field(p, 1).click()
    p.keyboard.press("Enter")
    expect(field(p, 2)).to_be_focused()
    field(p, 2).fill("a\nb")
    expect(field(p, 2)).to_have_value("a b")


def test_sort_lines(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    p.evaluate("ann.lines.reverse(); renderAll()")
    p.click("#btnSort")
    assert p.evaluate("ann.lines.map(l => l.text)") == ["one", "two", "three"]


def test_unchecked_lines_are_pointed_out_before_review(ui):
    ui.seed("1.jpg", uncertain=(1,))
    p = ui.new_page()
    p.click("#btnReview")
    expect(p.locator("#toast")).to_contain_text("1 line still needs")
    expect(field(p, 2)).to_be_focused()
    assert ui.store.status_of("1.jpg") == "auto"
    p.get_by_label("Line 2 is checked").click()
    p.keyboard.press("Control+Enter")
    expect(p.locator("#pageName")).to_have_text("Page 2")
    assert ui.store.status_of("1.jpg") == "reviewed"
    expect(p.locator("#progressText")).to_contain_text("1 of 6 pages reviewed")


def test_empty_page_cannot_be_reviewed_but_can_be_skipped(ui):
    p = ui.new_page("3.jpg")
    p.click("#btnReview")
    expect(p.locator("#toast")).to_contain_text("at least one line")
    p.click("#btnSkip")
    expect(p.locator("#pageName")).to_have_text("Page 4")
    assert ui.store.status_of("3.jpg") == "skipped"


def test_review_moves_on_inside_a_filter(ui):
    for i in ("1.jpg", "3.jpg"):
        ui.seed(i)
    p = ui.new_page()
    p.select_option("#filter", "auto")
    p.click("#btnReview")
    expect(p.locator("#pageName")).to_have_text("Page 3")


def test_search_and_empty_results(ui):
    p = ui.new_page()
    p.fill("#search", "4")
    assert p.locator("#list button").evaluate_all("b => b.map(x => x.dataset.id)") == ["10.jpg", "set/4.jpg"]
    p.fill("#search", "zzz")
    expect(p.locator("#listEmpty")).to_have_text("No page matches this search.")


def test_draft_again_can_be_undone(ui):
    ui.seed("1.jpg", texts=("mine",))
    p = ui.new_page()
    p.on("dialog", lambda d: d.accept())
    p.click("#btnAuto")
    expect(field(p, 1)).to_have_value("draft 1.jpg")
    p.click("#btnUndo")
    expect(field(p, 1)).to_have_value("mine")
    p.click("#btnSave")
    saved(p)
    assert ui.texts("1.jpg") == ["mine"]


def test_draft_error_is_shown_as_text_not_html(ui):
    ui.claude.fail = {"3.jpg"}
    p = ui.new_page("3.jpg")
    p.click("#btnAutoEmpty")
    expect(p.locator("#pageState")).to_contain_text("plan limit reached <img")
    assert p.evaluate("window.hacked") is None


def test_html_in_text_is_harmless(ui):
    ui.seed("1.jpg", texts=("<img src=x onerror=window.hacked=1>",))
    p = ui.new_page()
    expect(field(p, 1)).to_have_value(re.compile("<img"))
    assert p.evaluate("window.hacked") is None


def test_batch_runs_stops_and_survives_reload(ui):
    ui.claude.delay = 0.8
    p = ui.new_page()
    p.click("#btnBatch")
    p.locator("#batchDialog").get_by_role("button", name="Run draft").click()
    expect(p.locator("#job")).to_be_visible()
    p.reload()
    expect(p.locator("#job")).to_be_visible()
    p.click("#btnStop")
    expect(p.locator("#toast")).to_contain_text("Run stopped", timeout=8000)
    assert 1 <= sum(ui.store.status_of(i) == "auto" for i in ui.store.images()) < 6


def test_two_tabs_do_not_overwrite_each_other(ui):
    ui.seed("1.jpg")
    a, b = ui.new_page(), ui.new_page()
    field(a, 1).fill("from a")
    a.click("#btnSave")
    saved(a)
    b.once("dialog", lambda d: d.dismiss())
    field(b, 1).fill("from b")
    b.click("#btnSave")
    expect(field(b, 1)).to_have_value("from a")
    b.once("dialog", lambda d: d.accept())
    field(a, 1).fill("a again")
    a.click("#btnSave")
    expect(a.locator("#unsaved")).to_have_text("")
    field(b, 1).fill("b wins")
    b.click("#btnSave")
    saved(b)
    assert ui.texts("1.jpg")[0] == "b wins"


def test_export_dialog(ui):
    ui.seed("1.jpg", "reviewed")
    p = ui.new_page()
    p.click("#btnExport")
    p.keyboard.press("Control+Enter")  # shortcuts must not act behind a dialog
    p.keyboard.press("Escape")
    assert not (ui.store.workdir / "export").exists()
    p.click("#btnExport")
    p.locator("#exportDialog").get_by_role("button", name="Export").click()
    expect(p.locator("#toast")).to_contain_text("Exported 3 lines from 1 page")


def test_hub_signed_out_then_private_push(ui):
    ui.seed("1.jpg", "reviewed")
    ui.hf.signed_in = False
    p = ui.new_page()
    p.click("#btnHub")
    expect(p.locator("#hubRetry")).to_be_visible()
    expect(p.locator("#hubSignIn")).to_contain_text("hf auth login")
    ui.hf.signed_in = True
    p.click("#hubRetry")
    expect(p.locator("#hubReady")).to_contain_text("3 lines from 1 reviewed page")
    p.click("#hubPush")
    expect(p.locator("#hubDoneText")).to_contain_text("Pushed privately: 3 lines")
    assert ui.hf.uploads[0]["private"] is True and ui.hf.uploads[0]["repo"] == "tester/khmer-handwriting-lines"


def test_hub_public_needs_the_tick_and_errors_are_shown(ui):
    ui.seed("1.jpg", "reviewed")
    p = ui.new_page()
    p.click("#btnHub")
    p.get_by_label("Public: anyone").check()
    expect(p.locator("#hubPush")).to_be_disabled()
    expect(p.locator("#hubPush")).to_have_text("Publish to everyone")
    p.check("#hubConsent")
    p.fill("#hubRepo", "no slash")
    p.click("#hubPush")
    expect(p.locator("#hubError")).to_contain_text("account/name")
    p.fill("#hubRepo", "tester/open")
    p.click("#hubPush")
    expect(p.locator("#hubDoneText")).to_contain_text("Published")
    assert ui.hf.uploads[0]["private"] is False


def test_hub_with_nothing_reviewed(ui):
    p = ui.new_page()
    p.click("#btnHub")
    expect(p.locator("#hubReady")).to_contain_text("Nothing to push yet")
    expect(p.locator("#hubPush")).to_be_disabled()


def test_server_gone_is_explained_and_text_stays(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    p.route("**/api/**", lambda r: r.abort())
    field(p, 1).fill("keep me")
    p.click("#btnSave")
    expect(p.locator("#toast")).to_contain_text("The app is not answering")
    expect(field(p, 1)).to_have_value("keep me")
    expect(p.locator("#unsaved")).to_have_text("Unsaved changes")


def test_phone_layout(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    p.set_viewport_size({"width": 375, "height": 740})
    assert p.evaluate("document.documentElement.scrollWidth") <= 375
    p.click("#btnQueue")
    p.click('#list button[data-id="2.jpg"]')
    expect(p.locator("#pageName")).to_have_text("Page 2")
    expect(p.locator("#list")).to_be_hidden()


def test_every_control_has_a_name_and_colours_are_readable(ui):
    ui.seed("1.jpg", uncertain=(0,))
    p = ui.new_page()
    assert p.evaluate("""[...document.querySelectorAll('button,input,select,textarea')].filter(e =>
        !(e.getAttribute('aria-label') || e.labels?.length || (e.tagName === 'BUTTON' && e.textContent.trim()))).map(e => e.outerHTML)""") == []
    css = p.evaluate("Object.fromEntries(['mat','mat-dark','ledge','sheet','quiet','text','pen','pen-wash','marker','wrong'].map(k => [k, getComputedStyle(document.documentElement).getPropertyValue('--'+k).trim()]))")

    def lum(h):
        c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        c = [v / 12.92 if v <= .03928 else ((v + .055) / 1.055) ** 2.4 for v in c]
        return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]

    css["white"] = "#FFFFFF"
    for a, b in [("white", "mat"), ("white", "mat-dark"), ("quiet", "ledge"), ("quiet", "sheet"), ("pen", "sheet"),
                 ("pen", "pen-wash"), ("text", "marker"), ("wrong", "sheet"), ("white", "wrong")]:
        hi, lo = sorted((lum(css[a]), lum(css[b])), reverse=True)
        assert (hi + .05) / (lo + .05) >= 4.5, (a, b)


def test_cleaned_images_appear_and_box_button_switches(ui):
    from test_cropping import page as made_up_page
    photo, lines, _ = made_up_page()
    photo.save(ui.images / "1.jpg", quality=95)
    ann = ui.store.load("1.jpg")
    ann.update(width=photo.width, height=photo.height, status="auto", lines=[{**l, "uncertain": False} for l in lines])
    ui.store.save(ann)
    p = ui.new_page()
    expect(p.locator(".crop.rough")).to_have_count(0)
    size = "[...document.querySelectorAll('.crop')].map(c => c.height)"
    before = p.evaluate(size)
    p.get_by_label("Use the full box for line 2").click()
    expect(p.locator(".crop.rough")).to_have_count(0)
    after = p.evaluate(size)
    assert after[1] == lines[1]["bbox"][3] - lines[1]["bbox"][1] + 8 and after[0] == before[0]
    p.click("#btnSave")
    saved(p)
    assert ui.store.load("1.jpg")["lines"][1]["plain"] is True
    p.click("#btnUndo")
    expect(p.get_by_label("Use the full box for line 2")).to_have_attribute("aria-pressed", "false")


def test_eraser_removes_ink_and_brings_it_back(ui):
    ui.seed("1.jpg")
    p = ui.new_page()
    expect(p.locator(".crop.rough")).to_have_count(0)

    def dark():
        expect(p.locator(".crop.rough")).to_have_count(0)
        return p.evaluate("""(() => { const c = document.querySelector('.crop');
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0; for (let i = 0; i < d.length; i += 4) n += d[i] < 100; return n; })()""")

    def brush():
        expect(p.locator("#inkNote")).to_have_text("")
        r = p.locator("#inkCanvas").bounding_box()
        s, v = p.evaluate("ink.scale"), p.evaluate("ink.view")
        p.mouse.move(r["x"] + (60 - v[0]) * s, r["y"] + (65 - v[1]) * s)
        p.mouse.down()
        p.mouse.move(r["x"] + (200 - v[0]) * s, r["y"] + (65 - v[1]) * s, steps=5)
        p.mouse.up()
        expect(p.locator("#inkNote")).to_have_text("")

    whole = dark()
    icon = p.get_by_label("Remove or bring back ink in line 1")
    icon.click()
    brush()
    less = dark()
    assert less < 0.7 * whole
    p.get_by_label("Bring back", exact=True).check()
    brush()
    assert dark() > 0.95 * whole
    p.click("#inkUndo")
    expect(p.locator("#inkNote")).to_have_text("")
    assert abs(dark() - less) < 0.05 * whole
    p.click("#inkDialog [data-close]")
    expect(icon).to_have_class("fix on")
    p.click("#btnSave")
    saved(p)
    assert [m["erase"] for m in ui.store.load("1.jpg")["lines"][0]["marks"]] == [True]
    p.reload()
    p.get_by_label("Remove or bring back ink in line 1").click()
    p.click("#inkReset")
    expect(p.locator("#inkNote")).to_have_text("")
    p.click("#inkDialog [data-close]")
    assert dark() > 0.95 * whole
    p.click("#btnUndo")  # the page's own undo takes back the whole visit
    assert dark() < 0.7 * whole


def test_draft_all_pages_shows_them_as_they_finish(ui):
    ui.claude.delay = 0.6
    p = ui.new_page()
    p.click("#btnBatch")
    expect(p.locator("#batchAll")).to_have_text("All 6 pages not started")
    p.locator("#batchDialog").get_by_role("button", name="Run draft").click()
    expect(p.locator("#jobText")).to_contain_text("left")
    expect(p.locator("#lines .line")).to_have_count(2)  # the open page fills in while the batch goes on
    expect(p.locator("#toast")).to_contain_text("6 pages drafted")
    assert all(ui.store.status_of(i) == "auto" for i in ui.store.images())


def test_check_first_then_push(ui):
    ui.seed("1.jpg", "reviewed", (KM, "abc"))
    p = ui.new_page()
    p.click("#btnHub")
    p.click("#hubCheck")
    expect(p.locator("#hubCheckText")).to_contain_text("Ready to push: 2 lines from 1 page, 1 Parquet file")
    expect(p.locator("#hubNotes")).to_contain_text("no Khmer letters")
    expect(p.locator("#hubReadme")).to_contain_text("tester/khmer-handwriting-lines")
    assert not ui.hf.uploads
    p.click("#hubPush")
    expect(p.locator("#hubDoneText")).to_contain_text("Pushed privately: 2 lines")
    assert len(ui.hf.uploads) == 1


@pytest.mark.parametrize("width", [1366, 1100, 390])
def test_nothing_sticks_out_of_the_window(ui, width):
    ui.seed("1.jpg", uncertain=(0,))
    p = ui.new_page()
    p.set_viewport_size({"width": width, "height": 768})
    assert p.evaluate("document.documentElement.scrollWidth") <= width
    assert p.evaluate("""[...document.querySelectorAll('button')].filter(e => e.offsetParent &&
        (e.scrollWidth > e.clientWidth + 1 || e.offsetHeight < 24)).map(e => e.outerHTML)""") == []


def test_check_all_done_clears_every_mark_and_can_be_undone(ui):
    ui.seed("1.jpg", uncertain=(0, 2))
    p = ui.new_page()
    button = p.locator("#btnCheckAll")
    field(p, 1).fill("typed")
    button.click()
    expect(p.locator(".flag")).to_have_count(0)
    expect(button).to_be_hidden()
    p.click("#btnUndo")
    expect(p.locator(".flag")).to_have_count(2)
    expect(field(p, 1)).to_have_value("typed")
    button.click()
    p.click("#btnSave")
    saved(p)
    assert not any(l["uncertain"] for l in ui.store.load("1.jpg")["lines"])
    p.click("#btnReview")  # nothing left to warn about
    expect(p.locator("#toast")).to_contain_text("Marked as reviewed")


def test_token_key_can_be_pasted_and_changed(ui):
    from hw_annotator import hub
    ui.seed("1.jpg", "reviewed")
    ui.hf.signed_in = False
    p = ui.new_page()
    p.click("#btnHub")
    p.get_by_label("Token key").fill("wrong")
    p.click("#hubTokenSave")
    expect(p.locator("#hubTokenError")).to_contain_text("starts with hf_")
    ui.hf.signed_in = True
    p.get_by_label("Token key").fill("hf_" + "a1B2" * 8)
    p.click("#hubTokenSave")
    expect(p.locator("#hubReady")).to_contain_text("Signed in as tester")
    assert hub.token_key() == "hf_" + "a1B2" * 8 and p.locator("#hubToken").input_value() == ""
    p.click("#hubChange")
    expect(p.get_by_label("Token key")).to_be_visible()


def test_reviewer_sees_only_review_buttons_and_skips_busy_pages(ui):
    asked = []
    ui.ctx.route("**/api/me", lambda r: r.fulfill(json={"owner": False, "name": "dara"}))
    ui.ctx.route("**/api/here", lambda r: r.fulfill(json={"others": ["sok"], "busy": ["2.jpg"]}))
    ui.ctx.on("request", lambda r: asked.append(r.url))
    for i in ("1.jpg", "2.jpg", "3.jpg"):
        ui.seed(i)
    p = ui.new_page()
    expect(p.locator("#whoAmI")).to_have_text("Signed in as dara")
    for b in ("#btnBatch", "#btnExport", "#btnHub", "#btnAuto", "#btnAutoEmpty"):
        expect(p.locator(b)).to_be_hidden()
    expect(p.locator("#filter")).to_have_value("auto")
    expect(state(p)).to_contain_text("sok has this page open too")
    p.on("dialog", lambda d: d.accept())
    p.keyboard.press("Control+k")
    p.click("#btnReview")
    expect(p.locator("#pageName")).to_have_text("Page 3")  # 2 is open somewhere else
    assert ui.store.status_of("1.jpg") == "reviewed"
    assert not any("/api/auto" in u or "/api/job" in u or "/api/hub" in u for u in asked)
    p.screenshot(path=str(ui.tmp / "reviewer.png"))


def test_owner_sees_who_reviewed_a_page(ui):
    ann = ui.seed("1.jpg", "reviewed")
    ui.store.save({**ann, "reviewed_by": "dara@example.com"})
    p = ui.new_page()
    expect(state(p)).to_contain_text("Reviewed by dara, 3 lines")
    expect(p.locator("#whoAmI")).to_be_hidden()
    expect(p.locator("#btnHub")).to_be_visible()
