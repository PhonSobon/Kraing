"""Auto-annotation with Claude.

Two engines return the same result:
  * ClaudeCodeEngine - runs headless Claude Code (`claude -p`) with your Claude Pro/Max login.
                       No API key, no per-image bill; limited by your plan's usage limits.
  * ApiEngine        - calls the Claude API with the `anthropic` SDK. Faster and good for
                       large batches; billed per image to your Claude Console organization.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .imaging import HIGH_RES, prepare_for_claude, scale_box

DEFAULT_MODEL = "claude-opus-5-5"

# Structured output: one entry per handwritten line.
LINES_SCHEMA = {
    "type": "object",
    "properties": {
        "lines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "x1": {"type": "integer", "description": "left edge, pixels"},
                    "y1": {"type": "integer", "description": "top edge, pixels"},
                    "x2": {"type": "integer", "description": "right edge, pixels"},
                    "y2": {"type": "integer", "description": "bottom edge, pixels"},
                    "text": {"type": "string"},
                    "uncertain": {"type": "boolean"},
                },
                "required": ["x1", "y1", "x2", "y2", "text", "uncertain"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["lines"],
    "additionalProperties": False,
}


# For batches: Claude also says which pages do not belong in the dataset.
SORT_SCHEMA = {
    **LINES_SCHEMA,
    "properties": {"math_science": {"type": "boolean"}, **LINES_SCHEMA["properties"]},
    "required": ["math_science", "lines"],
}
SORT_PROMPT = """

First decide math_science: true if the page is mainly school mathematics, physics or chemistry. That is
formulas, equations, calculations and exercises, and also notes that explain these subjects in Khmer
sentences. Then return an empty list of lines. It is false for everything else: letters, stories, literature,
history, geography, biology, vocabulary lists, English lessons, and pages that only contain some numbers,
dates or prices. If you are not sure, it is false."""


RULES = """Transcription rules:
- Write what is actually written. Do not fix spelling, grammar or punctuation, and do not translate.
- Keep Khmer digits (០-៩) as Khmer digits and Latin text/digits as written.
- Use correct Unicode order: base consonant, then coeng (្) + subscript, then vowel, then signs.
- Do not add spaces Khmer writing does not have; keep spaces the writer clearly left.
- For an illegible character or word, write your best guess and set uncertain to true.
- Skip printed text, ruled lines, stamps and drawings; annotate handwriting only."""


def build_prompt(width: int, height: int, image_ref: str = "the image") -> str:
    return f"""You are annotating {image_ref} for a Khmer handwriting OCR dataset.
The image is exactly {width} x {height} pixels; the origin (0, 0) is the top-left corner.

Find every line of handwritten text and return, for each line, in reading order (top to bottom):
- x1, y1, x2, y2: an axis-aligned box around that one line, in absolute pixels of this image.
  y1 is the top of the highest vowel sign of the line, y2 the bottom of its lowest subscript (ជើង).
  x1 is where the first character starts, x2 where the last character ends.
  Each box must contain exactly one line of writing: its vertical centre sits on the middle of
  that line's main consonants. On notebook paper the lines are close together, so neighbouring
  boxes may overlap a little, but a box must never be centred between two lines.
  If a line is slanted, the box must still cover the whole line from start to end.
- text: the exact transcription in Unicode Khmer.
- uncertain: true if any part of the line is hard to read.

{RULES}
If there is no handwriting, return an empty list."""


@dataclass
class AutoResult:
    lines: list[dict]  # {"bbox": [x1,y1,x2,y2] in original pixels, "text", "uncertain"}
    engine: str
    model: str
    math_science: bool = False  # only with sort=True


class EngineError(RuntimeError):
    pass


class PlanLimit(EngineError):
    """The Claude plan's usage limit is reached. The page is fine; try it again later."""


class NotSignedIn(EngineError):
    """No page can be drafted until the user signs in."""


def _claude_code_error(message: str) -> EngineError:
    if re.search(r"(usage|session|weekly|hour|opus|sonnet|hit your)\s+limit|limit reached|rate.?limit", message, re.I):
        return PlanLimit(f"Your Claude plan's usage limit is reached: {message.split('|')[0][:200]}")
    if re.search(r"/login|not logged in|invalid api key|authentication|oauth token", message, re.I):
        return NotSignedIn("Claude Code is not signed in. Run `claude` in a terminal and use /login.")
    return EngineError(f"Claude Code error: {message[:500]}")


def _to_lines(raw: dict, sent: tuple[int, int], orig: tuple[int, int]) -> list[dict]:
    lines = []
    for item in raw.get("lines", []):
        box = scale_box([item["x1"], item["y1"], item["x2"], item["y2"]], sent, orig)
        if box[2] - box[0] < 2 or box[3] - box[1] < 2:
            continue
        lines.append({"bbox": box, "text": item["text"].strip(), "uncertain": bool(item.get("uncertain"))})
    return lines


class ApiEngine:
    name = "api"

    def __init__(self, model: str = DEFAULT_MODEL, effort: str = "high"):
        try:
            import anthropic
        except ImportError as e:  # pragma: no cover
            raise EngineError("Install the SDK first: pip install anthropic") from e
        self._anthropic = anthropic
        # Credentials: `ant auth login` profile or ANTHROPIC_API_KEY, resolved by the SDK.
        self.client = anthropic.Anthropic()
        self.model = model
        self.effort = effort

    def annotate(self, image_path: Path, sort: bool = False) -> AutoResult:
        import base64

        with tempfile.TemporaryDirectory() as tmp:
            sent_path = Path(tmp) / "page.jpg"
            orig, sent = prepare_for_claude(image_path, sent_path, HIGH_RES)
            data = base64.standard_b64encode(sent_path.read_bytes()).decode()

        a = self._anthropic
        try:
            response = self.client.beta.messages.create(
                model=self.model,
                max_tokens=16000,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",  # retry on Anthropic's recommended model if Opus declines
                thinking={"type": "adaptive"},
                output_config={
                    "effort": self.effort,
                    "format": {"type": "json_schema", "schema": SORT_SCHEMA if sort else LINES_SCHEMA},
                },
                messages=[{
                    "role": "user",
                    "content": [
                        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}},
                        {"type": "text", "text": build_prompt(*sent) + (SORT_PROMPT if sort else "")},
                    ],
                }],
            )
        except a.AuthenticationError as e:
            raise NotSignedIn("Not signed in: run `ant auth login` or set ANTHROPIC_API_KEY") from e
        except a.RateLimitError as e:
            raise PlanLimit("Rate limited by the API after retries; try fewer workers") from e
        except a.BadRequestError as e:
            raise EngineError(f"API rejected the request: {e.message}") from e
        except a.APIStatusError as e:
            raise EngineError(f"API error {e.status_code}: {e.message}") from e
        except a.APIConnectionError as e:
            raise EngineError("Network error reaching the Claude API") from e

        if response.stop_reason == "refusal":
            raise EngineError("Claude declined this image")
        if response.stop_reason == "max_tokens":
            raise EngineError("Response was cut off (max_tokens)")
        text = next((b.text for b in response.content if b.type == "text"), None)
        if text is None:
            raise EngineError("No text in Claude's response")
        raw = json.loads(text)
        return AutoResult(_to_lines(raw, sent, orig), self.name, response.model, raw.get("math_science") is True)


class ClaudeCodeEngine:
    name = "claude_code"

    def __init__(self, model: str | None = None, timeout: int = 600):
        exe = shutil.which("claude")
        if not exe:
            raise EngineError("Claude Code CLI not found. Install it and run `claude` once to log in.")
        self.exe = exe
        self.model = model
        self.timeout = timeout

    def annotate(self, image_path: Path, sort: bool = False) -> AutoResult:
        with tempfile.TemporaryDirectory(prefix="hwann_") as tmp:
            sent_path = Path(tmp) / "page.jpg"
            orig, sent = prepare_for_claude(image_path, sent_path, HIGH_RES)
            prompt = (
                build_prompt(*sent, image_ref="the image file page.jpg in the current directory")
                + (SORT_PROMPT if sort else "") + "\n\nRead page.jpg with the Read tool, then answer with the structured output only."
            )
            cmd = [
                self.exe, "-p", prompt,
                "--output-format", "json",
                "--json-schema", json.dumps(SORT_SCHEMA if sort else LINES_SCHEMA),
                "--allowedTools", "Read",
                # Text inside a photo could try to give Claude instructions. Leave it only the
                # Read tool, confined to this temporary folder, with no plugins or MCP servers.
                "--restricted", "--strict-mcp-config", "--tools", "Read",
                "--max-turns", "4",
            ]
            if self.model:
                cmd += ["--model", self.model]
            env = dict(os.environ)
            # Make sure Claude Code uses your Pro/Max login, not an API key that happens to be set.
            env.pop("ANTHROPIC_API_KEY", None)
            try:
                proc = subprocess.run(
                    cmd, cwd=tmp, env=env, capture_output=True, text=True,
                    encoding="utf-8", timeout=self.timeout,
                )
            except subprocess.TimeoutExpired as e:
                raise EngineError(f"Claude Code timed out after {self.timeout}s") from e

        try:
            out = json.loads(proc.stdout)
        except json.JSONDecodeError as e:
            raise _claude_code_error((proc.stderr or proc.stdout)[-500:]) from e
        if out.get("is_error"):
            raise _claude_code_error(str(out.get("result") or out.get("subtype")))

        raw = out.get("structured_output")
        if raw is None:  # fall back to JSON in the text result
            result = out.get("result", "")
            start, end = result.find("{"), result.rfind("}")
            if start < 0:
                raise EngineError(f"No JSON in Claude Code result: {result[:300]}")
            raw = json.loads(result[start:end + 1])
        return AutoResult(_to_lines(raw, sent, orig), self.name, self.model or "claude-code-default",
                          raw.get("math_science") is True)


def make_engine(name: str, model: str | None = None, effort: str = "high"):
    if name == "api":
        return ApiEngine(model or DEFAULT_MODEL, effort)
    if name == "claude_code":
        return ClaudeCodeEngine(model)
    raise ValueError(f"Unknown engine {name!r}; use 'claude_code' or 'api'")
