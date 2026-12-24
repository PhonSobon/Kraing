"""Speech recognition and text normalization."""
import numpy as np
from flask import Blueprint, current_app, jsonify, request

from ..annotation import access, audios
from ..auth.guard import require
from ..core import audio
from ..core.text import normalize_text
from . import recognizer

bp = Blueprint("asr", __name__, url_prefix="/api")


@bp.post("/audios/<audio_id>/transcribe")
@require("asr.run")
def transcribe(audio_id):
    """Transcribe ONE segment {start, end, lang} of an audio (lang "km": Khmer, also mixed with English, the default;
    "en": English only). Word times in the reply are absolute."""
    access.audio(audio_id)
    data = request.get_json(force=True) or {}
    lang = data.get("lang") or "km"
    if lang not in recognizer.LANGS:
        return jsonify(error=f"lang must be one of: {', '.join(recognizer.LANGS)}"), 400
    sr = current_app.config["SAMPLE_RATE"]
    pcm = audio.load_pcm(audios.wav_path(audio_id))
    start = float(data.get("start", 0))
    clip = audio.clip(pcm, start, data.get("end", 0), sr).astype(np.float32) / 32768
    try:
        res = recognizer.recognize(clip, current_app.config["ASR_MODEL"], lang)
    except (OSError, ImportError) as e:  # missing model files / bad repo id / missing kiri-asr
        return jsonify(error=f"ASR: {e}", fatal=True), 500
    except Exception as e:
        current_app.logger.exception("ASR failed")
        return jsonify(error=f"ASR: {e}"), 500
    for w in res["words"]:
        w["start"] = round(w["start"] + start, 3)
        w["end"] = round(w["end"] + start, 3)
    return jsonify(**res)


@bp.post("/text/normalize")
def normalize():
    """Normalized text for one segment (the Normalized Text column)."""
    return jsonify(normalized=normalize_text((request.get_json(force=True) or {}).get("text") or ""))
