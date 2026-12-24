"""Annotation storage: one JSON file per image under <workdir>/annotations/.

Annotation format:
{
  "image": "sub/folder/1.jpg",          # path relative to the images folder
  "width": 1334, "height": 112,          # upright (EXIF-rotated) size
  "status": "todo|auto|reviewed|skipped|error",
  "engine": "claude_code", "model": "...", "error": null,
  "lines": [{"bbox": [x1, y1, x2, y2], "text": "...", "uncertain": false,
             "plain": false,                 # true: export the plain rectangle, not the cleaned cut
             "marks": [{"erase": true, "r": 6, "points": [[x, y], ...]}]}],
                                         # optional: ink the reviewer removed (erase) or brought back
  "reviewed_by": "owner",                # or a reviewer's email; never exported or pushed
  "rev": 3,                              # goes up by one on every save
  "updated_at": "2026-12-23T10:00:00"
}
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime
from pathlib import Path

from .imaging import IMAGE_EXTS, load_upright

# folders for photos that were sorted out of the dataset
IGNORED_FOLDERS = {"not_handwriting", "math_science", "_duplicates"}
MOVE_TO = ("math_science", "not_handwriting")  # where the app itself moves pages
STATUSES = ("todo", "auto", "reviewed", "skipped", "error")


class Conflict(RuntimeError):
    """The page was saved by someone else (another tab, or a batch) since it was loaded."""


class Store:
    def __init__(self, images_dir: Path, workdir: Path):
        self.images_dir = images_dir.resolve()
        self.workdir = workdir.resolve()
        self.ann_dir = self.workdir / "annotations"
        self.ann_dir.mkdir(parents=True, exist_ok=True)
        self.removed_dir = self.workdir / "annotations_removed"  # of pages that were moved out
        self._lock = threading.RLock()
        self._images: list[str] | None = None

    # ---- images ---------------------------------------------------------
    def images(self, refresh: bool = False) -> list[str]:
        if self._images is None or refresh:
            found = [
                p.relative_to(self.images_dir).as_posix()
                for p in self.images_dir.rglob("*")
                if p.is_file() and p.suffix.lower() in IMAGE_EXTS and self.workdir not in p.parents
                and not IGNORED_FOLDERS.intersection(p.relative_to(self.images_dir).parts[:-1])
            ]
            self._images = sorted(found, key=_natural_key)
        return self._images

    def image_path(self, image_id: str) -> Path:
        try:
            path = (self.images_dir / image_id).resolve()
            ok = (self.images_dir in path.parents and self.workdir not in path.parents
                  and path.suffix.lower() in IMAGE_EXTS and path.is_file())
        except (OSError, ValueError):  # e.g. a null byte or characters Windows forbids
            ok = False
        if not ok:
            raise FileNotFoundError(image_id)
        return path

    # ---- annotations ----------------------------------------------------
    def _ann_path(self, image_id: str, folder: Path | None = None) -> Path:
        flat = image_id.replace("/", "__")
        folder = folder or self.ann_dir
        p = folder / (flat + ".json")
        if "__" in flat and p.exists():
            # "a/b.jpg" and "a__b.jpg" flatten to the same name: the second one gets its own file
            owner = _read_json(p).get("image", image_id)
            if owner != image_id:
                digest = hashlib.sha256(image_id.encode("utf-8")).hexdigest()[:8]
                p = folder / f"{flat}.{digest}.json"
        return p

    def load(self, image_id: str) -> dict:
        p = self._ann_path(image_id)
        if p.exists():
            ann = _read_json(p)
            if not ann:
                raise ValueError(f"The annotation file is damaged: {p}")
            ann.setdefault("rev", 0)
            return ann
        img = load_upright(self.image_path(image_id))
        return {
            "image": image_id, "width": img.width, "height": img.height,
            "status": "todo", "engine": None, "model": None, "error": None,
            "lines": [], "rev": 0, "updated_at": None,
        }

    def save(self, ann: dict, expect_rev: int | None = None) -> dict:
        """Save a page. With expect_rev, refuse if the page changed since that revision."""
        if ann.get("status") not in STATUSES:
            raise ValueError(f"bad status {ann.get('status')!r}")
        self.image_path(ann["image"])  # validates the id
        with self._lock:
            p = self._ann_path(ann["image"])
            on_disk = _read_json(p).get("rev", 0) if p.exists() else 0
            if expect_rev is not None and on_disk != expect_rev:
                raise Conflict("This page was changed somewhere else since you opened it.")
            ann["rev"] = on_disk + 1
            ann["updated_at"] = datetime.now().isoformat(timespec="seconds")
            data = json.dumps(ann, ensure_ascii=False, indent=1).encode("utf-8")  # encode before touching disk
            tmp = p.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(p)
        return ann

    # ---- pages that do not belong in the dataset --------------------------
    def removed(self) -> list[dict]:
        found = []
        for p in self.images_dir.rglob("*"):
            parts = p.relative_to(self.images_dir).parts
            if (len(parts) > 1 and parts[-2] in MOVE_TO and p.suffix.lower() in IMAGE_EXTS and p.is_file()
                    and self.workdir not in p.parents):
                found.append({"id": "/".join(parts), "folder": parts[-2]})
        return sorted(found, key=lambda r: _natural_key(r["id"]))

    def move_out(self, image_id: str, folder: str, expect_rev: int | None = None) -> str:
        """Move a page to the subfolder `folder` beside it. The photo and its lines are kept."""
        if folder not in MOVE_TO:
            raise ValueError(f"pages can only be moved to {' or '.join(MOVE_TO)}")
        path = self.image_path(image_id)
        if IGNORED_FOLDERS.intersection(Path(image_id).parts[:-1]):
            raise ValueError("this page is moved out already")
        return self._relocate(image_id, path.parent / folder, self.ann_dir, self.removed_dir, expect_rev)

    def bring_back(self, image_id: str) -> str:
        path = self.image_path(image_id)
        if path.parent.name not in MOVE_TO:
            raise ValueError("this page is not moved out")
        return self._relocate(image_id, path.parent.parent, self.removed_dir, self.ann_dir)

    def _relocate(self, image_id: str, to: Path, from_anns: Path, to_anns: Path, expect_rev: int | None = None) -> str:
        with self._lock:
            path, old = self.image_path(image_id), self._ann_path(image_id, from_anns)
            ann = _read_json(old) if old.exists() else {}
            if expect_rev is not None and ann.get("rev", 0) != expect_rev:
                raise Conflict("This page was changed somewhere else since you opened it.")
            target, n = to / path.name, 1
            while target.exists():
                n += 1
                target = to / f"{path.stem} ({n}){path.suffix}"
            to.mkdir(exist_ok=True)
            path.rename(target)
            new_id = target.relative_to(self.images_dir).as_posix()
            if ann:
                try:
                    to_anns.mkdir(exist_ok=True)
                    new, ann["image"] = self._ann_path(new_id, to_anns), new_id
                    tmp = new.with_suffix(".tmp")
                    tmp.write_bytes(json.dumps(ann, ensure_ascii=False, indent=1).encode("utf-8"))
                    tmp.replace(new)
                    old.unlink()
                except OSError:
                    target.rename(path)  # never a photo without its lines
                    raise
            self.images(refresh=True)
        return new_id

    def search(self, text: str) -> list[str]:
        """Pages with a line that contains `text`."""
        want = _plain(text)
        found = []
        for i in self.images():
            p = self._ann_path(i)
            if want and p.exists() and any(want in _plain(str(l.get("text", ""))) for l in _read_json(p).get("lines", [])):
                found.append(i)
        return found

    def status_of(self, image_id: str) -> str:
        p = self._ann_path(image_id)
        if not p.exists():
            return "todo"
        status = _read_json(p).get("status")
        return status if status in STATUSES else "error"

    def summary(self) -> list[dict]:
        return [{"id": i, "status": self.status_of(i)} for i in self.images()]


def _read_json(p: Path) -> dict:
    """The file's object, or {} if it is damaged."""
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _plain(text: str) -> str:
    """For searching: no difference between small and capital letters, nor invisible spaces."""
    return " ".join(text.replace("\u200b", "").casefold().split())


def _natural_key(s: str):
    import re
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]
