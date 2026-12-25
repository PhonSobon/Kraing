"""Adding images, PDF and ZIP files."""
import io
import zipfile

import pytest
from conftest import make_page
from PIL import Image

from hw_annotator import uploads
from hw_annotator.uploads import clean_name


def picture(color="red", fmt="JPEG", size=(300, 200), **kw):
    b = io.BytesIO()
    Image.new("RGB", size, color).save(b, fmt, **kw)
    return b.getvalue()


def pdf(*colors, size=(600, 800)):
    pages = [Image.new("RGB", size, c) for c in colors]
    b = io.BytesIO()
    pages[0].save(b, "PDF", save_all=True, append_images=pages[1:])
    return b.getvalue()


def zipped(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return b.getvalue()


def send(api, name, data):
    r = api.post("/api/upload", params={"name": name}, content=data)
    assert r.status_code == 200, r.text
    return r.json()


def files(env):
    return sorted(p.relative_to(env.images).as_posix() for p in (env.images / "uploads").rglob("*") if p.is_file())


def test_image_is_kept_as_it_is_and_listed(api, env):
    data = picture()
    r = send(api, "ខ្ញុំ សរសេរ.JPEG", data)
    assert r == {"added": ["uploads/ខ្ញុំ សរសេរ.jpg"], "duplicates": 0, "problems": []}
    assert (env.images / r["added"][0]).read_bytes() == data
    assert {"id": r["added"][0], "status": "todo"} in api.get("/api/images").json()["items"]
    assert api.get("/api/file/" + r["added"][0]).content == data
    assert api.get("/api/annotation/" + r["added"][0]).json()["width"] == 300
    assert not list(env.store.workdir.glob("upload_*"))


def test_pdf_becomes_one_image_per_page(api, env):
    r = send(api, "book.pdf", pdf("red", "green", "blue"))
    assert r["added"] == [f"uploads/book/page_00{n}.jpg" for n in (1, 2, 3)] and not r["problems"]
    for name, color in zip(r["added"], ((255, 0, 0), (0, 128, 0), (0, 0, 255))):
        with Image.open(env.images / name) as img:
            assert max(img.size) > 2000 and img.height > img.width
            assert all(abs(a - b) < 6 for a, b in zip(img.convert("RGB").getpixel((200, 200)), color))


def test_big_pdf_page_is_limited(api, env):
    r = send(api, "wide.pdf", pdf("red", size=(9000, 300)))
    with Image.open(env.images / r["added"][0]) as img:
        assert 3490 <= img.width <= 3501


def test_zip_with_folders_pdf_and_zip(api, env):
    r = send(api, "all.zip", zipped({
        "a/2.jpg": picture("red"), "a/10.png": picture("green", "PNG"), "b/2.jpg": picture("blue"),
        "b/scan.pdf": pdf("white", "black"), "more.zip": zipped({"x.webp": picture("pink", "WEBP")}),
        "__MACOSX/a/._2.jpg": b"x", "math_science/m.jpg": picture("gray"), "readme.txt": b"hello"}))
    assert set(r["added"]) == {"uploads/all/" + n for n in (
        "2.jpg", "10.png", "2 (2).jpg", "scan_page_001.jpg", "scan_page_002.jpg", "x.webp")}
    assert sorted(r["added"]) == files(env)
    assert len(r["problems"]) == 2  # the text file, and the math folder


def test_same_photo_is_not_added_twice(api, env):
    make_page(env.images / "math_science/m.jpg", (500, 300))
    known, math = (env.images / "1.jpg").read_bytes(), (env.images / "math_science/m.jpg").read_bytes()
    assert send(api, "copy.jpg", known) == {"added": [], "duplicates": 1, "problems": []}
    assert send(api, "copy.jpg", math)["duplicates"] == 1
    book = pdf("red", "green")
    assert len(send(api, "b.pdf", book)["added"]) == 2
    assert send(api, "b.pdf", book) == {"added": [], "duplicates": 2, "problems": []}


def test_same_name_never_replaces_a_file(api, env):
    assert send(api, "p.jpg", picture("red"))["added"] == ["uploads/p.jpg"]
    assert send(api, "p.jpg", picture("blue"))["added"] == ["uploads/p (2).jpg"]
    assert send(api, "s.pdf", pdf("red"))["added"] == ["uploads/s/page_001.jpg"]
    assert send(api, "s.pdf", pdf("blue"))["added"] == ["uploads/s (2)/page_001.jpg"]


def test_phone_photo_with_a_second_picture_inside(api, env):
    data = picture("red", "MPO", save_all=True, append_images=[Image.new("RGB", (300, 200), "blue")])
    assert send(api, "phone.jpg", data)["added"] == ["uploads/phone.jpg"]


def test_scan_with_several_pages_in_one_tiff(api, env):
    b = io.BytesIO()
    Image.new("RGB", (50, 50), "red").save(b, "TIFF", save_all=True, append_images=[Image.new("RGB", (50, 50), "blue")])
    assert send(api, "fax.tif", b.getvalue())["added"] == ["uploads/fax_page_001.png", "uploads/fax_page_002.png"]


@pytest.mark.parametrize("name, data, why", [
    ("a.jpg", b"not an image", "damaged"), ("a.jpg", picture(size=(900, 900), color="red")[:-3000], "damaged"),
    ("a.pdf", b"%PDF-1.4 broken", "damaged"), ("a.zip", b"PK broken", "damaged"),
    ("a.heic", b"x", "HEIC"), ("a.exe", b"MZ", "only images"), ("a", b"x", "only images"),
    ("a.jpg", b"<svg onload=alert(1)>", "damaged")],
    ids=["text", "cut", "pdf", "zip", "heic", "exe", "no-ending", "svg"])
def test_bad_files_are_named_and_nothing_is_added(api, env, name, data, why):
    r = send(api, name, data)
    assert not r["added"] and name in r["problems"][0] and why in r["problems"][0]
    assert not (env.images / "uploads").exists()


def test_password_protected_pdf(api, env):
    pdfium = pytest.importorskip("pypdfium2")
    fitz = pytest.importorskip("fitz")  # only to make the test file
    d = fitz.open()
    d.new_page()
    data = d.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="x", owner_pw="y")
    assert pdfium and "password" in send(api, "locked.pdf", data)["problems"][0]


def test_password_protected_zip(api, env):
    raw = bytearray(zipped({"1.jpg": picture()}))
    raw[6] |= 1
    raw[raw.index(b"PK\x01\x02") + 8] |= 1
    assert "password" in send(api, "locked.zip", bytes(raw))["problems"][0]


def test_one_bad_file_in_a_zip_does_not_stop_the_rest(api, env):
    r = send(api, "z.zip", zipped({"1.jpg": b"broken", "2.jpg": picture()}))
    assert r["added"] == ["uploads/z/2.jpg"] and "1.jpg" in r["problems"][0]


def test_zip_cannot_write_outside_its_folder(api, env):
    before = {p for p in env.tmp.rglob("*") if p.is_file()}
    send(api, "../../evil.zip", zipped({"../../out.jpg": picture("red"), "/abs.jpg": picture("blue"),
                                       "C:\\win.jpg": picture("green"), "..\\..\\back.jpg": picture("pink"),
                                       "con.jpg": picture("gray"), "a:b.jpg": picture("black")}))
    new = {p for p in env.tmp.rglob("*") if p.is_file()} - before
    assert len(new) == 6 and all(p.parent == env.images / "uploads" / "evil" for p in new)


def test_zip_that_unpacks_too_large_stops(api, env, monkeypatch):
    monkeypatch.setattr(uploads, "MAX_UNPACKED", 3_000_000)
    r = send(api, "bomb.zip", zipped({"1.jpg": picture(), "2.jpg": b"\0" * 9_000_000, "3.jpg": picture("blue")}))
    assert r["added"] == ["uploads/bomb/1.jpg"] and "too large" in r["problems"][-1]


def test_page_pixel_and_disk_limits(api, env, monkeypatch):
    monkeypatch.setattr(uploads, "MAX_PAGES", 2)
    r = send(api, "b.pdf", pdf("red", "green", "blue"))
    assert len(r["added"]) == 2 and "first 2" in r["problems"][0]
    monkeypatch.setattr(uploads, "MAX_PIXELS", 100)
    assert "too large" in send(api, "p.jpg", picture())["problems"][0]
    monkeypatch.setattr(uploads, "MAX_PIXELS", 10**8)
    monkeypatch.setattr(uploads, "KEEP_FREE", 10**18)
    assert "disk" in send(api, "p.jpg", picture())["problems"][0]


def test_zips_inside_zips_end(api, env):
    data = zipped({"1.jpg": picture()})
    for n in range(4):
        data = zipped({f"{n}.zip": data})
    assert "too many" in send(api, "deep.zip", data)["problems"][0]


def test_empty_and_unnamed_and_large(api):
    assert api.post("/api/upload?name=a.jpg", content=b"").status_code == 400
    assert api.post("/api/upload", content=b"x").status_code == 422
    assert api.post("/api/upload?name=a.zip", headers={"Content-Length": "1000000001"}, content=b"x").status_code == 413
    # larger than the limit of every other request
    assert api.post("/api/upload?name=a.jpg", content=b"x" * 3_000_000).status_code == 200


def test_names():
    assert clean_name("a/b\\c.d.jpg") == "c.d" and clean_name("..pdf") == "upload"
    assert clean_name("math_science.zip") == "upload_math_science" and clean_name("NUL.jpg") == "upload_NUL"
    assert len(clean_name("x" * 300 + ".jpg")) == 40


def test_upload_in_the_browser(live):
    pw = pytest.importorskip("playwright.sync_api")
    problems = []
    with pw.sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={"width": 1366, "height": 768})
        page.set_default_timeout(20000)
        page.on("pageerror", lambda e: problems.append(str(e)))
        page.goto(live.url)
        page.locator("#list li").nth(5).wait_for()
        page.get_by_role("button", name="Upload", exact=True).click()
        page.locator("#uploadFiles").set_input_files([
            {"name": "new.jpg", "mimeType": "image/jpeg", "buffer": picture()},
            {"name": "book.pdf", "mimeType": "application/pdf", "buffer": pdf("red", "blue")},
            {"name": "z.zip", "mimeType": "application/zip", "buffer": zipped({"q.jpg": picture("green")})},
            {"name": "same.jpg", "mimeType": "image/jpeg", "buffer": (live.images / "1.jpg").read_bytes()},
            {"name": "<img src=x>.jpg", "mimeType": "image/jpeg", "buffer": b"bad"}])
        pw.expect(page.locator(".up-row")).to_have_count(5)
        pw.expect(page.locator("#uploadGo")).to_have_text("Upload 5 files")
        # wrong files are refused at once, twice the same file is one row, and a row can be removed
        page.locator("#uploadFiles").set_input_files([{"name": "notes.docx", "mimeType": "x/y", "buffer": b"x"},
                                                      {"name": "extra.jpg", "mimeType": "image/jpeg", "buffer": picture("pink")}])
        pw.expect(page.locator(".up-row[data-state=bad]")).to_contain_text("Only photos")
        page.get_by_role("button", name="Remove notes.docx from the list").click()
        page.get_by_role("button", name="Remove extra.jpg from the list").click()
        pw.expect(page.locator(".up-row")).to_have_count(5)
        pw.expect(page.locator(".up-pic img")).to_have_count(2)      # new.jpg and same.jpg; the damaged one shows no picture
        page.screenshot(path=str(live.tmp / "chosen.png"))
        page.locator("#uploadGo").click()
        text = page.locator("#uploadDialog")
        pw.expect(text).to_contain_text("4 pages added. 1 page left out", timeout=20000)
        pw.expect(text).to_contain_text("The image is damaged")
        pw.expect(page.locator(".up-row[data-state=bad] .up-name")).to_have_text("<img src=x>.jpg")
        pw.expect(page.locator(".up-row", has_text="book.pdf")).to_contain_text("2 pages added")
        pw.expect(page.locator(".up-row", has_text="same.jpg")).to_contain_text("You already have this")
        pw.expect(page.locator("#list li")).to_have_count(10)
        page.screenshot(path=str(live.tmp / "upload.png"))
        page.locator("#uploadDraft").click()
        pw.expect(page.locator("#batchAll")).to_have_text("All 10 pages not started")
        page.keyboard.press("Escape")
        page.set_viewport_size({"width": 1024, "height": 700})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        # a file dropped on the page opens the window with it, and a closed window forgets the old list
        page.evaluate("""() => { const d = new DataTransfer(); d.items.add(new File(["x"], "drop.pdf"));
            document.querySelector("#lines").dispatchEvent(new DragEvent("drop", { dataTransfer: d, bubbles: true, cancelable: true })); }""")
        pw.expect(page.locator("#uploadDialog")).to_be_visible()
        pw.expect(page.locator(".up-row")).to_have_count(1)
        pw.expect(page.locator(".up-row")).to_contain_text("drop.pdf")
        for width, height in ((390, 700), (1366, 500)):
            page.set_viewport_size({"width": width, "height": height})
            box, go = page.locator("#uploadDialog").bounding_box(), page.locator("#uploadGo").bounding_box()
            assert box["x"] >= 0 and box["x"] + box["width"] <= width and go["y"] + go["height"] <= height
        b.close()
    assert not problems


def test_first_upload_into_an_empty_folder_opens_it(live):
    pw = pytest.importorskip("playwright.sync_api")
    for f in list(live.images.rglob("*.jpg")):
        f.unlink()
    live.store.images(refresh=True)
    with pw.sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page()
        page.goto(live.url)
        pw.expect(page.locator("#toast")).to_contain_text("Click Upload", timeout=20000)
        page.locator("#btnUpload").click()
        page.locator("#uploadFiles").set_input_files({"name": "n.jpg", "mimeType": "image/jpeg", "buffer": picture()})
        page.locator("#uploadGo").click()
        pw.expect(page.locator("#pageName")).to_have_text("Page 1", timeout=20000)
        b.close()
