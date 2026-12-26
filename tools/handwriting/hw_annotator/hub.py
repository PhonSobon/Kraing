"""Push reviewed lines to a Hugging Face dataset.

The lines go up as Parquet files (image, text, page) with a README that describes the dataset.

What leaves this computer: line crops (no EXIF) and their text, from reviewed pages only.
What stays: the full page photos and their file names (pages get a short code instead).

The token is TOKEN_KEY in the .env file of this project (git ignores that file), or else the one from
`hf auth login`. It is sent to Hugging Face only, and never shown or returned to the browser.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
from pathlib import Path

from PIL import Image

from .cropping import cut_lines
from .export import _split
from .imaging import load_upright
from .store import Store

MARK = "khmer-hw-annotator"  # tag on datasets this tool made; it never overwrites any other
REPO_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}")
SHARD = 400_000_000  # bytes of images per Parquet file
ROWS = 100           # lines per row group: small enough for the dataset viewer to page through
SPLITS = {"train": "train", "val": "validation", "test": "test"}


ENV_FILE = Path(os.environ.get("KRAING_ENV") or Path(__file__).resolve().parent.parent / ".env")
TOKEN_RE = re.compile(r"hf_[A-Za-z0-9]{10,200}")


class HubError(RuntimeError):
    """A problem the user can act on; the message says how."""


def setting(key: str) -> str | None:
    """A value from the .env file, or None."""
    try:
        lines = ENV_FILE.read_text(encoding="utf-8-sig").splitlines()
    except FileNotFoundError:
        return None
    for line in lines:
        name, _, value = line.partition("=")
        if name.strip() == key:
            return value.strip().strip("\"'") or None
    return None


def token_key() -> str | None:
    return setting("TOKEN_KEY") or (setting("HF_TOKEN") if os.environ.get("KRAING_ENV") else None)


def save_token(token: str, api_factory) -> dict:
    """Check a token with Hugging Face and keep it as TOKEN_KEY; other lines of .env stay as they are."""
    token = token.strip()
    if not TOKEN_RE.fullmatch(token):
        raise HubError("This is not a Hugging Face token. A token starts with hf_ and has no spaces.")
    who = status(api_factory(token))
    if not who["signed_in"]:
        raise HubError(who["reason"])
    if who["role"] == "read":
        raise HubError("This token can only read. Make a token of the type Write, then paste it here.")
    old = ENV_FILE.read_text(encoding="utf-8-sig").splitlines() if ENV_FILE.exists() else []
    keep = [l for l in old if l.partition("=")[0].strip() != "TOKEN_KEY"]
    tmp = ENV_FILE.with_name(".env.tmp")
    tmp.write_text("\n".join([*keep, f"TOKEN_KEY={token}"]) + "\n", encoding="utf-8", newline="\n")
    tmp.replace(ENV_FILE)
    return who


def default_api(token: str | None = None):
    try:
        from huggingface_hub import HfApi
    except ImportError as e:  # pragma: no cover
        raise HubError("Install the Hugging Face library first: pip install huggingface_hub") from e
    return HfApi(token=token or token_key())


def _explain(e: Exception) -> str:
    code = getattr(getattr(e, "response", None), "status_code", None)
    if code == 401:
        return "Hugging Face did not accept your token. Paste a new token key, or run: hf auth login"
    if code == 403:
        return "Your Hugging Face token cannot write there. Use a token with write access to this account."
    if code == 429:
        return "Hugging Face is limiting requests. Wait a few minutes and push again."
    if code is None:
        return f"Could not reach Hugging Face ({type(e).__name__}). Check your internet connection."
    return re.sub(r"hf_\w+", "hf_***", f"Hugging Face answered with error {code}: {e}")[:400]


def status(api=None) -> dict:
    """Who is signed in, without ever returning the token."""
    from huggingface_hub.errors import LocalTokenNotFoundError
    try:
        me = (api or default_api()).whoami()
    except LocalTokenNotFoundError:
        return {"signed_in": False, "reason": "You are not signed in to Hugging Face on this computer."}
    except HubError as e:
        return {"signed_in": False, "reason": str(e)}
    except Exception as e:
        return {"signed_in": False, "reason": _explain(e)}
    return {"signed_in": True, "name": me["name"], "orgs": [o["name"] for o in me.get("orgs", [])],
            "role": ((me.get("auth") or {}).get("accessToken") or {}).get("role")}


def reviewed_lines(store: Store):
    """(image_id, all its lines) for every reviewed page that has text."""
    for image_id in store.images():
        if store.status_of(image_id) == "reviewed":
            lines = store.load(image_id)["lines"]
            if any(l["text"].strip() for l in lines):
                yield image_id, lines


def ready(store: Store) -> dict:
    counts = [sum(bool(l["text"].strip()) for l in lines) for _, lines in reviewed_lines(store)]
    return {"pages": len(counts), "lines": sum(counts)}


def _schema():
    import pyarrow as pa
    features = {"image": {"_type": "Image"}, "text": {"dtype": "string", "_type": "Value"},
                "page": {"dtype": "string", "_type": "Value"}}
    return pa.schema([("image", pa.struct([("bytes", pa.binary()), ("path", pa.string())])),
                      ("text", pa.string()), ("page", pa.string())],
                     metadata={"huggingface": json.dumps({"info": {"features": features}})})


class _SplitWriter:
    """Writes one split as Parquet files of at most about SHARD bytes, a few rows in memory at a time."""

    def __init__(self, folder: Path, split: str):
        self.folder, self.split, self.schema = folder, split, _schema()
        self.files, self.rows, self.writer = [], [], None
        self.lines = self.size = 0

    def add(self, row: dict):
        self.rows.append(row)
        self.lines += 1
        self.size += len(row["image"]["bytes"])
        if len(self.rows) >= ROWS or self.size >= SHARD:
            self._flush()
        if self.size >= SHARD:
            self._finish_file()

    def _flush(self):
        import pyarrow as pa
        import pyarrow.parquet as pq
        if not self.rows:
            return
        if self.writer is None:
            self.files.append(self.folder / f"{self.split}-{len(self.files):05d}.part")
            self.writer = pq.ParquetWriter(self.files[-1], self.schema, write_page_index=True)
        self.writer.write_table(pa.Table.from_pylist(self.rows, schema=self.schema))
        self.rows = []

    def _finish_file(self):
        if self.writer:
            self.writer.close()
        self.writer, self.size = None, 0

    def close(self):
        self._flush()
        self._finish_file()
        for n, f in enumerate(self.files):
            f.rename(self.folder / f"{self.split}-{n:05d}-of-{len(self.files):05d}.parquet")


def build(store: Store, out: Path) -> dict:
    """Write data/<split>-00000-of-0000N.parquet, the layout the Hugging Face Hub itself uses."""
    if out.exists():
        shutil.rmtree(out)  # this folder only ever holds the previous build
    (out / "data").mkdir(parents=True)
    writers: dict[str, _SplitWriter] = {}
    pages: dict[str, int] = {}
    unsure = 0
    try:
        for image_id, lines in reviewed_lines(store):
            split = SPLITS[_split(image_id, 0.1, 0.1)]
            page = hashlib.sha256(image_id.encode("utf-8")).hexdigest()[:16]
            img = load_upright(store.image_path(image_id))
            pages[split] = pages.get(split, 0) + 1
            for n, (l, crop) in enumerate(zip(lines, cut_lines(img, lines)), 1):
                if crop is None or not l["text"].strip():
                    continue
                buf = io.BytesIO()
                crop.save(buf, "PNG")
                if split not in writers:
                    writers[split] = _SplitWriter(out / "data", split)
                writers[split].add({"image": {"bytes": buf.getvalue(), "path": f"{page}_{n:03d}.png"},
                                    "text": l["text"].strip(), "page": page})
                unsure += bool(l.get("uncertain"))
    finally:
        for w in writers.values():
            w.close()
    return {"pages": sum(pages.values()), "lines": sum(w.lines for w in writers.values()), "unsure": unsure,
            "splits": {s: writers[s].lines for s in SPLITS.values() if s in writers},
            "split_pages": {s: pages[s] for s in SPLITS.values() if s in pages}}


def verify(out: Path, info: dict) -> dict:
    """Read the Parquet files back and check every line. Returns their number, size and things to look at."""
    import pyarrow.parquet as pq
    files = sorted((out / "data").glob("*.parquet"))
    found, where, no_khmer, seen, repeated = {}, {}, 0, set(), 0
    for f in files:
        split = f.name.split("-")[0]
        for batch in pq.ParquetFile(f).iter_batches(batch_size=ROWS):
            for row in batch.to_pylist():
                try:
                    Image.open(io.BytesIO(row["image"]["bytes"])).verify()
                except Exception as e:
                    raise HubError(f"The image {row['image']['path']} is damaged. Nothing was uploaded.") from e
                if not row["text"] or where.setdefault(row["page"], split) != split:
                    raise HubError("The prepared files are not consistent. Nothing was uploaded; please try again.")
                found[split] = found.get(split, 0) + 1
                no_khmer += not re.search("[\u1780-\u17ff]", row["text"])
                key = hashlib.sha256(row["image"]["bytes"]).digest()
                repeated += key in seen
                seen.add(key)
    if found != info["splits"]:
        raise HubError("The prepared files do not hold every line. Nothing was uploaded; please try again.")
    notes = []
    if info["unsure"]:
        notes.append(f"{info['unsure']} lines still have the yellow Check mark.")
    if no_khmer:
        notes.append(f"{no_khmer} lines have no Khmer letters, for example English or numbers only.")
    if repeated:
        notes.append(f"{repeated} line images appear more than once.")
    missing = [s for s in SPLITS.values() if s not in found]
    if missing:
        notes.append(f"There is no {' or '.join(missing)} part yet. Pages are shared out by chance (80/10/10), "
                     "so this goes away as you review more pages.")
    return {"files": len(files), "bytes": sum(f.stat().st_size for f in files), "notes": notes}


STATS = "<!-- numbers: written by the tool on every push -->", "<!-- end of numbers -->"


def _numbers(info: dict) -> str:
    rows = "\n".join(f"| `{s}` | {info['split_pages'][s]:,} | {n:,} |" for s, n in info["splits"].items())
    return (f"{STATS[0]}\n| Split | Pages | Lines |\n|---|---:|---:|\n{rows}\n"
            f"| **Total** | **{info['pages']:,}** | **{info['lines']:,}** |\n{STATS[1]}")


def make_card(info: dict, repo_id: str, old: str | None = None) -> str:
    """The dataset's README. On later pushes only the numbers and the list of splits change; the user's text stays."""
    from huggingface_hub import DatasetCard
    if old is None:
        first = next(iter(info["splits"]))
        old = f"""---
pretty_name: Khmer Handwriting Lines
language:
- km
task_categories:
- image-to-text
tags:
- khmer
- handwriting
- ocr
- htr
- {MARK}
---
# Khmer Handwriting Lines

Images of single handwritten Khmer lines with their transcription, for training and testing
handwriting recognition (OCR/HTR).

## Contents

{_numbers(info)}

All lines of a page are in the same split, so the validation and test pages are never seen in training.

| Column | Type | Meaning |
|---|---|---|
| `image` | image | one handwritten line, cut out of a page photo |
| `text` | string | what is written, in Unicode Khmer |
| `page` | string | code of the page the line came from |

## Use

```python
from datasets import load_dataset

ds = load_dataset("{repo_id}")
row = ds["{first}"][0]
row["image"].show()
print(row["text"])
```

## How it was made

1. An AI model found the lines on each page photo and drafted the text.
2. A person checked every page and corrected the boxes and the text. Only checked pages are included.
3. Each line was cut out by pen stroke. Ink of neighbouring lines was painted over with the colour of the paper.

The text is written as it stands on the page: spelling mistakes of the writer are kept.

## Limits

- Transcriptions can still contain mistakes, most likely in hard-to-read words.
- Where two lines touch, a stroke of one line can remain in the image of the other.
- The pages are mostly school notes and essays, so other kinds of writing are rare.
"""
    a, b = old.find(STATS[0]), old.find(STATS[1])
    if 0 <= a < b:
        old = old[:a] + _numbers(info) + old[b + len(STATS[1]):]
    card = DatasetCard(old, ignore_metadata_errors=True)
    n = info["lines"]
    card.data.size_categories = ["n<1K" if n < 1000 else "1K<n<10K" if n < 10_000 else "10K<n<100K" if n < 100_000 else "100K<n<1M"]
    card.data.configs = [{"config_name": "default", "data_files": [
        {"split": s, "path": f"data/{s}-*"} for s in info["splits"]]}]
    return str(card)


def _check_name(repo_id: str) -> str:
    repo_id = repo_id.strip()
    if not REPO_RE.fullmatch(repo_id) or ".." in repo_id or "--" in repo_id or repo_id.endswith((".git", ".", "-")):
        raise HubError("Write the dataset name as account/name, using letters, digits, - _ and .")
    return repo_id


def prepare(store: Store, repo_id: str) -> dict:
    """Build and check the files of a push in <workspace>/hf_upload. Uploads nothing."""
    repo_id = _check_name(repo_id)
    out = store.workdir / "hf_upload"
    info = build(store, out)
    if not info["lines"]:
        raise HubError("There are no reviewed lines yet. Mark at least one page as reviewed first.")
    info.update(verify(out, info))
    info["readme"] = make_card(info, repo_id)
    (out / "README.md").write_text(info["readme"], encoding="utf-8", newline="\n")
    return {**info, "folder": str(out)}


def push(store: Store, repo_id: str, private: bool = True, confirm_public: bool = False, api=None) -> dict:
    repo_id = _check_name(repo_id)
    if not private and not confirm_public:
        raise HubError("Confirm that you may publish this handwriting before making it public.")
    api = api or default_api()
    who = status(api)
    if not who["signed_in"]:
        raise HubError(who["reason"])

    out = store.workdir / "hf_upload"
    info = prepare(store, repo_id)

    from huggingface_hub.errors import RepositoryNotFoundError
    try:
        try:
            repo = api.repo_info(repo_id, repo_type="dataset")
        except RepositoryNotFoundError:
            repo = None
        old_card = None
        if repo is None:
            api.create_repo(repo_id, repo_type="dataset", private=private)
        else:
            if bool(repo.private) != private:
                now, want = ("private", "public") if repo.private else ("public", "private")
                raise HubError(f"{repo_id} already exists and is {now}, but you chose {want}. "
                               "Nothing was uploaded. Pick another name, or change it on huggingface.co.")
            files = {s.rfilename for s in repo.siblings or []}
            if files - {".gitattributes"}:
                if MARK not in (repo.tags or []):
                    raise HubError(f"{repo_id} already holds other data that this tool did not make. "
                                   "Nothing was uploaded. Pick another name.")
                if "README.md" in files:
                    old_card = Path(api.hf_hub_download(repo_id, "README.md", repo_type="dataset")
                                    ).read_text(encoding="utf-8")
        (out / "README.md").write_text(make_card(info, repo_id, old_card), encoding="utf-8", newline="\n")
        # One commit: the new lines go in and lines that no longer exist go out together.
        api.upload_folder(
            repo_id=repo_id, repo_type="dataset", folder_path=out, delete_patterns=["data/**"],
            commit_message=f"{info['lines']} lines from {info['pages']} reviewed pages",
        )
    except HubError:
        raise
    except Exception as e:
        raise HubError(_explain(e)) from e
    return {**info, "repo_id": repo_id, "private": private, "url": f"https://huggingface.co/datasets/{repo_id}"}
