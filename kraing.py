"""Starts Kraing: the API, the handwriting tool and the web app, together in one window.

    python kraing.py            start, and open the browser
    python kraing.py --no-open

The first start makes a .env file with an administrator password, and builds the web app. Settings: .env.example.
"""
import argparse
import hashlib
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENV = ROOT / ".env"
WEB = ROOT / "frontend"
API_PORT, HAND_PORT = 5100, 5200


def read_env() -> dict:
    if not ENV.exists():
        return {}
    pairs = (l.partition("=") for l in ENV.read_text(encoding="utf-8-sig").splitlines() if not l.lstrip().startswith("#"))
    return {k.strip(): v.strip().strip("\"'") for k, _, v in pairs if k.strip()}


def new_password() -> str:
    """Follows the rules of the app: 8-12 characters with capital and small letters, a number and a sign."""
    letters = "abcdefghjkmnpqrstuvwxyz"
    body = [secrets.choice(letters) for _ in range(5)] + [secrets.choice(letters.upper()) for _ in range(3)]
    body += [secrets.choice("23456789") for _ in range(2)] + [secrets.choice("#%+=")]
    secrets.SystemRandom().shuffle(body)
    return "".join(body)


def first_env():
    if not ENV.exists():
        ENV.write_text(f"ADMIN_USERNAME=admin\nADMIN_PASSWORD={new_password()}\n", encoding="utf-8")
        print(f"Made {ENV}. Your user name is admin; the password is the line ADMIN_PASSWORD in that file.")


def set_up() -> bool:
    """Installs what is missing: at the first start, and again when a list of packages has changed."""
    lists = [ROOT / "requirements.txt", ROOT / "backend/requirements.txt", ROOT / "tools/handwriting/requirements.txt"]
    npm = Path(shutil.which("node") or "node").resolve().parent / "node_modules/npm/bin/npm-cli.js"
    npm_cmd = [shutil.which("node") or "node", str(npm)] if npm.exists() else [shutil.which("npm") or "npm"]
    for what, stamp, files, cmd, cwd in (
            ("Python packages", Path(sys.prefix) / "kraing-installed", lists,
             [sys.executable, "-m", "pip", "install", "-q", "-r", str(lists[0])], ROOT),
            ("web packages", WEB / "node_modules/.kraing-installed", [WEB / "package-lock.json"],
             [*npm_cmd, "ci", "--no-audit", "--no-fund"], WEB)):
        want = hashlib.sha256(b"".join(f.read_bytes().replace(b"\r\n", b"\n") for f in files)).hexdigest()
        if stamp.exists() and stamp.read_text().strip() == want:
            continue
        print(f"Installing the {what}. This can take several minutes…", flush=True)
        if subprocess.run(cmd, cwd=cwd).returncode:
            print(f"The {what} could not be installed. Read the message above.")
            return False
        stamp.write_text(want)
    return True


def in_use(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def web_is_built() -> bool:
    built = WEB / ".next" / "BUILD_ID"
    if not built.exists():
        return False
    parts = [p for d in ("src", "public") for p in (WEB / d).rglob("*") if p.is_file()] + [WEB / "next.config.ts", WEB / "package.json"]
    return max(p.stat().st_mtime for p in parts) <= built.stat().st_mtime


def next_js(*args) -> list[str]:
    return [shutil.which("node") or "node", str(WEB / "node_modules" / "next" / "dist" / "bin" / "next"), *args]


def answers(url: str) -> bool:
    try:
        urllib.request.urlopen(url, timeout=3).close()
        return True
    except urllib.error.HTTPError:
        return True
    except OSError:
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description="Start Kraing")
    ap.add_argument("--no-open", action="store_true", help="do not open the browser")
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    first_env()
    env = read_env()
    web_port = int(env.get("WEB_PORT") or 3000)
    url = f"http://localhost:{web_port}"
    for port in (API_PORT, HAND_PORT, web_port):
        if in_use(port):
            print(f"Port {port} is in use: Kraing is probably running already. Open {url}")
            return 1
    if sys.prefix == sys.base_prefix:
        print("Start Kraing with start.bat, or make a Python environment first (see README.md).")
        return 1
    for need, where in (("node", "https://nodejs.org"), ("ffmpeg", "https://ffmpeg.org/download.html"), ("git", "https://git-scm.com")):
        if not shutil.which(need):
            print(f"Kraing needs {need}. Install it from {where}, then start again.")
            return 1
    if not shutil.which("claude"):
        print("Note: the claude command was not found, so handwriting pages cannot be drafted. Reviewing works.")
    if not set_up():
        return 1
    settings = {**os.environ, "KRAING_ENV": str(ENV), "PYTHONIOENCODING": "utf-8", "NEXT_TELEMETRY_DISABLED": "1",
                "PORT": str(API_PORT), "HOST": "127.0.0.1", "WEB_URL": url,
                "API_URL": f"http://127.0.0.1:{API_PORT}", "HANDWRITING_URL": f"http://127.0.0.1:{HAND_PORT}"}
    if not web_is_built():
        print("Building the web app. This takes a minute or two, only after an update…", flush=True)
        if subprocess.run(next_js("build"), cwd=WEB, env=settings).returncode:
            print("The web app could not be built. Read the message above.")
            return 1

    images = Path(env.get("IMAGES_DIR") or ROOT / "data" / "handwriting")
    work = Path(env.get("HANDWRITING_WORK") or ROOT / "data" / "handwriting_work")
    if not env.get("IMAGES_DIR"):
        images.mkdir(parents=True, exist_ok=True)
    parts = {
        "speech and sign-in": ([sys.executable, "app.py"], ROOT / "backend"),
        "handwriting": ([sys.executable, "-m", "hw_annotator", "serve", "--platform", settings["API_URL"], "--port", str(HAND_PORT),
                         "--images", str(images), "--work", str(work)], ROOT / "tools" / "handwriting"),
        "web app": (next_js("start", "-p", str(web_port), "-H", env.get("WEB_HOST") or "127.0.0.1"), WEB),
    }
    running = {name: subprocess.Popen(cmd, cwd=cwd, env=settings) for name, (cmd, cwd) in parts.items()}
    try:
        for _ in range(120):
            if answers(url + "/api/auth/me") or any(p.poll() is not None for p in running.values()):
                break
            time.sleep(0.5)
        print(f"\nKraing is running: {url}\nKeep this window open while you work. Close it to stop.\n", flush=True)
        if not args.no_open:
            webbrowser.open(url)
        told = set()
        while len(told) < len(running):
            for name, p in running.items():
                if p.poll() is not None and name not in told:
                    told.add(name)
                    print(f"The part '{name}' has stopped. Read the message above, then start Kraing again.", flush=True)
            time.sleep(2)
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        for p in running.values():
            if p.poll() is None:
                p.terminate()


if __name__ == "__main__":
    raise SystemExit(main())
