"""The speech model: which one is loaded, the language, and word times (with a fake kiri-asr)."""
import sys
from types import SimpleNamespace

import numpy as np
import pytest

from api.asr import recognizer
from api.config import ASR_REPO, ASR_REVISION, Config


@pytest.fixture
def kiri(monkeypatch):
    made = []

    class KiriASR:
        def __init__(self, source, **options):
            made.append((source, options))

        def transcribe(self, audio, rate):
            words = [SimpleNamespace(text=t, start=a, end=b) for t, a, b in
                     (("សួស្តី", 0.1, 0.4), ("ខ្ញុំ", 0.4, 0.6), ("ABC", 0.7, 1.9))]
            return SimpleNamespace(text=" សួស្តីខ្ញុំ  ABC", words=words)

    monkeypatch.setitem(sys.modules, "kiri_asr", SimpleNamespace(KiriASR=KiriASR))
    monkeypatch.setattr(recognizer, "_models", {})
    return made


def test_text_and_words(kiri):
    r = recognizer.recognize(np.zeros(16000, np.float32), ASR_REPO)
    assert r["text"] == "សួស្តីខ្ញុំ ABC"
    assert [w["sp"] for w in r["words"]] == [False, False, True]
    assert r["words"][-1]["end"] == 1.0        # never behind the end of the clip
    assert recognizer.recognize(np.zeros(10, np.float32), ASR_REPO) == {"text": "", "words": []}


def test_one_model_per_language_at_a_fixed_version(kiri):
    x = np.zeros(16000, np.float32)
    for lang in ("km", "en", "km"):
        recognizer.recognize(x, ASR_REPO, lang)
    assert [o["language"] for _, o in kiri] == ["km", "en"]
    assert all(o["revision"] == ASR_REVISION for _, o in kiri) and len(ASR_REVISION) == 40
    recognizer.recognize(x, "me/other-model")
    assert kiri[-1][0] == "me/other-model" and kiri[-1][1]["revision"] is None
    with pytest.raises(ValueError):
        recognizer.recognize(x, ASR_REPO, "fr")


def test_route_passes_the_language_on(client, clip, kiri):
    url = f"/api/audios/{clip['id']}/transcribe"
    assert client.post(url, json={"start": 1, "end": 3, "lang": "en"}).json["words"][0]["start"] == 1.1
    assert kiri[0][1]["language"] == "en"
    assert client.post(url, json={"start": 1, "end": 3, "lang": "xx"}).status_code == 400


def test_every_role_may_review_handwriting_but_only_staff_may_manage(client, add_user):
    for name, role, manage in (("mia", "manager", True), ("ana", "annotator", False), ("rin", "inspector", False)):
        have = add_user(name, role).get("/api/auth/me").json["user"]["permissions"]
        assert "handwriting.review" in have and ("handwriting.manage" in have) == manage
    assert "sota" not in str(Config.ASR_MODEL).lower()
