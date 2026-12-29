"""Text into speech, through ElevenLabs. Standard library only. The text leaves the computer: the caller checks it first.

The key lives in `voice.env`, in the data folder. It only goes into the request header: never into an error message, a log, the queue or a
command line.
"""
from __future__ import annotations

import http.client
import json
import os
import re
import secrets
import time
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

SERVICE = "https://api.elevenlabs.io"
FORMAT = "opus_48000_64"
DEFAULT_MODEL = "eleven_flash_v2_5"
#: Characters per audio, after the cleanup. The same number is in `src/rules.mjs`.
MAX_LENGTH = 1000
#: People mentioned per audio. The same number is in `src/rules.mjs`.
MAX_MENTIONS = 20
#: Seconds without an answer. Short, because some CLIs drop a tool that takes more than a minute.
TIMEOUT = 30
MAX_BYTES = 10 * 1024 * 1024
NOTHING = " Nothing was sent to WhatsApp."


class VoiceError(Exception):
    """A short reason, ready to show, with nothing of what the service answered."""


# ------------------------------------------------------------------ text


def clean_text(text: str) -> str:
    """What will be spoken: no Markdown, no links and no emoji."""
    t = text.replace("\r\n", "\n").replace("\r", "\n")
    t = re.sub(r"!?\[([^\]\n]*)\]\([^)\n]*\)", r"\1", t)
    t = re.sub(r"<?\b(?:https?://|www\.)[^\s<>()]*[^\s<>().,;:!?]>?", "", t, flags=re.IGNORECASE)
    t = re.sub(r"^[ \t]*```.*$", "", t, flags=re.MULTILINE)
    # Dividing line, including the one in a table.
    t = re.sub(r"^[ \t]*(?:[-*_][ \t]*){3,}$|^[ \t:-]*\|[ \t|:-]*$", "", t, flags=re.MULTILINE)
    t = re.sub(r"^[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)?", "", t, flags=re.MULTILINE)
    for _ in range(3):  # one inside the other: **_like this_**
        t = re.sub(r"(?<!\w)(\*{1,3}|_{1,3}|~{1,2}|`+)(?=\S)([^\n]+?)(?<=\S)\1(?!\w)", r"\2", t)
    t = re.sub(r"(?<!\w)@(?=\w)", "", re.sub(r"[*_~`|]", " ", t))
    kept = []
    for c in t:
        kind = unicodedata.category(c)
        if c == "\n":
            kept.append(c)
        elif kind == "Cc":
            kept.append(" ")
        # Emoji and what comes with it (skin tone, variation, frame). Below U+2000 are symbols that are read aloud, like the degree sign.
        elif kind not in ("Cf", "Cs", "Co") and not (ord(c) >= 0x2000 and kind in ("So", "Sk", "Me")) and c not in "\ufe0e\ufe0f":
            kept.append(c)
    t = re.sub(r"[^\S\n]+([.,;:!?])", r"\1", "".join(kept))
    t = re.sub(r"([.,;:])[,;:]+", r"\1", t)  # what is left around a removed link
    return "\n".join(x for x in (" ".join(y.split()) for y in t.split("\n")) if x)


# ------------------------------------------------------------------ settings


def read_config(folder: Path) -> dict[str, str]:
    """Key, voice, model and language from `voice.env`. The error says what is missing, never what is written there."""
    try:
        lines = (folder / "voice.env").read_text(encoding="utf-8-sig").splitlines()
    except FileNotFoundError:
        raise VoiceError("Voice is not set up: voice.env is missing from the courier's data folder. The owner can copy voice.env.example there "
                         "with that name and fill it in (see docs/voice.md)." + NOTHING) from None
    except (OSError, ValueError):
        raise VoiceError("Could not read voice.env in the courier's data folder." + NOTHING) from None
    values = {}
    for line in lines:
        name, equals, value = line.partition("=")
        if equals and not name.lstrip().startswith("#"):
            values[name.strip()] = value.strip().strip("\"'").strip()
    key, voice, language = (values.get(f"ELEVENLABS_{x}", "") for x in ("API_KEY", "VOICE", "LANGUAGE"))
    model = values.get("ELEVENLABS_MODEL") or DEFAULT_MODEL
    if not key:
        raise VoiceError("The key is missing: fill in ELEVENLABS_API_KEY in voice.env, in the courier's data folder (see docs/voice.md)." + NOTHING)
    if not voice:
        raise VoiceError("No voice was chosen: fill in ELEVENLABS_VOICE in voice.env, in the courier's data folder, with the ID of an ElevenLabs "
                         "voice (the code, not the name; see docs/voice.md)." + NOTHING)
    # Outside this format, Python would repeat the value in the error about the header or the address.
    for name, value in (("ELEVENLABS_API_KEY", key), ("ELEVENLABS_VOICE", voice), ("ELEVENLABS_MODEL", model), ("ELEVENLABS_LANGUAGE", language or "en")):
        if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}", value):
            raise VoiceError(f"{name} is badly written in voice.env: only letters without accents, numbers, dot, hyphen and underscore." + NOTHING)
    return {"key": key, "voice": voice, "model": model, "language": language}


# ------------------------------------------------------------------ call


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would repeat the key at the new address."""

    def redirect_request(self, *_: Any) -> None:
        return None


def _reason(code: int, body: bytes) -> str:
    """Phrase for the HTTP error. Only the problem code in the body is compared: the rest is not repeated."""
    try:
        detail = json.loads(body)["detail"]
        problem = {str(detail.get("status")), str(detail.get("code"))}
    except (ValueError, KeyError, TypeError, AttributeError):
        problem = set()
    if code == 402 or problem & {"quota_exceeded", "insufficient_credits"}:
        return "the account or the key is out of credits, or the plan does not include this voice"
    if code == 403 or "missing_permissions" in problem:
        return "the key does not have permission for Text to Speech"
    if code == 401:
        return "the key was refused; check ELEVENLABS_API_KEY in voice.env"
    if code == 404 or "voice_not_found" in problem:
        return "the voice was not found; check ELEVENLABS_VOICE in voice.env"
    if code == 429:
        return "too many requests right now; try again in a little while"
    if code >= 500:
        return "the service is having problems; try again later"
    return "the request was not accepted; check ELEVENLABS_VOICE, ELEVENLABS_MODEL and ELEVENLABS_LANGUAGE in voice.env"


def request(text: str, config: dict[str, str]) -> tuple[bytes, int | None]:
    """The paid call. Returns (audio, credits charged, when the service says so)."""
    body = {"text": text, "model_id": config["model"], **({"language_code": config["language"]} if config["language"] else {})}
    call = urllib.request.Request(
        f"{SERVICE}/v1/text-to-speech/{config['voice']}?output_format={FORMAT}", method="POST", data=json.dumps(body).encode("utf-8"),
        headers={"xi-api-key": config["key"], "Content-Type": "application/json"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(call, timeout=TIMEOUT) as r:
            audio, cost = r.read(MAX_BYTES + 1), r.headers.get("character-cost") or ""
    except urllib.error.HTTPError as e:
        try:
            answer = e.read(65536)
        except (OSError, http.client.HTTPException):
            answer = b""
        raise VoiceError(f"ElevenLabs did not generate the audio: {_reason(e.code, answer)}." + NOTHING) from None
    except (OSError, http.client.HTTPException):  # no network and timeout are both OSError
        raise VoiceError("Could not reach ElevenLabs: no network, or it did not answer in time." + NOTHING) from None
    return audio, int(cost) if re.fullmatch(r"[0-9]{1,9}", cost) else None


def check_audio(audio: bytes) -> None:
    """A WhatsApp voice message is Opus inside Ogg. Anything else would arrive silent or would not open."""
    if len(audio) > MAX_BYTES:
        raise VoiceError("The audio that came from ElevenLabs is too large." + NOTHING)
    if not audio.startswith(b"OggS") or b"OpusHead" not in audio[:512]:
        raise VoiceError("What came from ElevenLabs is not an Ogg/Opus audio, the only format of a voice message." + NOTHING)


# ------------------------------------------------------------------ cost


def record_usage(folder: Path, write: Callable[[Path, Any], None], date: str, characters: int, model: str, credits: int | None) -> None:
    """Adds a line to `voice-usage.json`, without the text. Raises OSError when it cannot: an unreadable record is never overwritten."""
    lock = folder / "voice-usage.lock"
    start = time.monotonic()
    while True:
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            break
        except (FileExistsError, PermissionError):  # Windows says "no permission" while the other process is deleting it
            elapsed = time.monotonic() - start
            if elapsed > 10:
                raise
            if elapsed > 5:  # nobody holds this for so long: whoever created it crashed halfway
                lock.unlink(missing_ok=True)
            time.sleep(0.02 + secrets.randbelow(30) / 1000)
    try:
        file = folder / "voice-usage.json"
        try:
            generations = json.loads(file.read_text(encoding="utf-8"))["generations"] if file.exists() else []
            if not isinstance(generations, list):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise OSError("voice-usage.json is unreadable") from None
        line = {"date": date, "characters": characters, "model": model, **({} if credits is None else {"credits": credits})}
        write(file, {"generations": [*generations, line]})
    finally:
        lock.unlink(missing_ok=True)


def usage_of_month(data: Any, month: str) -> dict[str, int]:
    """Totals of the month (`YYYY-MM`). `credits` only adds up the audios for which the service said how much it charged."""
    generations = data.get("generations") if isinstance(data, dict) else None
    mine = [x for x in generations if isinstance(x, dict) and str(x.get("date")).startswith(month)] if isinstance(generations, list) else []

    def total(field: str) -> int:
        return sum(x[field] for x in mine if isinstance(x.get(field), int))

    return {"audios": len(mine), "characters": total("characters"), "credits": total("credits")}
