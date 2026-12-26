"""Local web app for reviewing and correcting Claude's annotations.

The app listens on 127.0.0.1 only, and whoever opens it there is the owner. A web page you visit
could still try to reach it through your browser, so every request must come from the app's own address.
Reviewers can come in through Cloudflare (see access.py): they are signed in and may only review.
"""
from __future__ import annotations

import base64
import io
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from starlette.concurrency import run_in_threadpool

from . import hub
from .access import HEADER, Access, NotAllowed, reviewer_may
from .autoannotate import annotate_batch, annotate_one
from .claude_engine import NotSignedIn, PlanLimit
from .cropping import LineCutter
from .export import export
from .imaging import load_upright
from .mcp import Mcp
from .platform import PREFIX, Platform, PlatformDown
from .store import STATUSES, Conflict, Store
from .uploads import KEEP_FREE, MAX_UPLOAD, Uploader

STATIC = Path(__file__).parent / "static"
HOST_RE = re.compile(r"[A-Za-z0-9.-]+(:\d{1,5})?")
LOCAL_NAMES = {"127.0.0.1", "localhost"}
OWNER = "owner"
HERE = 90           # seconds after which somebody who went silent is no longer on a page
MAX_BODY = 2_000_000
MAX_LINES = 1000
MAX_TEXT = 5000
MAX_MARKS = 500     # brush strokes per line
MAX_POINTS = 5000   # points per brush stroke
MAX_BRUSH = 1000    # radius in pixels
HEADERS = {
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; "
                               "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
}


def _platform_refusal(request: Request, platform: Platform) -> tuple[int, str] | None:
    """The same as _refusal, inside Kraing: only people who are signed in there may enter, from any address."""
    try:
        user = platform.user(request.headers.get("cookie", ""))
    except PlatformDown:
        return 503, "Kraing is not answering. Check that all its parts are running"
    if user is None:
        return 401, "Please sign in"
    request.state.user, request.state.owner = user["name"], user["manage"]
    request.state.draft = user["draft"]
    if not user["manage"] and not reviewer_may(request.method, request.scope["path"]):
        return 403, "Your role cannot do this"
    if not user["draft"] and request.scope["path"].startswith("/api/auto"):  # it uses the Claude plan of this computer
        return 403, "Only the administrator can run drafts here. Connect your own AI instead"
    # A page of another website cannot set x-forwarded-host, nor leave out its own Origin
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
    origin = request.headers.get("origin")
    if origin is not None and urlsplit(origin).netloc != host:
        return 403, "Requests from other websites are not allowed"
    return _bad_shape(request)


def _bad_shape(request: Request) -> tuple[int, str] | None:
    if request.scope["path"].startswith("/api/") and request.headers.get("sec-fetch-site") in ("cross-site", "same-site"):
        return 403, "Requests from other websites are not allowed"
    if request.method in ("POST", "PUT"):
        length = request.headers.get("content-length", "0")
        limit = MAX_UPLOAD if request.scope["path"] == "/api/upload" else MAX_BODY
        if "transfer-encoding" in request.headers or not length.isdigit() or int(length) > limit:
            return 413, "The request is too large"
    return None


def _refusal(request: Request, access: Access | None = None) -> tuple[int, str] | None:
    """Why this request must not be served, or None. Also sets who is asking: request.state.user and .owner."""
    host = request.headers.get("host", "")
    name = urlsplit("//" + host).hostname
    # Cloudflare adds cf- headers: a request with them is from outside, whatever Host it names
    outside = any(h.startswith(("cf-", "x-forwarded-")) or h == "forwarded" for h in request.headers)
    scheme = "http"
    if name in LOCAL_NAMES and not outside:
        request.state.user, request.state.owner = OWNER, True
    elif access and name == access.host:
        try:
            request.state.user, request.state.owner = access.email(request.headers.get(HEADER)), False
        except NotAllowed as e:
            print(f"Refused a visitor: {e}", flush=True)
            return 403, "Your sign-in could not be checked. Open the link again and sign in."
        scheme = "https"
        if not reviewer_may(request.method, request.scope["path"]):
            return 403, "Only the owner of this app can do this"
    else:
        return 403, "Open the app at http://127.0.0.1"  # stops DNS rebinding
    origin = request.headers.get("origin")
    if origin is not None and origin != f"{scheme}://{host}":
        return 403, "Requests from other websites are not allowed"
    return _bad_shape(request)


def clean_marks(raw, n: int, width: int, height: int) -> list[dict]:
    """Check the reviewer's brush strokes on line n."""
    bad = ValueError(f"the ink changes of line {n} are not valid")
    if not isinstance(raw, list) or len(raw) > MAX_MARKS:
        raise bad
    out = []
    for m in raw:
        try:
            r, points = int(m["r"]), [(int(x), int(y)) for x, y in m["points"]]
            erase = m["erase"]
        except (KeyError, TypeError, ValueError, OverflowError):
            raise bad
        if not isinstance(erase, bool) or not 1 <= r <= MAX_BRUSH or not 1 <= len(points) <= MAX_POINTS:
            raise bad
        out.append({"erase": erase, "r": r,
                    "points": [[min(max(x, 0), width), min(max(y, 0), height)] for x, y in points]})
    return out


def clean_lines(raw, width: int, height: int) -> list[dict]:
    """Check lines sent by the browser: whole boxes inside the page, one line of valid text each."""
    if not isinstance(raw, list) or len(raw) > MAX_LINES:
        raise ValueError(f"lines must be a list of at most {MAX_LINES}")
    out = []
    for n, l in enumerate(raw, 1):
        try:
            x1, y1, x2, y2 = (int(v) for v in l["bbox"])
            text = l.get("text", "")
        except (KeyError, TypeError, ValueError, OverflowError, AttributeError):
            raise ValueError(f"line {n} needs bbox [x1, y1, x2, y2] and text")
        if not isinstance(text, str) or len(text) > MAX_TEXT:
            raise ValueError(f"the text of line {n} must be at most {MAX_TEXT} characters")
        try:
            text.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError(f"the text of line {n} is not valid Unicode")
        x1, x2 = sorted((min(max(x1, 0), width), min(max(x2, 0), width)))
        y1, y2 = sorted((min(max(y1, 0), height), min(max(y2, 0), height)))
        if x2 - x1 < 2 or y2 - y1 < 2:
            raise ValueError(f"the box of line {n} is empty or outside the page")
        out.append({"bbox": [x1, y1, x2, y2], "text": " ".join(text.splitlines()),
                    "uncertain": bool(l.get("uncertain", False)), "plain": bool(l.get("plain", False))})
        marks = clean_marks(l.get("marks") or [], n, width, height)
        if marks:
            out[-1]["marks"] = marks
    return out


def _name(user: str) -> str:
    """How other people see a user: never the whole email."""
    return user.split("@")[0]


def _around(a: list[int], b: list[int]) -> list[int]:
    return [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]


def create_app(store: Store, engine_factory, hf_api_factory=hub.default_api,
               access: Access | None = None, platform: Platform | None = None) -> FastAPI:
    app = FastAPI(title="Khmer Handwriting Annotator", docs_url=None, redoc_url=None, openapi_url=None)
    state = {"engine": None, "job": {"running": False, "stopping": False, "waiting": None, "started": 0,
                                     "log": [], "counts": {}}}
    stop = threading.Event()
    job_lock = threading.Lock()
    cut_lock = threading.Lock()
    last_cut = {"key": None, "cutter": None}  # brushing over ink asks for the same page again and again
    here: dict[str, tuple[str, float]] = {}  # user: the page they have open, and when they last said so
    upload_lock = threading.Lock()
    upload = {"pages": 0}  # images added so far from the file that is being uploaded
    output_lock = threading.Lock()  # export and push write files: one at a time

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if platform and request.scope["path"] == "/mcp":  # no cookie: an app shows its own token there
            response = await call_next(request)
            response.headers.update({**HEADERS, "Cache-Control": "no-store"})
            return response
        if platform:
            bad = await run_in_threadpool(_platform_refusal, request, platform)
            if bad and bad[0] == 401 and request.scope["path"] == "/":
                return RedirectResponse("/login", 303)
        else:
            bad = await run_in_threadpool(_refusal, request, access)
        response = JSONResponse({"detail": bad[1]}, bad[0]) if bad else await call_next(request)
        if response.status_code == 422 and not request.state.owner:  # the details can name folders
            response = JSONResponse({"detail": "This page cannot be opened. Please tell the owner."}, 422)
        response.headers.update(HEADERS)
        if platform:  # the page needs <base> to find its files below /handwriting/
            response.headers["Content-Security-Policy"] = HEADERS["Content-Security-Policy"].replace(
                "base-uri 'none'", "base-uri 'self'")
        if not request.url.path.startswith("/static/fonts/"):
            # photos and text are for the person who asked: neither Cloudflare nor the browser keeps a copy
            private = platform and not request.scope["path"].startswith("/static/")
            response.headers["Cache-Control"] = "private, no-store" if private else "no-cache"
        return response

    @app.exception_handler(Conflict)
    async def conflict(_, e: Conflict):
        return JSONResponse({"detail": str(e)}, 409)

    def engine():
        if state["engine"] is None:
            state["engine"] = engine_factory()
        return state["engine"]

    def check(image_id: str) -> Path:
        try:
            return store.image_path(image_id)
        except FileNotFoundError:
            raise HTTPException(404, "This page is not in the images folder")

    def load(image_id: str) -> dict:
        check(image_id)
        try:
            return store.load(image_id)
        except Exception as e:  # damaged photo or damaged annotation file
            raise HTTPException(422, f"This page cannot be opened: {e}")

    def open_elsewhere(image_id: str, user: str | None = None) -> bool:
        """Whether somebody (other than user) has this page open now."""
        return any(page == image_id and u != user and time.time() - at < HERE
                   for u, (page, at) in list(here.items()))

    def relocate(move):
        try:
            return {"id": move()}
        except FileNotFoundError:
            raise HTTPException(404, "This page is not in the images folder")
        except ValueError as e:
            raise HTTPException(400, str(e))
        except OSError:  # Windows does not move a file another program is reading
            raise HTTPException(409, "Another program is using this photo. Try again in a moment")

    def shown(page: dict) -> dict:
        return {**page, "reviewed_by": _name(page["reviewed_by"])} if page.get("reviewed_by") else page

    def cutter_for(image_id: str, lines: list[dict]) -> LineCutter:
        path, boxes = store.image_path(image_id), [l["bbox"] for l in lines]
        key = (image_id, path.stat().st_mtime_ns, str(boxes))
        with cut_lock:
            if last_cut["key"] != key:
                last_cut.update(key=None, cutter=LineCutter(load_upright(path), boxes))
                last_cut["key"] = key
            return last_cut["cutter"]

    @app.get("/")
    def index():
        if platform:
            page = (STATIC / "index.html").read_text(encoding="utf-8")
            page = page.replace("<head>", f'<head>\n<base href="{PREFIX}/">', 1).replace("<body>", '<body class="in-kraing">', 1)
            for name in ("app.js", "style.css"):  # Cloudflare lets browsers keep these for hours: a new version, a new address
                page = page.replace(f'static/{name}"', f'static/{name}?v={int((STATIC / name).stat().st_mtime)}"')
            return HTMLResponse(page)
        return FileResponse(STATIC / "index.html")

    @app.get("/api/me")
    def me(request: Request):
        user = request.state.user
        return {"owner": request.state.owner, "draft": getattr(request.state, "draft", request.state.owner), "name": _name(user)}

    @app.post("/api/here")
    def i_am_here(request: Request, body: dict = Body(...)):
        """Say which page you have open. Tells who else is on it, and which pages others have open."""
        user, image_id, now = request.state.user, body.get("image"), time.time()
        if image_id is not None:
            check(str(image_id))
            here[user] = (image_id, now)
        others = [(u, page) for u, (page, at) in list(here.items()) if u != user and now - at < HERE]
        return {"others": sorted(_name(u) for u, page in others if page == image_id),
                "busy": sorted({page for _, page in others})}

    @app.get("/api/images")
    def images(refresh: bool = False):
        if refresh:
            store.images(refresh=True)
        items = store.summary()
        counts = {s: 0 for s in STATUSES}
        for it in items:
            counts[it["status"]] += 1
        return {"items": items, "counts": counts}

    @app.get("/api/search")
    def search(q: str = Query(max_length=200)):
        return {"ids": store.search(q)}

    @app.get("/api/removed")
    def removed():
        return {"items": store.removed()}

    @app.get("/api/thumb/{image_id:path}")
    def thumb(image_id: str):
        path, buf = check(image_id), io.BytesIO()
        try:
            with Image.open(path) as img:
                img.draft("RGB", (480, 480))
                img = ImageOps.exif_transpose(img).convert("RGB")
                img.thumbnail((240, 240))
                img.save(buf, "JPEG", quality=80)
        except Exception as e:
            raise HTTPException(422, f"This page cannot be opened: {e}")
        return Response(buf.getvalue(), media_type="image/jpeg")

    @app.post("/api/move-out/{image_id:path}")
    def move_out(request: Request, image_id: str, body: dict = Body(...)):
        if open_elsewhere(image_id, request.state.user):
            raise HTTPException(409, "Somebody else has this page open. Try again when they are finished")
        return relocate(lambda: store.move_out(image_id, str(body.get("folder"))))

    @app.post("/api/bring-back/{image_id:path}")
    def bring_back(image_id: str):
        return relocate(lambda: store.bring_back(image_id))

    @app.post("/api/upload")
    async def upload_file(request: Request, name: str = Query(min_length=1, max_length=500)):
        """Add one image, PDF or ZIP to the images folder. The file is the request body."""
        if not upload_lock.acquire(blocking=False):
            raise HTTPException(409, "Another upload is still running. Wait until it is finished")
        try:
            upload["pages"] = 0
            size = int(request.headers.get("content-length", "0"))
            if not size:
                raise HTTPException(400, f"{name}: the file is empty")
            if shutil.disk_usage(store.workdir).free < size + KEEP_FREE:
                raise HTTPException(507, "There is not enough free space on the disk for this file")
            with tempfile.TemporaryDirectory(dir=store.workdir, prefix="upload_") as tmp:
                path = Path(tmp) / "upload"
                with path.open("wb") as f:
                    async for chunk in request.stream():
                        f.write(chunk)

                def work():
                    try:
                        return Uploader(store.images_dir, store.workdir,
                                        lambda pages: upload.update(pages=pages)).add(path, name)
                    finally:
                        store.images(refresh=True)
                return await run_in_threadpool(work)
        finally:
            upload_lock.release()

    @app.get("/api/upload")
    def upload_status():
        return upload

    @app.get("/api/file/{image_id:path}")
    def image_file(image_id: str):
        path = check(image_id)
        if path.suffix.lower() in (".tif", ".tiff"):  # browsers cannot show TIFF
            buf = io.BytesIO()
            try:
                load_upright(path).save(buf, "PNG")
            except Exception as e:
                raise HTTPException(422, f"This page cannot be opened: {e}")
            return Response(buf.getvalue(), media_type="image/png")
        return FileResponse(path)

    @app.get("/api/annotation/{image_id:path}")
    def get_annotation(image_id: str):
        return shown(load(image_id))

    @app.put("/api/annotation/{image_id:path}")
    def put_annotation(request: Request, image_id: str, ann: dict = Body(...)):
        current = load(image_id)
        status, rev = ann.get("status", current["status"]), ann.get("rev")
        if status not in STATUSES:
            raise HTTPException(400, "unknown page status")
        if rev is not None and not isinstance(rev, int):
            raise HTTPException(400, "rev must be a number")
        try:
            lines = clean_lines(ann.get("lines", []), current["width"], current["height"])
        except ValueError as e:
            raise HTTPException(400, str(e))
        current.update(lines=lines, status=status, error=None)
        current.pop("reviewed_by", None)
        current.pop("note", None)
        if status == "reviewed":
            current["reviewed_by"] = request.state.user
        return shown(store.save(current, expect_rev=rev))

    @app.post("/api/crops/{image_id:path}")
    def crops(image_id: str, body: dict = Body(...)):
        """The line images exactly as export and push would write them, for lines not saved yet.
        Also where each image lies on the page, and the area ink can be brought back from."""
        page = load(image_id)
        try:
            lines = clean_lines(body.get("lines"), page["width"], page["height"])
        except ValueError as e:
            raise HTTPException(400, str(e))
        out, places, views = [], [], []
        cutter = cutter_for(image_id, lines)
        for i, l in enumerate(lines):
            crop, place = cutter.cut(i, plain=l["plain"], marks=l.get("marks", ()))
            places.append(place)
            views.append(place if l["plain"] else _around(place, cutter.view(i)))
            crop.thumbnail((1600, 1600))
            buf = io.BytesIO()
            crop.save(buf, "JPEG", quality=88)
            out.append("data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode())
        return {"crops": out, "places": places, "views": views}

    @app.post("/api/auto/{image_id:path}")
    def auto_one(image_id: str):
        load(image_id)
        try:
            eng = engine()
        except Exception as e:
            raise HTTPException(503, str(e))
        try:
            return annotate_one(store, eng, image_id, force=True)
        except FileNotFoundError:
            raise HTTPException(404, "This page was moved out while Claude was reading it")
        except (PlanLimit, NotSignedIn) as e:
            raise HTTPException(503, str(e))

    @app.post("/api/auto-batch")
    def auto_batch(limit: int = Query(20, ge=1, le=500), every: bool = False, sort: bool = True,
                   workers: int = Query(1, ge=1, le=8)):
        job = state["job"]
        with job_lock:
            if job["running"]:
                raise HTTPException(409, "A run is already going")
            stop.clear()
            job.update(running=True, stopping=False, waiting=None, started=time.time(), log=[], counts={})

        def run():
            try:
                job["counts"] = annotate_batch(store, engine(), limit=None if every else limit, workers=workers,
                                               log=lambda m: job["log"].append(m), stop=stop,
                                               on_wait=lambda m: job.update(waiting=m), sort=sort,
                                               is_open=open_elsewhere)
            except Exception as e:  # report, don't crash the server
                job["log"].append(f"Drafting stopped: {e}")
                job["counts"] = {"error": 1}
            finally:
                job["running"] = False

        threading.Thread(target=run, daemon=True).start()
        return {"started": True}

    @app.post("/api/auto-stop")
    def auto_stop():
        stop.set()
        state["job"]["stopping"] = True
        return {"stopping": True}

    @app.get("/api/job")
    def job_status():
        job = state["job"]
        return {**job, "log": job["log"][-30:], "seconds": time.time() - job["started"]}

    @app.post("/api/export")
    def do_export(include_auto: bool = False):
        with output_lock:
            return export(store, store.workdir / "export", include_auto=include_auto)

    @app.get("/api/hub")
    def hub_status():
        try:
            who = hub.status(hf_api_factory())
        except (hub.HubError, ImportError) as e:
            who = {"signed_in": False, "reason": str(e)}
        return {**who, "ready": hub.ready(store)}

    @app.post("/api/hub/token")
    def hub_token(body: dict = Body(...)):
        try:
            return hub.save_token(str(body.get("token", "")), hf_api_factory)
        except hub.HubError as e:
            raise HTTPException(400, str(e))

    @app.post("/api/hub/check")
    def hub_check(body: dict = Body(...)):
        """Build what a push would upload and read it back, without uploading anything."""
        if not output_lock.acquire(blocking=False):
            raise HTTPException(409, "An export or push is already running")
        try:
            return hub.prepare(store, str(body.get("repo_id", "")))
        except hub.HubError as e:
            raise HTTPException(400, str(e))
        finally:
            output_lock.release()

    @app.post("/api/hub/push")
    def hub_push(body: dict = Body(...)):
        if not output_lock.acquire(blocking=False):
            raise HTTPException(409, "An export or push is already running")
        try:
            # Private unless the browser says exactly `"private": false`.
            return hub.push(store, str(body.get("repo_id", "")), private=body.get("private") is not False,
                            confirm_public=body.get("confirm_public") is True, api=hf_api_factory())
        except hub.HubError as e:
            raise HTTPException(400, str(e))
        finally:
            output_lock.release()

    if platform:
        mcp = Mcp(store, clean_lines, open_elsewhere)

        @app.api_route("/mcp", methods=["GET", "POST", "DELETE"])
        async def own_ai(request: Request):
            try:
                who = await run_in_threadpool(platform.app, request.headers.get("authorization", ""))
            except PlatformDown:
                return JSONResponse({"error": "Kraing is not answering"}, 503)
            if not who:                                     # tells the app where the person can sign in
                host = (request.headers.get("x-forwarded-host") or request.headers.get("host", "")).split(",")[0].strip()
                proto = "https" if request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https" else "http"
                if not HOST_RE.fullmatch(host):
                    return JSONResponse({"error": "This address is not valid"}, 400)
                return JSONResponse({"error": "Sign in to Kraing first"}, 401, {"WWW-Authenticate":
                    f'Bearer resource_metadata="{proto}://{host}/.well-known/oauth-protected-resource/mcp", scope="handwriting"'})
            if request.method != "POST":                    # no sessions and no stream
                return Response(status_code=405, headers={"Allow": "POST"})
            body = b""
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_BODY:
                    return JSONResponse({"error": "The message is too large"}, 413)
            answer = await run_in_threadpool(mcp.answer, body, who)
            return Response(status_code=202) if answer is None else JSONResponse(answer)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app
