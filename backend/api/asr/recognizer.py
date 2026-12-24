"""Speech recognition with kiri-asr (https://github.com/mrrtmob/kiri-asr): a streaming Zipformer transducer that runs
on the CPU with ONNX Runtime. One model per language, loaded on first use; requests run one at a time.

    km   Khmer, also mixed with English
    en   English only
"""
import os
import threading

from ..config import ASR_REPO, ASR_REVISION

SAMPLE_RATE = 16000
LANGS = ("km", "en")
_models = {}   # lang -> (source, model)
_lock = threading.Lock()


def _load(lang, source):
    from kiri_asr import KiriASR

    print(f"[kiri-asr] loading {source} ({lang})", flush=True)
    # beam search with this blank penalty drops fewer characters (measured by the authors of kiri-asr)
    return KiriASR(source, language=lang, revision=ASR_REVISION if source == ASR_REPO else None,
                   num_threads=min(4, os.cpu_count() or 1),
                   decoding_method="modified_beam_search", blank_penalty=1.5)


def recognize(audio, model_source, lang="km"):
    """Transcribe 16 kHz float audio. Returns {"text", "words"}; each word is {"text", "start", "end", "sp"}, times
    are relative to the clip, and sp is True when a space stands before the word in the text."""
    if lang not in LANGS:
        raise ValueError(f"unknown language {lang!r} (use one of {', '.join(LANGS)})")
    with _lock:
        source, model = _models.get(lang) or (None, None)
        if model is None or source != model_source:
            model = _load(lang, model_source)
            _models[lang] = (model_source, model)
        if len(audio) < SAMPLE_RATE // 40:
            return {"text": "", "words": []}
        result = model.transcribe(audio, SAMPLE_RATE)
    text = " ".join(result.text.split())
    return {"text": text, "words": _with_spaces(text, result.words, len(audio) / SAMPLE_RATE)}


def _with_spaces(text, words, duration):
    out, pos = [], 0
    for w in words:
        at = text.find(w.text, pos)
        space = at > 0 and bool(out) and text[at - 1] == " "
        pos = at + len(w.text) if at >= 0 else pos
        # the recognizer hears some silence after the clip: no word may end behind the clip
        start, end = min(w.start, duration), min(w.end, duration)
        out.append({"text": w.text, "start": round(start, 3), "end": round(max(start, end), 3), "sp": space})
    return out
