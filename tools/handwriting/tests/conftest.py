"""Shared fixtures. Every test uses made-up pages in a temporary folder, a fake Claude and a fake
Hugging Face: no real annotations are touched, no plan usage is spent and nothing is uploaded."""
from __future__ import annotations

import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).parent.parent))
from fastapi.testclient import TestClient  # noqa: E402

from hw_annotator.claude_engine import AutoResult, EngineError  # noqa: E402
from hw_annotator import hub  # noqa: E402
from hw_annotator.server import create_app  # noqa: E402
from hw_annotator.store import Store  # noqa: E402

KM = "ខ្ញុំស្រឡាញ់អក្សរខ្មែរ"


def make_page(path: Path, size=(600, 400)):
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(img)
    for y in range(40, size[1] - 40, 60):
        d.line((40, y + 25, 300, y + 25), fill="navy", width=4)
    exif = Image.Exif()
    exif[0x010E] = "SECRET-EXIF"
    img.save(path, exif=exif)


class FakeClaude:
    name = "fake"

    def __init__(self):
        self.delay = 0.0
        self.fail: set[str] = set()
        self.math: set[str] = set()  # names of pages Claude calls math, if it is asked to sort
        self.during = None  # called while "Claude is reading"

    def annotate(self, path, sort=False):
        time.sleep(self.delay)
        if self.during:
            self.during(path)
        if path.name in self.fail:
            raise EngineError("plan limit reached <img src=x onerror=window.hacked=1>")
        if sort and path.name in self.math:
            return AutoResult([], "fake", "fake-1", True)
        return AutoResult([{"bbox": [40, 40, 300, 90], "text": "draft " + path.name, "uncertain": False},
                           {"bbox": [40, 100, 300, 150], "text": KM, "uncertain": True}], "fake", "fake-1")


class FakeHub:
    def __init__(self):
        self.signed_in = True
        self.role = "write"
        self.repos: dict[str, SimpleNamespace] = {}
        self.cards: dict[str, Path] = {}
        self.uploads: list[dict] = []
        self.error: Exception | None = None

    def whoami(self):
        from huggingface_hub.errors import LocalTokenNotFoundError
        if not self.signed_in:
            raise LocalTokenNotFoundError("no token")
        return {"name": "tester", "orgs": [{"name": "team"}], "auth": {"accessToken": {"token": "hf_SECRET", "role": self.role}}}

    def repo_info(self, repo_id, repo_type):
        from huggingface_hub.errors import RepositoryNotFoundError
        assert repo_type == "dataset"
        if repo_id not in self.repos:
            raise RepositoryNotFoundError("404", response=httpx.Response(404, request=httpx.Request("GET", "http://x")))
        return self.repos[repo_id]

    def add(self, repo_id, private=True, files=(), tags=()):
        self.repos[repo_id] = SimpleNamespace(
            private=private, tags=list(tags), siblings=[SimpleNamespace(rfilename=f) for f in files])

    def create_repo(self, repo_id, repo_type, private):
        if self.error:
            raise self.error
        self.add(repo_id, private, [".gitattributes"])

    def hf_hub_download(self, repo_id, filename, repo_type):
        return str(self.cards[repo_id])

    def upload_folder(self, *, repo_id, repo_type, folder_path, delete_patterns, commit_message):
        files = {p.relative_to(folder_path).as_posix(): p.read_bytes()
                 for p in Path(folder_path).rglob("*") if p.is_file()}
        self.uploads.append({"repo": repo_id, "private": self.repos[repo_id].private, "files": files,
                             "delete": delete_patterns})


def hub_error(code):
    from huggingface_hub.errors import HfHubHTTPError
    return HfHubHTTPError(f"{code} for token hf_abcDEF123",
                          response=httpx.Response(code, request=httpx.Request("POST", "http://x")))


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(hub, "ENV_FILE", tmp_path / ".env")  # never the real token file
    images = tmp_path / "images"
    for n in ("1.jpg", "2.jpg", "3.jpg", "10.jpg", "set/4.jpg", "set/5.jpg"):
        make_page(images / n)
    (images / "hashes.json").write_text("{}")
    store = Store(images, tmp_path / "work")
    claude, hf = FakeClaude(), FakeHub()

    def seed(image_id, status="auto", texts=("one", "two", "three"), uncertain=()):
        ann = store.load(image_id)
        ann.update(status=status, error=None, lines=[
            {"bbox": [40, 40 + 60 * i, 300, 90 + 60 * i], "text": t, "uncertain": i in uncertain}
            for i, t in enumerate(texts)])
        return store.save(ann)

    app = create_app(store, lambda: claude, lambda token=None: hf)
    return SimpleNamespace(tmp=tmp_path, images=images, store=store, claude=claude, hf=hf, seed=seed, app=app,
                           texts=lambda i: [l["text"] for l in store.load(i)["lines"]])


@pytest.fixture
def api(env):
    return TestClient(env.app, base_url="http://127.0.0.1:8765")


@pytest.fixture
def live(env):
    """The app on a real port, for browser tests."""
    import uvicorn
    server = uvicorn.Server(uvicorn.Config(env.app, host="127.0.0.1", port=0, log_level="error"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    while not server.started:
        time.sleep(0.02)
    env.url = f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}/"
    env.server = server
    yield env
    server.should_exit = True
    server.force_exit = True
    t.join(5)
