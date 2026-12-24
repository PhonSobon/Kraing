"""Saving, drafting and exporting."""
import json
import time

import pytest
from conftest import KM, make_page
from PIL import Image

from hw_annotator.autoannotate import annotate_batch, annotate_one
from hw_annotator.claude_engine import AutoResult, EngineError, NotSignedIn, PlanLimit, _claude_code_error
from hw_annotator.export import export
from hw_annotator.imaging import scale_box

LINE = {"bbox": [40, 40, 300, 90], "text": KM, "uncertain": False}


def wait_job(api):
    for _ in range(200):
        j = api.get("/api/job").json()
        if not j["running"]:
            return j
        time.sleep(0.02)
    raise AssertionError("batch did not finish")


def test_lists_photos_in_number_order_and_nothing_else(api):
    d = api.get("/api/images").json()
    assert [i["id"] for i in d["items"]] == ["1.jpg", "2.jpg", "3.jpg", "10.jpg", "set/4.jpg", "set/5.jpg"]
    assert d["counts"]["todo"] == 6


def test_khmer_text_is_saved_exactly(api, env):
    r = api.put("/api/annotation/1.jpg", json={"status": "reviewed", "lines": [LINE]})
    assert r.status_code == 200
    assert env.texts("1.jpg") == [KM]


def test_save_from_an_old_copy_is_refused(api):
    a = api.get("/api/annotation/1.jpg").json()
    assert api.put("/api/annotation/1.jpg", json={**a, "lines": [LINE]}).status_code == 200
    assert api.put("/api/annotation/1.jpg", json={**a, "lines": []}).status_code == 409
    assert len(api.get("/api/annotation/1.jpg").json()["lines"]) == 1


def test_annotations_from_before_revisions_still_open_and_save(api, env):
    env.seed("1.jpg")
    p = env.store._ann_path("1.jpg")
    old = json.loads(p.read_text("utf-8"))
    del old["rev"]
    p.write_text(json.dumps(old), "utf-8")
    a = api.get("/api/annotation/1.jpg").json()
    assert a["rev"] == 0 and api.put("/api/annotation/1.jpg", json=a).json()["rev"] == 1


@pytest.mark.parametrize("bbox", [[1, 2, 3], ["a", 0, 9, 9], None, [10, 10, 10, 50], [9000, 9000, 9100, 9100]])
def test_impossible_boxes_are_refused(api, bbox):
    assert api.put("/api/annotation/1.jpg", json={"lines": [{"bbox": bbox, "text": "x"}]}).status_code == 400


def test_infinite_box_and_broken_unicode_are_refused(api, env):
    head = {"Content-Type": "application/json"}
    for body in (b'{"lines":[{"bbox":[0,0,1e999,50],"text":"x"}]}', b'{"lines":[{"bbox":[0,0,NaN,50],"text":"x"}]}',
                 b'{"lines":[{"bbox":[0,0,50,50],"text":"\\ud800"}]}'):
        assert api.put("/api/annotation/1.jpg", content=body, headers=head).status_code == 400
    assert not list(env.store.ann_dir.glob("*.tmp"))


def test_reversed_box_is_put_right_and_clamped(api):
    r = api.put("/api/annotation/1.jpg", json={"lines": [{"bbox": [900, 90, 40, -5], "text": "a\nb"}]}).json()
    assert r["lines"][0]["bbox"] == [40, 0, 600, 90]
    assert r["lines"][0]["text"] == "a b"


def test_unknown_status_and_missing_page(api):
    assert api.put("/api/annotation/1.jpg", json={"status": "done", "lines": []}).status_code == 400
    assert api.get("/api/annotation/99.jpg").status_code == 404


def test_damaged_photo_and_damaged_annotation_give_a_clear_error(api, env):
    (env.images / "bad.jpg").write_bytes(b"not a photo")
    env.store._ann_path("1.jpg").write_text("{broken", "utf-8")
    items = {i["id"]: i["status"] for i in api.get("/api/images?refresh=true").json()["items"]}
    assert items["1.jpg"] == "error"
    for page in ("bad.jpg", "1.jpg"):
        r = api.get("/api/annotation/" + page)
        assert r.status_code == 422 and "cannot be opened" in r.json()["detail"]


def test_tiff_is_shown_as_png(api, env):
    Image.new("RGB", (50, 40)).save(env.images / "scan.tif")
    r = api.get("/api/file/scan.tif")
    assert r.headers["content-type"] == "image/png" and r.content[:4] == b"\x89PNG"


def test_same_flattened_name_keeps_separate_annotations(env):
    make_page(env.images / "set__4.jpg")
    env.store.images(refresh=True)
    env.seed("set/4.jpg", texts=("folder",))
    env.seed("set__4.jpg", texts=("flat",))
    assert env.texts("set/4.jpg") == ["folder"] and env.texts("set__4.jpg") == ["flat"]


def test_draft_one_page(api):
    r = api.post("/api/auto/set/4.jpg").json()
    assert r["status"] == "auto" and len(r["lines"]) == 2


def test_failed_redraft_keeps_reviewed_lines(api, env):
    env.seed("1.jpg", "reviewed")
    env.claude.fail = {"1.jpg"}
    r = api.post("/api/auto/1.jpg").json()
    assert r["status"] == "reviewed" and len(r["lines"]) == 3 and "limit" in r["error"]


def test_edit_made_while_claude_reads_is_kept(api, env):
    env.claude.during = lambda p: env.seed("1.jpg", "reviewed", ("mine",))
    assert api.post("/api/auto/1.jpg").status_code == 409
    assert env.texts("1.jpg") == ["mine"]


def test_batch_skips_reviewed_survives_bad_photo_and_reports(api, env):
    env.seed("1.jpg", "reviewed", ("mine",))
    (env.images / "bad.jpg").write_bytes(b"nope")
    api.get("/api/images?refresh=true")
    env.claude.fail = {"2.jpg"}
    api.post("/api/auto-batch?limit=50&workers=3")
    j = wait_job(api)
    assert j["counts"] == {"auto": 4, "error": 2}
    assert env.texts("1.jpg") == ["mine"]


def test_batch_keeps_a_page_edited_meanwhile(env):
    env.claude.during = lambda p: p.name == "2.jpg" and env.seed("2.jpg", "reviewed", ("mine",))
    counts = annotate_batch(env.store, env.claude, log=lambda m: None)
    assert counts["kept"] == 1 and env.texts("2.jpg") == ["mine"]


def test_batch_stop_and_no_second_batch(api, env):
    env.claude.delay = 0.3
    assert api.post("/api/auto-batch").status_code == 200
    assert api.post("/api/auto-batch").status_code == 409
    api.post("/api/auto-stop")
    j = wait_job(api)
    assert j["counts"].get("auto", 0) <= 1 and j["counts"]["stopped"] >= 5


@pytest.mark.parametrize("q", ["limit=0", "limit=100000", "workers=0", "workers=999", "limit=x"])
def test_batch_limits(api, q):
    assert api.post("/api/auto-batch?" + q).status_code == 422


def test_export_only_reviewed_unless_asked(api, env):
    env.seed("1.jpg", "reviewed")
    env.seed("2.jpg", "auto")
    assert api.post("/api/export").json()["lines"] == 3
    assert api.post("/api/export?include_auto=true").json()["lines"] == 6


def test_export_files_agree_and_old_crops_go(env):
    make_page(env.images / "1.png")
    env.store.images(refresh=True)
    out = env.tmp / "out"
    env.seed("2.jpg", "reviewed")
    export(env.store, out)
    env.seed("2.jpg", "skipped")
    env.seed("1.jpg", "reviewed", ("a", " "))
    env.seed("1.png", "reviewed", ("b",))
    r = export(env.store, out)
    rows = [json.loads(l) for l in (out / "lines/labels.jsonl").read_text("utf-8").splitlines()]
    files = {p.name for p in (out / "lines/images").iterdir()}
    assert r["lines"] == 2 and {x["text"] for x in rows} == {"a", "b"}
    assert files == {x["file_name"].split("/")[1] for x in rows}
    for l in (out / "paddle_det/Label.txt").read_text("utf-8").splitlines():
        json.loads(l.split("\t")[1])


def test_boxes_scale_back_to_the_original_photo():
    assert scale_box([50, 10, 10, 200], (100, 100), (200, 400)) == [20, 40, 100, 400]


def test_page_without_handwriting_is_skipped(env, api, monkeypatch):
    monkeypatch.setattr(env.claude, "annotate", lambda path: AutoResult([], "fake", "fake-1"))
    ann = annotate_one(env.store, env.claude, "1.jpg")
    assert (ann["status"], ann["lines"], ann["error"]) == ("skipped", [], None)
    env.store.save({**ann, "status": "auto", "lines": [{"bbox": [1, 1, 50, 50], "text": "mine"}]})
    ann = annotate_one(env.store, env.claude, "1.jpg")
    assert ann["status"] == "auto" and ann["lines"][0]["text"] == "mine" and "were kept" in ann["error"]


def test_sorted_out_photos_are_not_listed(env):
    before = env.store.images(refresh=True)
    for folder in ("not_handwriting", "fb/not_handwriting", "fb/math_science", "_duplicates/fb"):
        make_page(env.images / folder / "x.jpg")
    make_page(env.images / "fb" / "not_handwriting.jpg")  # only folders count, not file names
    assert set(env.store.images(refresh=True)) - set(before) == {"fb/not_handwriting.jpg"}


MARK = {"erase": True, "r": 9, "points": [[50, 65], [200, 65]]}


def test_ink_changes_are_saved_and_exported(api, env):
    env.seed("1.jpg")
    ann = api.get("/api/annotation/1.jpg").json()
    export(env.store, env.tmp / "a", include_auto=True)
    ann["lines"][0]["marks"] = [MARK]
    r = api.put("/api/annotation/1.jpg", json=ann)
    assert r.status_code == 200 and env.store.load("1.jpg")["lines"][0]["marks"] == [MARK]
    assert "marks" not in env.store.load("1.jpg")["lines"][1]
    export(env.store, env.tmp / "b", include_auto=True)
    crop = lambda d, n: (env.tmp / d / "lines" / "images" / f"1_l{n:03d}.png").read_bytes()
    assert crop("a", 1) != crop("b", 1) and crop("a", 2) == crop("b", 2)
    got = api.post("/api/crops/1.jpg", json={"lines": ann["lines"]}).json()
    assert len(got["crops"]) == len(got["places"]) == len(got["views"]) == 3


@pytest.mark.parametrize("change", [{"erase": 1}, {"r": 0}, {"r": 1e9}, {"points": []}, {"points": [[1]]},
                                    {"points": "ab"}, {"points": [[0, 0]] * 5001}])
def test_impossible_ink_changes_are_refused(api, env, change):
    env.seed("1.jpg")
    ann = api.get("/api/annotation/1.jpg").json()
    ann["lines"][0]["marks"] = [{**MARK, **change}]
    assert api.put("/api/annotation/1.jpg", json=ann).status_code == 400


def test_batch_of_every_page_waits_for_the_plan_limit_and_goes_on(env):
    tries, waits = [], []

    def limited(path):
        tries.append(path.name)
        if len(tries) in (2, 3):
            raise PlanLimit("limit reached")

    env.claude.during = limited
    counts = annotate_batch(env.store, env.claude, log=lambda m: None, on_wait=waits.append, wait=0.01)
    assert counts == {"auto": 6, "error": 0} and len(tries) == 8 and tries[1] == tries[2] == tries[3]
    assert "limit reached" in waits and waits[-1] is None


def test_batch_can_be_stopped_while_it_waits(api, env):
    def limited(path):
        raise PlanLimit("limit reached")

    env.claude.during = limited
    assert api.post("/api/auto-batch?every=true").status_code == 200
    for _ in range(100):
        if api.get("/api/job").json()["waiting"]:
            break
        time.sleep(0.02)
    assert api.get("/api/job").json()["waiting"] == "limit reached"
    api.post("/api/auto-stop")
    j = wait_job(api)
    assert j["counts"]["stopped"] == 6 and j["waiting"] is None
    assert {env.store.status_of(i) for i in env.store.images()} == {"todo"}
    r = api.post("/api/auto/1.jpg")
    assert r.status_code == 503 and env.store.status_of("1.jpg") == "todo"


def test_batch_gives_up_when_nothing_works(env):
    env.claude.fail = {p.split("/")[-1] for p in env.store.images()}
    log = []
    counts = annotate_batch(env.store, env.claude, log=log.append)
    assert counts["error"] == 5 and counts["stopped"] == 1 and any("5 failures in a row" in m for m in log)


@pytest.mark.parametrize("message,kind", [
    ("Claude AI usage limit reached|1766570400", PlanLimit), ("You've hit your limit \u00b7 resets 3pm", PlanLimit),
    ("You've hit your session limit \u00b7 resets 3pm", PlanLimit), ("5-hour limit reached", PlanLimit),
    ("Invalid API key \u00b7 Please run /login", NotSignedIn), ("error_max_turns", EngineError)])
def test_claude_code_errors_are_told_apart(message, kind):
    assert type(_claude_code_error(message)) is kind
