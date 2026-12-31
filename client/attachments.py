"""Files on the agent side: Windows or WSL path, refusals, temporary copy and cleanup of received files.

The rules (limits, refused names and folders) live in `shared/files.json`, the same ones as the courier.
"""
from __future__ import annotations

import codecs
import hashlib
import json
import os
import re
import shutil
import sys
import unicodedata
from pathlib import Path
from typing import Any, Callable

ROOT = Path(os.path.abspath(__file__)).parent.parent
RULES = json.loads((ROOT / "shared" / "files.json").read_text(encoding="utf-8"))
_NAMES = [re.compile(r, re.IGNORECASE) for r in RULES["refusedNames"]]
MB = 1024 * 1024
CHUNK = 4 * MB
#: Repeated snippet between chunks, so a secret cut in the middle does not slip through.
OVERLAP = 8192


class Refused(Exception):
    """A file that cannot be sent, with the reason ready to show. `passing`: the same request may work in a while."""

    def __init__(self, reason: str, passing: bool = False):
        super().__init__(reason)
        self.passing = passing


# ------------------------------------------------------------------ paths


def _default_distro() -> str | None:
    """Name of the WSL default distribution, from the Windows registry (without opening a process)."""
    try:
        import winreg

        base = r"Software\Microsoft\Windows\CurrentVersion\Lxss"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base) as k:
            guid = winreg.QueryValueEx(k, "DefaultDistribution")[0]
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, f"{base}\\{guid}") as k:
            return winreg.QueryValueEx(k, "DistributionName")[0]
    except (ImportError, OSError):
        return None


def translate_path(text: str, *, windows: bool | None = None) -> str:
    """Accepts the path in the other system's format: C:\\x becomes /mnt/c/x in WSL, and /mnt/c/x becomes C:\\x on Windows."""
    windows = sys.platform == "win32" if windows is None else windows
    t = text.strip().strip('"')
    if windows:
        m = re.match(r"^/mnt/([a-zA-Z])(?:/(.*))?$", t) or re.match(r"^/([a-zA-Z])/(.*)$", t)
        if m:
            return f"{m.group(1).upper()}:\\" + (m.group(2) or "").replace("/", "\\")
        if t.startswith("/") and not t.startswith("//"):
            distro = _default_distro()
            if distro:
                return f"\\\\wsl.localhost\\{distro}" + t.replace("/", "\\")
        return t
    m = re.match(r"^([a-zA-Z]):[\\/](.*)$", t)
    if m:
        return f"/mnt/{m.group(1).lower()}/" + m.group(2).replace("\\", "/")
    m = re.match(r"^(?:\\\\|//)wsl(?:\.localhost|\$)[\\/][^\\/]+[\\/](.*)$", t, re.IGNORECASE)
    return "/" + m.group(1).replace("\\", "/") if m else t


# ------------------------------------------------------------------ refusals


def clean_name(raw: str) -> str:
    """Same cleanup as `cleanName` in src/attachments.mjs. Repeats until stable, so both sides agree."""
    n = raw
    for _ in range(4):
        before = n
        n = "".join(c for c in unicodedata.normalize("NFC", n) if unicodedata.category(c) not in ("Cc", "Cf"))
        n = re.split(r"[\\/]", n)[-1]
        n = re.sub(r'[<>:"|?*]', "_", n)
        n = re.sub(r"\s+", " ", n).strip(". ")
        base, dot, ext = n.rpartition(".")
        if not dot:
            base, ext = n, ""
        base = base[:80].strip()
        if re.match(r"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", base, re.IGNORECASE):
            base = "_" + base
        n = (base or "file") + (dot + ext)[:12]
        if n == before:
            break
    return n


def limits(config: Any) -> dict[str, int]:
    """Limits in bytes (except `perRequest`), already with what the owner changed in config.json."""
    own = config.get("files") if isinstance(config, dict) else None
    own = own if isinstance(own, dict) else {}
    result = {}
    for name, r in RULES["limits"].items():
        v = own.get(name)
        v = min(r["max"], max(1, v)) if isinstance(v, (int, float)) and not isinstance(v, bool) else r["default"]
        result[name] = int(v if name == "perRequest" else v * MB)
    return result


def kind(name: str, as_document: bool) -> str:
    """'media' or 'document', how the file goes to WhatsApp."""
    ext = name.rpartition(".")[2].lower()
    return "media" if not as_document and any(ext in v for v in RULES["media"].values()) else "document"


def _refuse_place(path: Path, data_folder: Path) -> None:
    # Windows ignores a dot and a space at the end of a name: "id.pem." opens the same file as "id.pem".
    if any(r.search(n) for r in _NAMES for n in (path.name, path.name.rstrip(". "))):
        raise Refused("the name is a credential or secret file name, or has a colon")
    lowered = "/" + "/".join(p.lower() for p in path.parent.parts) + "/"
    if any(f"/{p}/" in lowered for p in RULES["refusedFolders"]):
        raise Refused("it is in a credentials or browser data folder")
    data = Path(os.path.realpath(data_folder))
    if path == data or data in path.parents:
        raise Refused("it is in the courier data folder")


def check(text: str, data_folder: Path, lim: dict[str, int], as_document: bool) -> tuple[Path, str, int]:
    """Checks location, name and size, without reading the content. Returns (real path, clean name, size)."""
    requested = Path(os.path.expanduser(translate_path(text)))
    requested = Path(os.path.abspath(requested))
    real = Path(os.path.realpath(requested))
    # The requested path and the real one: a shortcut is not allowed to hide the origin.
    for p in (requested, real):
        _refuse_place(p, data_folder)
    try:
        if real.is_dir():
            raise Refused("it is a folder; send a file (or a .zip)")
        if not real.is_file():
            raise Refused("the file does not exist")
        size = real.stat().st_size
    except OSError as e:
        raise Refused(f"could not open it ({type(e).__name__})", passing=True) from e
    if not size:
        raise Refused("the file is empty")
    name = clean_name(requested.name)
    c = kind(name, as_document)
    maximum = lim["mediaMB" if c == "media" else "documentMB"]
    if size > maximum:
        hint = " (as_document=true accepts larger)" if c == "media" and size <= lim["documentMB"] else ""
        raise Refused(f"it is {size / MB:.1f} MB and the limit is {maximum // MB} MB{hint}")
    return real, name, size


# ------------------------------------------------------------------ copy and content


def _secret_in_content(file: Path, find: Callable[[str], str | None]) -> str | None:
    """Looks for a secret in a text file (UTF-8, Latin-1 or UTF-16). Binary passes: PDF and Office are not read."""
    with file.open("rb") as f:
        start = f.read(CHUNK)
        if start.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
            encoding = "utf-16-le" if start.startswith(codecs.BOM_UTF16_LE) else "utf-16-be"
        elif b"\0" in start[:65536]:
            return None
        else:
            encoding = "utf-8"
        decode = codecs.getincrementaldecoder(encoding)(errors="replace").decode
        leftover, chunk = "", start
        while chunk:
            piece = leftover + decode(chunk)
            found = find(piece)
            if found:
                return found
            leftover, chunk = piece[-OVERLAP:], f.read(CHUNK)
    return None


def copy(source: Path, target: Path, size: int, find: Callable[[str], str | None]) -> str:
    """Copies to the queue and checks the content IN THE COPY (the original may change midway). Returns the SHA-256."""
    target.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    try:
        copied = 0
        with source.open("rb") as reader, target.open("xb") as writer:
            while chunk := reader.read(CHUNK):
                copied += len(chunk)
                if copied > size:
                    break
                digest.update(chunk)
                writer.write(chunk)
        if copied != size:
            raise Refused("the file changed during the copy; try again", passing=True)
        found = _secret_in_content(target, find)
        if found:
            raise Refused(f"the content seems to have a secret or personal data ({found})")
    except OSError as e:
        shutil.rmtree(target.parent, ignore_errors=True)
        raise Refused(f"could not copy it ({type(e).__name__})", passing=True) from e
    except Refused:
        shutil.rmtree(target.parent, ignore_errors=True)
        raise
    return digest.hexdigest()


# ------------------------------------------------------------------ received


def clean_received(data_folder: Path, days: int, today: str) -> int:
    """Deletes received folders `days` or older. Only enters real YYYY-MM-DD folders, never into shortcuts."""
    from datetime import date

    base = data_folder / "received"
    deleted = 0
    for p in sorted(base.iterdir()) if base.is_dir() else []:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", p.name) or p.is_symlink() or not p.is_dir():
            continue
        try:
            age = (date.fromisoformat(today) - date.fromisoformat(p.name)).days
        except ValueError:
            continue
        if age >= days:
            deleted += sum(1 for x in p.iterdir())
            shutil.rmtree(p)
    return deleted
