"""Command line.

  python -m hw_annotator serve  --images DIR [--work DIR] [--engine claude_code|api]
  python -m hw_annotator auto   --images DIR [--work DIR] [--engine ...] [--limit N] [--workers N]
  python -m hw_annotator export --images DIR [--work DIR] [--include-auto]
  python -m hw_annotator push   --images DIR [--work DIR] --repo NAME/DATASET [--public]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .hub import setting
from .store import Store


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # Khmer text in a Windows console

    ap = argparse.ArgumentParser(prog="hw_annotator", description="Khmer handwriting annotation with Claude")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("serve", "auto", "export", "push"):
        p = sub.add_parser(name)
        p.add_argument("--images", type=Path, default=setting("IMAGES_DIR"),
                       help="folder of handwriting images, searched recursively (default: IMAGES_DIR in .env)")
        p.add_argument("--work", type=Path, default=Path("workspace"), help="where annotations and exports are kept")
        if name in ("serve", "auto"):
            p.add_argument("--engine", choices=["claude_code", "api"], default="claude_code",
                           help="claude_code = your Claude Pro/Max login (default); api = Claude API, billed per image")
            p.add_argument("--model", default=None, help="model id (api default: claude-opus-5-5)")
            p.add_argument("--effort", default="high", choices=["low", "medium", "high", "xhigh", "max"],
                           help="api engine only")
    sub.choices["serve"].add_argument("--port", type=int, default=8765)
    sub.choices["serve"].add_argument("--open", action="store_true", help="open the app in the browser")
    sub.choices["serve"].add_argument("--platform", metavar="URL",
                                      help="run inside Kraing: its API at URL says who is signed in")
    sub.choices["serve"].add_argument("--host", default="127.0.0.1",
                                      help="address to listen on, only with --platform (0.0.0.0 in Docker)")
    a_auto = sub.choices["auto"]
    a_auto.add_argument("--limit", type=int, default=None)
    a_auto.add_argument("--workers", type=int, default=None, help="parallel requests (default 1 claude_code, 4 api)")
    a_auto.add_argument("--retry-errors", action="store_true", help="also redo images that failed before")
    a_auto.add_argument("--keep-math", action="store_true",
                        help="do not move math, physics and chemistry pages to math_science/")
    sub.choices["export"].add_argument("--include-auto", action="store_true",
                                       help="also export images Claude annotated but nobody reviewed")
    a_push = sub.choices["push"]
    a_push.add_argument("--repo", required=True, help="Hugging Face dataset, for example yourname/khmer-handwriting")
    a_push.add_argument("--public", action="store_true",
                        help="anyone can see and download the lines (default: private)")
    a_push.add_argument("--check", action="store_true", help="only build the files and check them; upload nothing")
    args = ap.parse_args(argv)

    if args.cmd == "serve" and args.host != "127.0.0.1" and not args.platform:
        ap.error("--host needs --platform: without it, this address has no sign-in")
    if args.images is None:
        ap.error("say where the photos are: --images DIR, or IMAGES_DIR=DIR in the .env file")
    if not args.images.is_dir():
        ap.error(f"images folder not found: {args.images}")
    store = Store(args.images, args.work)

    if args.cmd == "export":
        from .export import export
        print(export(store, store.workdir / "export", include_auto=args.include_auto))
        return 0

    if args.cmd == "push":
        from .hub import HubError, prepare, push
        try:
            if args.check:
                r = prepare(store, args.repo)
                print(f"Good: {r['lines']} lines from {r['pages']} reviewed pages, {r['files']} Parquet file(s), "
                      f"{r['bytes'] / 1e6:.1f} MB in {r['folder']}", *r["notes"], sep="\n- ")
                return 0
            r = push(store, args.repo, private=not args.public, confirm_public=args.public)
        except HubError as e:
            print(f"Not pushed: {e}", file=sys.stderr)
            return 1
        print(f"Pushed {r['lines']} lines from {r['pages']} reviewed pages to {r['url']}")
        return 0

    from .claude_engine import make_engine

    def factory():
        return make_engine(args.engine, args.model, args.effort)

    if args.cmd == "auto":
        from .autoannotate import annotate_batch
        workers = args.workers or (4 if args.engine == "api" else 1)
        statuses = ("todo", "error") if args.retry_errors else ("todo",)
        print(annotate_batch(store, factory(), statuses=statuses, limit=args.limit, workers=workers,
                             sort=not args.keep_math))
        return 0

    import socket
    import threading
    import webbrowser

    import uvicorn
    from .access import SettingsError, from_settings
    from .server import create_app
    url = f"http://127.0.0.1:{args.port}"
    with socket.socket() as s:
        s.settimeout(1)
        if s.connect_ex(("127.0.0.1", args.port)) == 0:
            print(f"Port {args.port} is in use: the app is probably running already. Open {url}")
            if args.open:
                webbrowser.open(url)
            return 1
    if args.platform:
        from .platform import PREFIX, Platform
        print(f"Handwriting tool: images {store.images_dir}, work {store.workdir}. Open it in Kraing at {PREFIX}", flush=True)
        uvicorn.run(create_app(store, factory, platform=Platform(args.platform)), host=args.host, port=args.port,
                    log_level="warning")
        return 0
    try:
        access = from_settings()
    except SettingsError as e:
        ap.error(str(e))
    print(f"Images: {store.images_dir}\nWork:   {store.workdir}\nOpen {url}")
    print(f"Reviewers: https://{access.host} (needs the Cloudflare tunnel)" if access else "Reviewers: not shared")
    print("Keep this window open while you work. Close it to stop the app.", flush=True)
    if args.open:
        threading.Timer(2, webbrowser.open, [url]).start()
    uvicorn.run(create_app(store, factory, access=access), host="127.0.0.1", port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
