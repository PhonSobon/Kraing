"""Run Claude over many images (the 'automate' part)."""
from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor, as_completed

from .claude_engine import EngineError, NotSignedIn, PlanLimit
from .store import Conflict, Store

WAIT = 900        # seconds between tries while the Claude plan's limit is reached
GIVE_UP = 5       # stop a batch after this many failures in a row: something is wrong, not the pages


def annotate_one(store: Store, engine, image_id: str, force: bool = False, sort: bool = False,
                 is_open=lambda image_id: False) -> dict:
    """Draft one page. Raises Conflict if somebody saved the page while Claude was reading it, and
    PlanLimit or NotSignedIn (leaving the page as it was) if no page can be drafted now.

    With sort, a page of math, physics or chemistry is moved to math_science/ and the status "moved" is
    returned. A page with lines, or one that somebody has open, is never moved."""
    ann = store.load(image_id)
    rev = ann["rev"]
    if ann["status"] == "reviewed" and not force:
        return ann  # never overwrite human-checked work
    try:
        path = store.image_path(image_id)
        sort = sort and not ann["lines"]
        result = engine.annotate(path, sort=True) if sort else engine.annotate(path)
        ann.pop("note", None)
        if sort and result.math_science:
            if not is_open(image_id):
                store.move_out(image_id, "math_science", expect_rev=rev)
                return {**ann, "status": "moved", "error": None}
            result.lines = []
            ann["note"] = "Claude thinks this page is math, physics or chemistry."
        if not result.lines and ann["lines"]:
            raise EngineError("Claude found no handwriting, so the lines you have were kept")
        # printed pages and pictures have nothing to review
        ann.update(lines=result.lines, status="auto" if result.lines else "skipped",
                   engine=result.engine, model=result.model, error=None)
    except (PlanLimit, NotSignedIn, Conflict, FileNotFoundError):
        raise
    except Exception as e:  # one unreadable photo must not stop a batch
        # keep existing lines and their status: a failed redraft is no reason to lose reviewed work
        ann.update(status=ann["status"] if ann["lines"] else "error", error=str(e) or type(e).__name__)
    return store.save(ann, expect_rev=rev)


def annotate_batch(store: Store, engine, statuses=("todo", "error"), limit: int | None = None,
                   workers: int = 1, log=print, stop=None, on_wait=lambda message: None, wait: float = WAIT,
                   sort: bool = False, is_open=lambda image_id: False) -> dict:
    """Draft many pages. When the Claude plan's limit is reached it waits and goes on by itself;
    on_wait gets the reason, and None when drafting goes on."""
    todo = [i for i in store.images() if store.status_of(i) in statuses]
    if limit:
        todo = todo[:limit]
    counts = {"auto": 0, "error": 0}
    stop, halt = stop or threading.Event(), threading.Event()
    failures, lock = [], threading.Lock()  # messages of the failures in a row
    log(f"Annotating {len(todo)} images with {engine.name} ({workers} worker(s))")

    def one(image_id: str) -> tuple[str, str]:
        while not (stop.is_set() or halt.is_set()):
            try:
                ann = annotate_one(store, engine, image_id, sort=sort, is_open=is_open)
            except PlanLimit as e:
                on_wait(str(e))
                stop.wait(wait)
                continue
            except NotSignedIn as e:
                halt.set()
                return "stopped", str(e)
            except Conflict:
                return "kept", "you edited this page meanwhile, so your version was kept"
            except FileNotFoundError:
                return "kept", "you moved this page out meanwhile"
            except Exception as e:  # the photo itself cannot be opened
                return "error", str(e) or type(e).__name__
            on_wait(None)
            with lock:
                if not ann["error"]:
                    failures.clear()
                else:
                    failures.append(ann["error"])
                    if len(failures) >= GIVE_UP:
                        halt.set()
            if ann["error"]:
                return "error", ann["error"]
            if ann["status"] == "moved":
                return "moved", "math, physics or chemistry"
            return ann["status"], f"{len(ann['lines'])} lines"
        return "stopped", ""

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(one, i): i for i in todo}
        for n, fut in enumerate(as_completed(futures), 1):
            status, msg = fut.result()
            counts[status] = counts.get(status, 0) + 1
            if status != "stopped":
                log(f"[{n}/{len(todo)}] {futures[fut]}: {status} - {msg}")
            elif msg:
                log(f"Drafting stopped: {msg}")
    if len(failures) >= GIVE_UP:
        log(f"Drafting stopped after {len(failures)} failures in a row. The last one: {failures[-1]}")
    on_wait(None)
    return counts
