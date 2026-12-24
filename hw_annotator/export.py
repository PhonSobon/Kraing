"""Export annotations into training-ready formats.

<out>/pages.jsonl              one row per page: boxes + text (detection + recognition)
<out>/lines/images/*.png       cropped line images
<out>/lines/labels.jsonl       {"file_name", "text", "split", "source"} - same format as HW_Test_300
<out>/paddle_det/Label.txt     PaddleOCR detection labels (image \t JSON list of points)
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from .cropping import cut_lines
from .imaging import load_upright
from .store import Store


def _split(key: str, val_ratio: float, test_ratio: float) -> str:
    h = int(hashlib.md5(key.encode("utf-8")).hexdigest(), 16) % 10_000 / 10_000
    if h < test_ratio:
        return "test"
    if h < test_ratio + val_ratio:
        return "val"
    return "train"


def export(store: Store, out: Path, include_auto: bool = False, val_ratio: float = 0.1,
           test_ratio: float = 0.1, pad: int = 4, source: str = "MPTC/khmer-handwriting") -> dict:
    wanted = {"reviewed", "auto"} if include_auto else {"reviewed"}
    out.mkdir(parents=True, exist_ok=True)
    crops_dir = out / "lines" / "images"
    crops_dir.mkdir(parents=True, exist_ok=True)
    (out / "paddle_det").mkdir(exist_ok=True)

    for old in crops_dir.glob("*_l[0-9][0-9][0-9]*.png"):
        old.unlink()  # crops from the previous export, whose lines may since have changed

    pages = lines_n = 0
    used: set[str] = set()
    with open(out / "pages.jsonl", "w", encoding="utf-8") as fp, \
         open(out / "lines" / "labels.jsonl", "w", encoding="utf-8") as fl, \
         open(out / "paddle_det" / "Label.txt", "w", encoding="utf-8") as fd:
        for image_id in store.images():
            if store.status_of(image_id) not in wanted:
                continue
            ann = store.load(image_id)
            lines = [l for l in ann["lines"] if l["text"].strip()]
            if not lines:
                continue
            split = _split(image_id, val_ratio, test_ratio)  # split by page: no leakage
            pages += 1
            fp.write(json.dumps({
                "file_name": image_id, "width": ann["width"], "height": ann["height"],
                "split": split, "text": "\n".join(l["text"] for l in lines),
                "lines": [{"bbox": l["bbox"], "text": l["text"]} for l in lines],
            }, ensure_ascii=False) + "\n")

            fd.write(image_id + "\t" + json.dumps([
                {"transcription": l["text"], "points": [[l["bbox"][0], l["bbox"][1]], [l["bbox"][2], l["bbox"][1]],
                                                        [l["bbox"][2], l["bbox"][3]], [l["bbox"][0], l["bbox"][3]]]}
                for l in lines
            ], ensure_ascii=False) + "\n")

            img = load_upright(store.image_path(image_id))
            stem = image_id.rsplit(".", 1)[0].replace("/", "__")
            if stem.lower() in used:  # 1.jpg and 1.png must not overwrite each other's crops
                stem += "_" + hashlib.sha256(image_id.encode("utf-8")).hexdigest()[:8]
            used.add(stem.lower())
            # every line of the page takes part in the cut, also lines without text
            crops = [c for c, l in zip(cut_lines(img, ann["lines"], pad), ann["lines"]) if l["text"].strip()]
            for n, (l, crop) in enumerate(zip(lines, crops), 1):
                if crop is None:
                    continue
                name = f"{stem}_l{n:03d}.png"
                crop.save(crops_dir / name)
                fl.write(json.dumps({"file_name": f"images/{name}", "text": l["text"],
                                     "split": split, "source": source}, ensure_ascii=False) + "\n")
                lines_n += 1
    return {"pages": pages, "lines": lines_n, "out": str(out)}
