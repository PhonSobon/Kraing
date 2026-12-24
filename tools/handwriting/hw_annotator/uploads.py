"""Add uploaded files to the images folder: images as they are, PDFs as one image per page, and ZIPs unpacked.

Everything goes to <images>/uploads/. Names inside a ZIP are never used as paths, an image must really open,
and the size after unpacking is limited, so a damaged or hostile file cannot write elsewhere or fill the disk.
"""
from __future__ import annotations

import hashlib
import re
import shutil
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from PIL import Image

from .imaging import IMAGE_EXTS
from .store import IGNORED_FOLDERS, _natural_key

FOLDER = "uploads"
MAX_UPLOAD = 1_000_000_000     # one uploaded file; the web app passes on no more than 1 GB
MAX_UNPACKED = 6_000_000_000   # everything inside one ZIP
MAX_PAGES = 5000               # images from one uploaded file
MAX_PIXELS = 120_000_000       # one image
KEEP_FREE = 1_000_000_000      # always left on the disk
PDF_DPI = 300
PDF_EDGE = 3500                # longest side of a PDF page in pixels: more than Claude sees
FORMATS = {"JPEG": ".jpg", "MPO": ".jpg", "PNG": ".png", "WEBP": ".webp", "BMP": ".bmp", "TIFF": ".tif"}
RESERVED = re.compile(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", re.I)  # names Windows does not allow


class UploadError(ValueError):
    """A file that cannot be added. The message is for the user."""


class Full(UploadError):
    """A limit was reached: stop, and keep what was added so far."""


def clean_name(name: str) -> str:
    """A safe file or folder name without its extension. Khmer letters are kept."""
    stem = re.sub(r"\.\w{1,5}$", "", re.split(r"[/\\]", name)[-1])
    stem = re.sub(r'[<>:"|?*\x00-\x1f\x7f\ud800-\udfff]', "_", stem)[:40].strip(". ")
    if not stem or RESERVED.fullmatch(stem) or stem.lower() in IGNORED_FOLDERS:
        stem = f"upload_{stem}".rstrip("_")
    return stem


class Uploader:
    """Adds the images of one uploaded file. `added` and the notes say what happened."""

    def __init__(self, images_dir: Path, workdir: Path, progress=lambda pages: None):
        self.root = images_dir
        self.workdir = workdir
        self.progress = progress
        self.added: list[str] = []
        self.duplicates = 0
        self.problems: list[str] = []
        self._folder: Path | None = None
        self._unpacked = 0
        self._sizes: dict[int, list[Path]] = {}
        # also the photos that were sorted out, so that they do not come back
        for p in images_dir.rglob("*"):
            if p.suffix.lower() in IMAGE_EXTS and p.is_file():
                self._sizes.setdefault(p.stat().st_size, []).append(p)

    def add(self, path: Path, name: str) -> dict:
        ext = PurePosixPath(name).suffix.lower()
        with tempfile.TemporaryDirectory(dir=self.workdir, prefix="upload_") as tmp:
            try:
                self._add(path, name, Path(tmp), group=clean_name(name) if ext in (".pdf", ".zip") else None)
            except UploadError as e:
                self.problems.append(str(e))
        return {"added": self.added, "duplicates": self.duplicates, "problems": self.problems}

    def _add(self, path: Path, name: str, tmp: Path, group: str | None, prefix: str = "", depth: int = 0):
        ext = PurePosixPath(name).suffix.lower()
        shown = re.split(r"[/\\]", name)[-1]
        if ext == ".zip":
            if depth > 1:
                raise UploadError(f"{shown}: too many ZIP files inside each other")
            self._zip(path, shown, tmp, group, depth)
        elif ext == ".pdf":
            self._pdf(path, shown, tmp, group, prefix)
        elif ext in IMAGE_EXTS:
            self._image(path, shown, tmp, group)
        elif ext in (".heic", ".heif"):
            raise UploadError(f"{shown}: iPhone HEIC photos cannot be read. Save them as JPG first")
        else:
            raise UploadError(f"{shown}: only images (JPG, PNG, WEBP, BMP, TIFF), PDF and ZIP can be added")

    # ---- kinds of files ---------------------------------------------------
    def _image(self, path: Path, shown: str, tmp: Path, group: str | None):
        try:
            with Image.open(path, formats=["JPEG", "PNG", "WEBP", "BMP", "TIFF"]) as img:
                fmt, frames = img.format, getattr(img, "n_frames", 1)
                if img.width * img.height > MAX_PIXELS:
                    raise UploadError(f"{shown}: the image is too large")
                if fmt == "TIFF" and frames > 1:  # a scan of several pages
                    for n in range(frames):
                        img.seek(n)
                        if img.width * img.height > MAX_PIXELS:
                            raise UploadError(f"{shown}: page {n + 1} is too large")
                        out = tmp / "frame.png"
                        img.convert("RGB").save(out)
                        self._keep(out, f"{clean_name(shown)}_page_{n + 1:03}", ".png", group)
                    return
                img.draft("RGB", (1000, 1000))  # reads the whole file, but needs little memory
                img.load()
        except UploadError:
            raise
        except Exception:
            raise UploadError(f"{shown}: the image is damaged or not an image")
        self._keep(path, clean_name(shown), FORMATS[fmt], group)

    def _pdf(self, path: Path, shown: str, tmp: Path, group: str, prefix: str):
        import pypdfium2 as pdfium
        try:
            pdf = pdfium.PdfDocument(path)
        except pdfium.PdfiumError as e:
            locked = "password" in str(e).lower()
            raise UploadError(f"{shown}: " + ("the PDF needs a password. Save a copy without it first" if locked
                                               else "the PDF is damaged"))
        try:
            pdf.init_forms()
            for n in range(len(pdf)):
                try:
                    page = pdf[n]
                    scale = min(PDF_DPI / 72, PDF_EDGE / max(page.get_size()))
                    out = tmp / "page.jpg"
                    page.render(scale=scale).to_pil().convert("RGB").save(out, "JPEG", quality=95)
                    page.close()
                except Exception:
                    self.problems.append(f"{shown}: page {n + 1} cannot be read")
                    continue
                self._keep(out, f"{prefix}page_{n + 1:03}", ".jpg", group)
        finally:
            pdf.close()

    def _zip(self, path: Path, shown: str, tmp: Path, group: str, depth: int):
        try:
            archive = zipfile.ZipFile(path)
        except (zipfile.BadZipFile, OSError, ValueError):
            raise UploadError(f"{shown}: the ZIP is damaged")
        other = left_out = 0
        with archive:
            entries = sorted(((_entry_name(i), i) for i in archive.infolist() if not i.is_dir()),
                             key=lambda e: _natural_key(e[0]))
            for name, info in entries:
                parts = name.replace("\\", "/").split("/")
                ext = PurePosixPath(parts[-1]).suffix.lower()
                if "__MACOSX" in parts or parts[-1].startswith("."):
                    continue
                if IGNORED_FOLDERS.intersection(parts[:-1]):
                    left_out += 1
                    continue
                if ext not in IMAGE_EXTS | {".pdf", ".zip", ".heic", ".heif"}:
                    other += 1
                    continue
                if info.flag_bits & 1:
                    raise UploadError(f"{shown}: the ZIP needs a password. Make one without it first")
                with tempfile.TemporaryDirectory(dir=tmp) as inner:
                    copy = Path(inner) / ("file" + ext)
                    try:
                        self._unpack(archive, info, copy)
                        self._add(copy, parts[-1], Path(inner), group, f"{clean_name(parts[-1])}_", depth + 1)
                    except Full:
                        raise
                    except UploadError as e:
                        self.problems.append(str(e))
                    except Exception:  # a damaged entry, or a compression Python does not know
                        self.problems.append(f"{parts[-1]}: cannot be unpacked")
        if other:
            self.problems.append(f"{shown}: {other} file(s) that are not images, PDF or ZIP were left out")
        if left_out:
            self.problems.append(f"{shown}: {left_out} file(s) in {', '.join(sorted(IGNORED_FOLDERS))} were left out")

    def _unpack(self, archive: zipfile.ZipFile, info: zipfile.ZipInfo, to: Path):
        # count what really comes out: the sizes written in a ZIP can be false
        with archive.open(info) as src, to.open("wb") as dst:
            while chunk := src.read(1 << 20):
                self._unpacked += len(chunk)
                if self._unpacked > MAX_UNPACKED:
                    raise Full("The ZIP is too large when unpacked. Split it into smaller ZIP files")
                if self._unpacked % (64 << 20) < len(chunk):
                    self._check_disk(self.workdir)
                dst.write(chunk)

    # ---- saving -------------------------------------------------------------
    def _check_disk(self, folder: Path):
        if shutil.disk_usage(folder).free < KEEP_FREE:
            raise Full("The disk is almost full. Free some space, then upload the rest")

    def _keep(self, path: Path, stem: str, ext: str, group: str | None):
        """Copy one checked image into the images folder, unless the same file is there already."""
        size = path.stat().st_size
        same = self._sizes.get(size, [])
        if same:
            digest = _digest(path)
            if any(_digest(p) == digest for p in same):
                self.duplicates += 1
                return
        if len(self.added) >= MAX_PAGES:
            raise Full(f"Only the first {MAX_PAGES} pages were added. Split the file and upload the rest")
        self._check_disk(self.root)
        folder = self._target(group)
        target, n = folder / (stem + ext), 1
        while target.exists():
            n += 1
            target = folder / f"{stem} ({n}){ext}"
        part = target.with_name(target.name + ".part")  # the page list never sees half a file
        try:
            shutil.copyfile(path, part)
            part.replace(target)
        finally:
            part.unlink(missing_ok=True)
        self._sizes.setdefault(size, []).append(target)
        self.added.append(target.relative_to(self.root).as_posix())
        self.progress(len(self.added))

    def _target(self, group: str | None) -> Path:
        """uploads/ for single images; a new folder of its own for each PDF or ZIP."""
        if self._folder is None:
            folder = base = self.root / FOLDER
            if group:
                folder, n = base / group, 1
                while folder.exists():
                    n += 1
                    folder = base / f"{group} ({n})"
            folder.mkdir(parents=True, exist_ok=True)
            self._folder = folder
        return self._folder


def _entry_name(info: zipfile.ZipInfo) -> str:
    """Many programs write Khmer names as UTF-8 without saying so."""
    if not info.flag_bits & 0x800:
        try:
            return info.filename.encode("cp437").decode("utf-8")
        except UnicodeError:
            pass
    return info.filename


def _digest(path: Path) -> str:
    try:
        with path.open("rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:  # for example a OneDrive file that cannot be fetched now
        return ""
