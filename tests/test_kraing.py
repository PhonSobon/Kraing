"""kraing.py: the backup, the settings file and the internet address. Nothing here talks to Cloudflare."""
import json
import sqlite3
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import kraing  # noqa: E402


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setattr(kraing, "ROOT", tmp_path)
    monkeypatch.setattr(kraing, "ENV", tmp_path / ".env")
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    (tmp_path / "home/.cloudflared").mkdir(parents=True)
    return tmp_path


def test_backup_is_whole_while_the_database_is_open(root):
    (root / "data/sessions/a").mkdir(parents=True)
    (root / "data/sessions/a/full.wav").write_bytes(b"sound")
    (root / "data/handwriting_work/annotations").mkdir(parents=True)
    (root / "data/handwriting_work/annotations/p.json").write_text("{}")
    db = sqlite3.connect(root / "data/app.db")
    db.execute("pragma journal_mode=wal")
    db.execute("create table t (x)")
    db.execute("insert into t values (7)")
    db.commit()                                   # still open: the row is only in the -wal file
    assert kraing.backup() == 0
    db.close()
    made, = (root / "backups").iterdir()
    with zipfile.ZipFile(made) as z:
        assert sorted(z.namelist()) == ["data/app.db", "data/sessions/a/full.wav", "handwriting_work/annotations/p.json"]
        z.extract("data/app.db", root / "back")
    copy = sqlite3.connect(root / "back/data/app.db")
    assert copy.execute("select x from t").fetchall() == [(7,)]
    copy.close()


def test_write_env_changes_one_line(root):
    kraing.ENV.write_text("# note\nADMIN_PASSWORD=a=b#c\nPUBLIC_HOST=\n", encoding="utf-8")
    kraing.write_env("PUBLIC_HOST", "k.example.com")
    kraing.write_env("NEW", "1")
    assert kraing.ENV.read_text(encoding="utf-8") == "# note\nADMIN_PASSWORD=a=b#c\nPUBLIC_HOST=k.example.com\nNEW=1\n"


@pytest.mark.parametrize("bad", ["", "localhost", "a b.com", "x.com\nservice: evil", "-a.com", "x.com/path"])
def test_share_refuses_a_bad_address(root, bad):
    assert kraing.share(bad) == 1 and not kraing.ENV.exists()


@pytest.mark.parametrize("taken", [False, True])
def test_share(root, monkeypatch, taken):
    home = root / "home/.cloudflared"
    (home / "cert.pem").write_text("x")
    (home / "other.yml").write_text("other")
    calls = []

    def run(cmd, **kw):
        calls.append(cmd[1:])
        made = any(c[1] == "create" for c in calls)
        if cmd[2] == "create":
            (home / "id-1.json").write_text("{}")
        code = 1 if taken and cmd[2] == "route" else 0
        return subprocess.CompletedProcess(cmd, code, json.dumps([{"id": "id-1", "name": "kraing"}]) if made else "null", "")

    monkeypatch.setattr(kraing.shutil, "which", lambda name: name)
    monkeypatch.setattr(kraing.subprocess, "run", run)
    assert kraing.share("https://Kraing.Example.com/") == int(taken)
    assert ["tunnel", "route", "dns", "id-1", "kraing.example.com"] in calls      # never with --overwrite-dns
    assert (home / "other.yml").read_text() == "other"
    assert (home / "kraing.yml").exists() is not taken
    assert (kraing.read_env().get("PUBLIC_HOST") == "kraing.example.com") is not taken
    if not taken:
        assert "service: http://127.0.0.1:3000" in (home / "kraing.yml").read_text()
