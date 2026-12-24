"""Pushing to Hugging Face, against a fake that records what would be uploaded."""
import io

import pyarrow.parquet as pq
import pytest
from conftest import KM, hub_error
from PIL import Image

from hw_annotator import hub

REPO = "tester/lines"


def push(env, repo=REPO, **kw):
    return hub.push(env.store, repo, api=env.hf, **kw)


def rows(upload):
    return [r for f, data in upload["files"].items() if f.endswith(".parquet") for r in pq.read_table(io.BytesIO(data)).to_pylist()]


def test_first_push_is_private_and_only_reviewed_lines(env):
    env.seed("1.jpg", "reviewed", (KM, " "))
    env.seed("2.jpg", "auto", ("unchecked",))
    r = push(env)
    up = env.hf.uploads[0]
    assert [x["text"] for x in rows(up)] == [KM] and r["lines"] == 1
    assert up["private"] is True and r["url"].endswith("/datasets/" + REPO)


def test_photo_names_metadata_and_pages_stay_home(env):
    env.seed("set/4.jpg", "reviewed")
    push(env)
    files = env.hf.uploads[0]["files"]
    lines = rows(env.hf.uploads[0])
    everything = b"".join(files.values()) + repr((lines, list(files))).encode()
    assert b"SECRET-EXIF" not in everything and b"4.jpg" not in everything and b"set/" not in everything
    assert len(lines) == 3 and not any(Image.open(io.BytesIO(x["image"]["bytes"])).info for x in lines)
    assert sorted(f.rsplit(".")[-1] for f in files) == ["md", "parquet"]


def test_public_needs_confirmation(env):
    env.seed("1.jpg", "reviewed")
    with pytest.raises(hub.HubError, match="Confirm"):
        push(env, private=False)
    assert not env.hf.uploads and not env.hf.repos
    push(env, private=False, confirm_public=True)
    assert env.hf.uploads[0]["private"] is False


@pytest.mark.parametrize("body", [{}, {"private": 0}, {"private": None}, {"private": "false"}])
def test_api_defaults_to_private(api, env, body):
    env.seed("1.jpg", "reviewed")
    assert api.post("/api/hub/push", json={"repo_id": REPO, **body}).status_code == 200
    assert env.hf.uploads[0]["private"] is True


def test_private_push_never_lands_in_a_public_dataset(env):
    env.seed("1.jpg", "reviewed")
    env.hf.add(REPO, private=False, tags=[hub.MARK])
    with pytest.raises(hub.HubError, match="is public, but you chose private"):
        push(env)
    assert not env.hf.uploads


def test_other_datasets_are_never_overwritten(env):
    env.seed("1.jpg", "reviewed")
    env.hf.add(REPO, files=[".gitattributes", "data/train/theirs.parquet"])
    with pytest.raises(hub.HubError, match="already holds other data"):
        push(env)
    assert not env.hf.uploads


def test_second_push_replaces_lines_and_keeps_the_written_page(env):
    env.seed("1.jpg", "reviewed")
    push(env)
    card = env.tmp / "card.md"
    card.write_bytes(env.hf.uploads[0]["files"]["README.md"] + "\nMy own notes ខ្មែរ\n".encode())
    env.hf.cards[REPO] = card
    env.seed("2.jpg", "reviewed")
    env.hf.add(REPO, files=[".gitattributes", "README.md", "data/train/x.png"], tags=[hub.MARK])
    push(env)
    up = env.hf.uploads[1]
    text = up["files"]["README.md"].decode()
    assert "My own notes ខ្មែរ" in text and up["delete"] == ["data/**"]
    assert "| **Total** | **2** | **6** |" in text and "| **Total** | **1** |" not in text


@pytest.mark.parametrize("name", ["", "lines", "a/b/c", "../x", "a/..", "tester/ខ្មែរ", "a b/c", "a/b?x", "https://huggingface.co/a/b", "a/b\n"[:2], "a/x.git"])
def test_bad_names_are_refused(env, name):
    env.seed("1.jpg", "reviewed")
    with pytest.raises(hub.HubError, match="account/name"):
        push(env, name)


def test_nothing_reviewed_creates_nothing(env):
    with pytest.raises(hub.HubError, match="no reviewed lines"):
        push(env)
    assert not env.hf.repos


def test_signed_out(api, env):
    env.hf.signed_in = False
    env.seed("1.jpg", "reviewed")
    assert api.get("/api/hub").json()["signed_in"] is False
    r = api.post("/api/hub/push", json={"repo_id": REPO})
    assert r.status_code == 400 and "not signed in" in r.json()["detail"]


@pytest.mark.parametrize("err,words", [(hub_error(401), "hf auth login"), (hub_error(403), "write access"), (hub_error(429), "Wait"),
                                       (hub_error(500), "error 500"), (ConnectionError("hf_abcDEF123"), "internet connection")])
def test_failures_say_what_to_do_and_hide_the_token(env, err, words):
    env.seed("1.jpg", "reviewed")
    env.hf.error = err
    with pytest.raises(hub.HubError, match=words) as e:
        push(env)
    assert "abcDEF123" not in str(e.value)


def test_uploaded_folder_loads_with_datasets(env):
    datasets = pytest.importorskip("datasets")
    ids = env.store.images()
    for i in ids:
        env.seed(i, "reviewed", (KM, "two"))
    push(env)
    folder = env.store.workdir / "hf_upload"
    ds = datasets.load_dataset(str(folder), cache_dir=str(env.tmp / "cache"))
    rows = [r for s in ds.values() for r in s]
    assert len(rows) == 2 * len(ids) and {r["text"] for r in rows} == {KM, "two"}
    assert rows[0]["image"].width > 200 and set(rows[0]) == {"image", "text", "page"}
    pages = [{r["page"] for r in s} for s in ds.values()]
    assert sum(map(len, pages)) == len(set().union(*pages)) == len(ids)


def test_check_builds_everything_and_uploads_nothing(api, env):
    env.seed("1.jpg", "reviewed", (KM, "abc"), uncertain=(0,))
    r = api.post("/api/hub/check", json={"repo_id": REPO}).json()
    notes = " ".join(r["notes"])
    assert (r["lines"], r["files"]) == (2, 1) and "Check mark" in notes and "no Khmer" in notes and "no train or" in notes.replace("validation", "train")
    assert REPO in r["readme"] and hub.MARK in r["readme"] and "| **Total** | **1** | **2** |" in r["readme"]
    assert not env.hf.uploads and not env.hf.repos
    assert api.post("/api/hub/check", json={"repo_id": "bad"}).status_code == 400


def test_big_splits_become_several_files(env, monkeypatch):
    monkeypatch.setattr(hub, "SHARD", 1500)
    monkeypatch.setattr(hub, "ROWS", 2)
    for i in env.store.images():
        env.seed(i, "reviewed", (KM, "two", "three"))
    r = push(env)
    names = sorted(f for f in env.hf.uploads[0]["files"] if f.endswith(".parquet"))
    assert r["files"] == len(names) > len(r["splits"]) and len(rows(env.hf.uploads[0])) == 18
    for s in r["splits"]:
        mine = [n for n in names if n.startswith(f"data/{s}-")]
        assert mine == [f"data/{s}-{i:05d}-of-{len(mine):05d}.parquet" for i in range(len(mine))]


def test_a_damaged_build_is_never_uploaded(env, monkeypatch):
    env.seed("1.jpg", "reviewed")
    real = hub.build

    def lossy(store, out):
        info = real(store, out)
        info["splits"] = {s: n + 1 for s, n in info["splits"].items()}
        return info

    monkeypatch.setattr(hub, "build", lossy)
    with pytest.raises(hub.HubError, match="do not hold every line"):
        push(env)
    assert not env.hf.uploads and not env.hf.repos


TOKEN = "hf_" + "a1B2" * 8


def test_token_key_is_checked_saved_and_never_returned(api, env):
    hub.ENV_FILE.write_text("OTHER=1\nTOKEN_KEY=hf_old\n", encoding="utf-8")
    r = api.post("/api/hub/token", json={"token": f"  {TOKEN}\n"})
    assert r.status_code == 200 and TOKEN not in r.text and TOKEN not in api.get("/api/hub").text
    assert hub.ENV_FILE.read_text(encoding="utf-8") == f"OTHER=1\nTOKEN_KEY={TOKEN}\n"
    assert hub.token_key() == TOKEN and hub.default_api().token == TOKEN
    assert "SECRET" not in api.get("/api/hub").text


@pytest.mark.parametrize("token,words", [("", "starts with hf_"), ("abc", "starts with hf_"), (TOKEN + "\nX=1", "starts with hf_")])
def test_text_that_is_no_token_is_refused(api, token, words):
    r = api.post("/api/hub/token", json={"token": token})
    assert r.status_code == 400 and words in r.json()["detail"] and not hub.ENV_FILE.exists()


def test_token_that_cannot_write_or_is_not_accepted_is_not_saved(api, env):
    env.hf.role = "read"
    assert "only read" in api.post("/api/hub/token", json={"token": TOKEN}).json()["detail"]
    env.hf.whoami = lambda: (_ for _ in ()).throw(hub_error(401))
    r = api.post("/api/hub/token", json={"token": TOKEN})
    assert "did not accept your token" in r.json()["detail"] and TOKEN not in r.text and not hub.ENV_FILE.exists()


@pytest.mark.parametrize("line", [f"TOKEN_KEY={TOKEN}", f'TOKEN_KEY = "{TOKEN}"', f"\ufeffTOKEN_KEY='{TOKEN}'"])
def test_token_key_written_by_hand(env, line):
    hub.ENV_FILE.write_text(line, encoding="utf-8")
    assert hub.token_key() == TOKEN


def test_git_ignores_the_token_file():
    from pathlib import Path
    assert ".env" in (Path(__file__).parent.parent / ".gitignore").read_text().split()
