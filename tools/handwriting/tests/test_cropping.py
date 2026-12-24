"""Cutting lines by pen stroke. Each made-up line has its own pen colour, so a crop shows whose ink it holds."""
import base64
import io
import json

import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageFilter

from hw_annotator.cropping import cut_lines
from hw_annotator.export import export

PENS = [(20, 20, 150), (150, 20, 20), (15, 95, 25)]
PITCH = 60


def page(slope=0.0, scale=1, touch=False, same_pen=False):
    """Three lines of letters with long descenders, loose subscripts and loose vowels that enter the
    neighbour's box. Returns the photo, its lines, and per line a mask of its true ink."""
    masks, W, H = [], 700, 280
    for i in range(3):
        m = Image.new("L", (W, H))
        d = ImageDraw.Draw(m)
        for n, x in enumerate(range(50, 630, 40)):
            y = 70 + PITCH * i + slope * x
            d.arc((x, y - 10, x + 26, y + 10), 20, 340, fill=255, width=4)
            if n % 4 == 0:  # letter with a long tail
                d.line((x + 24, y, x + 20, y + (52 if touch and n == 4 else 36)), fill=255, width=4)
            if n % 4 == 1:  # loose subscript
                d.arc((x + 2, y + 15, x + 22, y + 29), 0, 200, fill=255, width=4)
            if n % 4 == 3:  # loose vowel
                d.arc((x + 2, y - 27, x + 22, y - 15), 150, 390, fill=255, width=4)
        masks.append(np.asarray(m) > 128)
    rng = np.random.default_rng(1)
    img = np.clip(rng.normal(228, 3, (H, W, 1)) + np.array([0, -2, -12]), 0, 255)
    img[::20] -= 14  # ruled paper
    for m, pen in zip(masks, PENS):
        img[m] = PENS[0] if same_pen else pen
    photo = Image.fromarray(img.astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6))
    drift = slope * 630
    lines = [{"bbox": [45, int(70 + PITCH * i - 28 + min(drift, 0)), 640, int(70 + PITCH * i + 32 + max(drift, 0))],
              "text": f"line {i}"} for i in range(3)]
    if scale != 1:
        photo = photo.resize((W * scale, H * scale), Image.LANCZOS)
        lines = [{**l, "bbox": [v * scale for v in l["bbox"]]} for l in lines]
    return photo, lines, masks


def ink_by_pen(crop):
    a = np.asarray(crop.convert("RGB")).astype(int)
    return [int((np.abs(a - p).sum(-1) < 90).sum()) for p in PENS]


@pytest.mark.parametrize("slope", [0.0, 0.03, -0.03, 0.1, -0.1])
@pytest.mark.parametrize("scale", [1, 4])
def test_each_line_keeps_its_ink_and_loses_its_neighbours(slope, scale):
    photo, lines, masks = page(slope, scale)
    plain = cut_lines(photo, [{**l, "plain": True} for l in lines])
    assert sum(ink_by_pen(plain[1])) > 1.015 * ink_by_pen(plain[1])[1]  # the rectangle fails the limit below
    whole = ink_by_pen(photo)
    for i, crop in enumerate(cut_lines(photo, lines)):
        ink = ink_by_pen(crop)
        assert ink[i] >= 0.97 * whole[i], "lost its own ink"
        assert sum(ink) - ink[i] <= 0.01 * ink[i], "shows a neighbour's ink"


def test_works_when_all_lines_use_one_pen():
    photo, lines, masks = page(same_pen=True)
    total = sum(ink_by_pen(c)[0] for c in cut_lines(photo, lines))
    assert abs(total - ink_by_pen(photo)[0]) <= 0.03 * total  # every stroke once: none lost, none doubled


def test_touching_lines_do_not_merge():
    photo, lines, _ = page(touch=True)
    whole = ink_by_pen(photo)
    for i, crop in enumerate(cut_lines(photo, lines)):
        ink = ink_by_pen(crop)
        assert ink[i] >= 0.9 * whole[i] and sum(ink) - ink[i] <= 0.06 * ink[i]


def test_subscript_touching_the_next_line_goes_back_to_its_own_line():
    photo = Image.new("RGB", (700, 280), "white")
    d = ImageDraw.Draw(photo)
    for i in range(3):
        for x in range(50, 630, 40):
            d.arc((x, 60 + PITCH * i, x + 26, 80 + PITCH * i), 20, 340, fill=PENS[i], width=4)
    # line 0's subscript almost touches its own letter and runs into a letter of line 1
    d.line((183, 83, 183, 122), fill=PENS[0], width=4)
    lines = [{"bbox": [45, 42 + PITCH * i, 640, 102 + PITCH * i], "text": ""} for i in range(3)]
    whole = ink_by_pen(photo)
    top, middle, _ = (ink_by_pen(c) for c in cut_lines(photo, lines))
    assert top[0] >= 0.97 * whole[0] and middle[1] >= 0.97 * whole[1]
    assert middle[0] <= 0.65 * 40 * 4  # the stroke is parted halfway between the lines, not left whole on line 1


def test_mark_that_could_be_either_lines_is_kept_in_both():
    """A vowel halfway between two lines must never be missing from the line it belongs to."""
    def crops(y):
        photo = Image.new("RGB", (700, 280), "white")
        d = ImageDraw.Draw(photo)
        for i in range(3):
            for x in range(50, 630, 40):
                d.arc((x, 60 + PITCH * i, x + 26, 80 + PITCH * i), 20, 340, fill=PENS[0], width=4)
        d.ellipse((174, y - 6, 192, y + 6), fill=PENS[1])
        lines = [{"bbox": [45, 42 + PITCH * i, 640, 102 + PITCH * i], "text": ""} for i in range(3)]
        return [ink_by_pen(c)[1] for c in cut_lines(photo, lines)], ink_by_pen(photo)[1]

    seen, whole = crops(100)
    assert seen[0] >= 0.97 * whole and seen[1] >= 0.97 * whole and seen[2] == 0
    seen, whole = crops(92)  # clearly the upper line's: shown once
    assert seen[0] >= 0.97 * whole and seen[1] <= 0.05 * whole


def test_long_tail_touching_the_next_line_is_not_cut_short():
    """A ្រ that starts in one line and runs down onto a letter of the next stays whole."""
    photo = Image.new("RGB", (700, 280), "white")
    d = ImageDraw.Draw(photo)
    for i in range(3):
        for x in range(50, 630, 40):
            d.arc((x, 60 + PITCH * i, x + 26, 80 + PITCH * i), 20, 340, fill=PENS[1], width=4)
    d.line((183, 60, 183, 122), fill=PENS[0], width=4)
    lines = [{"bbox": [45, 42 + PITCH * i, 640, 102 + PITCH * i], "text": ""} for i in range(3)]
    crops = [np.asarray(c).astype(int) for c in cut_lines(photo, lines)]
    rows = (np.abs(crops[0] - PENS[0]).sum(-1) < 90).any(1).sum()
    assert rows >= 52  # from the top of its line to the next line's letters; half way would be about 40
    assert ink_by_pen(Image.fromarray(crops[2].astype(np.uint8)))[0] == 0


def test_plain_line_is_the_untouched_rectangle():
    photo, lines, _ = page()
    x1, y1, x2, y2 = lines[1]["bbox"]
    crop = cut_lines(photo, [lines[0], {**lines[1], "plain": True}, lines[2]])[1]
    assert np.array_equal(np.asarray(crop), np.asarray(photo.crop((x1 - 4, y1 - 4, x2 + 4, y2 + 4))))


@pytest.mark.parametrize("boxes", [[], [[0, 0, 2, 2]], [[0, 0, 700, 280]] * 2, [[698, 278, 700, 280], [0, 0, 700, 3]]])
def test_odd_boxes_and_blank_paper_do_not_crash(boxes):
    for img in (page()[0], Image.new("RGB", (700, 280), "white"), Image.new("RGB", (700, 280), "black")):
        crops = cut_lines(img, [{"bbox": b, "text": ""} for b in boxes])
        assert len(crops) == len(boxes) and all(c.width and c.height for c in crops)


def test_export_and_preview_use_the_same_cut(env, api):
    photo, lines, _ = page()
    photo.save(env.images / "real.png")
    env.store.images(refresh=True)
    lines[1]["text"] = " "  # not exported, but its ink must still be kept out of the others
    ann = api.put("/api/annotation/real.png", json={"status": "reviewed", "lines": lines}).json()
    export(env.store, env.tmp / "out")
    rows = [json.loads(l) for l in (env.tmp / "out/lines/labels.jsonl").read_text("utf-8").splitlines()]
    assert [r["text"] for r in rows] == ["line 0", "line 2"]
    shown = api.post("/api/crops/real.png", json=ann).json()["crops"]
    for row, i in zip(rows, (0, 2)):
        saved = Image.open(env.tmp / "out/lines" / row["file_name"])
        assert Image.open(io.BytesIO(base64.b64decode(shown[i].split(",")[1]))).size == saved.size
        assert ink_by_pen(saved)[1] <= 0.01 * ink_by_pen(saved)[i]


def test_plain_choice_is_saved(env, api):
    line = {"bbox": [40, 40, 300, 90], "text": "a", "plain": True}
    api.put("/api/annotation/1.jpg", json={"lines": [line]})
    assert api.get("/api/annotation/1.jpg").json()["lines"][0]["plain"] is True
    assert api.post("/api/crops/1.jpg", json={"lines": "x"}).status_code == 400


def stroke(erase, x1, x2, y, r=12):
    return {"erase": erase, "r": r, "points": [[x1, y], [x2, y]]}


@pytest.mark.parametrize("plain", [False, True])
def test_reviewer_removes_ink_and_brings_it_back(plain):
    photo, lines, _ = page()
    lines = [{**l, "plain": plain} for l in lines]
    before = cut_lines(photo, lines)
    lines[1]["marks"] = [stroke(True, 45, 300, 130)]
    erased = cut_lines(photo, lines)
    assert ink_by_pen(erased[1])[1] < 0.75 * ink_by_pen(before[1])[1]
    assert np.asarray(erased[1])[20:40, 20:200].min() > 150  # paper colour, no dark or white patch
    assert [ink_by_pen(erased[i]) for i in (0, 2)] == [ink_by_pen(before[i]) for i in (0, 2)]
    lines[1]["marks"].append(stroke(False, 45, 300, 130))
    assert ink_by_pen(cut_lines(photo, lines)[1])[1] >= 0.99 * ink_by_pen(before[1])[1]


def test_ink_that_was_cut_away_comes_back_even_outside_the_image():
    photo, lines, _ = page()
    before = cut_lines(photo, lines)[1]
    lines[1]["marks"] = [stroke(False, 60, 300, 72)]  # the letters of the line above
    after = cut_lines(photo, lines)[1]
    assert after.height > before.height and after.width == before.width
    assert ink_by_pen(after)[0] > ink_by_pen(before)[0] + 200
    lines[1]["marks"] = [stroke(False, 60, 300, 5, 2)]  # too far away to belong to this line
    assert cut_lines(photo, lines)[1].height <= before.height + 40
