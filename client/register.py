#!/usr/bin/env python3
"""Registers the courier in the code agents installed on this system, and undoes it. Standard library only.

  python register.py                          registers in all that exist (running again only updates)
  python register.py --only claude,codex      only in these
  python register.py --list                   says which exist, changing nothing
  python register.py --dry-run                shows the commands, without running
  python register.py --skill                  also installs the skill that teaches how to use it
  python register.py --codex-headless         lets `codex exec` use the `notify` tool without asking (see below)
  python register.py --undo                   removes the registration (and the skill, if nobody edited it)

What writes is each CLI's `mcp add` command, in the user registration, which serves all projects. Windows and WSL have separate
settings: run once in each one. Exit 0: all good. 1: some failed. 2: wrong request, or no CLI found.

`--codex-headless`: `codex exec` has no screen to ask for approval and cancels the tool. The option writes `approval_mode = "approve"` only for the
`notify` tool of this server. The other Codex approvals stay as they were.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Callable, NamedTuple

import core

DEFAULT_NAME = "whatsapp-agent-courier"
SKILL = core.ROOT / "skill" / "SKILL.md"
#: Next to the installed skill: summary of what was copied, to never delete or replace what the person edited.
MARKER = ".installed-by-courier"
ERRORS = (OSError, subprocess.SubprocessError)


class Cli(NamedTuple):
    """A CLI: its display name, where it reads skills and the arguments to register and undo (None: no command)."""
    title: str
    program: str
    skills: str
    add: Callable[[str, list[str]], list[str]]
    remove: Callable[[str], list[str]] | None


CLIS = {
    "claude": Cli("Claude Code", "claude", "claude", lambda n, c: ["mcp", "add", "-s", "user", n, "--", *c], lambda n: ["mcp", "remove", n, "-s", "user"]),
    "codex": Cli("Codex", "codex", "agents", lambda n, c: ["mcp", "add", n, "--", *c], lambda n: ["mcp", "remove", n]),
    "opencode": Cli("opencode", "opencode", "agents", lambda n, c: ["mcp", "add", "--global", n, "--", *c], None),
    # grok presents itself to the MCP under another program's name: without the fixed name, the message would be signed wrong.
    "grok": Cli("Grok", "grok", "agents", lambda n, c: ["mcp", "add", "-s", "user", "-e", "COURIER_AGENT=Grok", n, "--", *c], lambda n: ["mcp", "remove", "-s", "user", n]),
    "agy": Cli("Antigravity", "agy", "gemini", lambda n, c: ["mcp", "add", n, "--", *c], lambda n: ["mcp", "remove", n]),
    "qwen": Cli("Qwen Code", "qwen", "agents", lambda n, c: ["mcp", "add", "-s", "user", n, *c], lambda n: ["mcp", "remove", "-s", "user", n]),
}


def find(program: str) -> str | None:
    """Path of this system's CLI. In WSL, PATH also brings the Windows ones, which have another configuration: those are left out."""
    before = os.environ.get("PATH", "")
    if core.in_wsl():
        os.environ["PATH"] = os.pathsep.join(p for p in before.split(os.pathsep) if not re.match(r"/mnt/[a-z]/", p))
    try:
        for ending in (".exe", ".cmd") if sys.platform == "win32" else ("",):
            path = core.find_program(program + ending)
            if path:
                return path
        return None
    finally:
        os.environ["PATH"] = before


def mcp_command() -> list[str]:
    """The Python that is running now, with the full path: it does not depend on the PATH each CLI uses."""
    python = sys.executable if sys.prefix == sys.base_prefix else getattr(sys, "_base_executable", sys.executable)
    return [Path(python).as_posix(), (core.ROOT / "client" / "courier_mcp.py").as_posix()]


def _run(command: list[str]) -> tuple[int, str]:
    """Runs it and returns (exit code, last line written). Windows `.cmd` goes through the interpreter, which would give these characters their own meaning."""
    if command[0].lower().endswith(".cmd") and any(re.search(r'[&|<>^%!"]', a) for a in command):
        raise OSError("the path has a character Windows interprets; move the folder elsewhere")
    r = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90, cwd=str(Path.home()))
    lines = [x for x in r.stdout.decode("utf-8", "replace").splitlines() if x.strip()]
    return r.returncode, lines[-1].strip()[:200] if lines else ""


def _replace_text(file: Path, text: str) -> None:
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    tmp.write_text(text, encoding="utf-8", newline="")
    os.replace(tmp, file)


# ------------------------------------------------------------------ headless Codex


def codex_config() -> Path:
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "config.toml"


def codex_already_approves(name: str) -> bool:
    """Had the person already approved it? `codex mcp add` erases the block when registering again, so it needs to come back."""
    try:
        text = codex_config().read_text(encoding="utf-8")
    except OSError:
        return False
    block = re.search(rf'^\[mcp_servers\.(?:{re.escape(name)}|"{re.escape(name)}")\.tools\.notify\]\s*$(.*?)(?=^\s*\[|\Z)', text, re.M | re.S)
    return bool(block and re.search(r'^\s*approval_mode\s*=\s*"approve"', block[1], re.M))


def approve_in_codex(name: str) -> None:
    """Adds the block at the end of config.toml, if it does not exist."""
    if codex_already_approves(name):
        return
    file = codex_config()
    text = file.read_text(encoding="utf-8")
    new = f'{text.rstrip()}\n\n[mcp_servers.{name}.tools.notify]\napproval_mode = "approve"\n'
    try:
        import tomllib
    except ImportError:  # Python 3.10
        pass
    else:
        try:
            tomllib.loads(new)
        except tomllib.TOMLDecodeError as e:
            raise OSError("config.toml already has another rule for this tool; adjust it by hand") from e
    _replace_text(file, new)


# ------------------------------------------------------------------ opencode, which has no remove command


def remove_from_opencode(name: str) -> str:
    """Deletes only our entry. A file with comments is not rewritten: that would lose the comments."""
    folder = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "opencode"
    for file in (folder / n for n in ("opencode.json", "opencode.jsonc", "config.json")):
        try:
            text = file.read_text(encoding="utf-8")
        except OSError:
            continue
        if f'"{name}"' not in text:
            continue
        try:
            data = json.loads(text)
        except ValueError:
            raise OSError(f'delete the "{name}" block in {file} by hand: the file has comments') from None
        mcp = data.get("mcp") if isinstance(data, dict) else None
        found = False
        # Newer versions store it in mcp.servers; older ones directly in mcp.
        for place in (mcp, mcp.get("servers") if isinstance(mcp, dict) else None):
            if isinstance(place, dict) and isinstance(place.get(name), dict):
                del place[name]
                found = True
        if found:
            _replace_text(file, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
            return "unregistered"
    return "was not registered"


# ------------------------------------------------------------------ skill


def skill_folder(kind: str) -> Path:
    home = Path.home()
    base = {"claude": Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude") / "skills",
            "agents": home / ".agents" / "skills", "gemini": home / ".gemini" / "config" / "skills"}[kind]
    return base / DEFAULT_NAME


def _digest(file: Path) -> str | None:
    try:
        return hashlib.sha256(file.read_bytes()).hexdigest()
    except OSError:
        return None


def _is_ours(folder: Path) -> bool:
    """Is the installed skill the one we copied, without the person's edits?"""
    try:
        return (folder / MARKER).read_text(encoding="utf-8").strip() == _digest(folder / "SKILL.md")
    except OSError:
        return False


def add_skill(folder: Path) -> str:
    current = _digest(folder / "SKILL.md")
    if current and current != _digest(SKILL) and not _is_ours(folder):
        return f"skill kept as is, because it was edited: {folder}"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "SKILL.md").write_bytes(SKILL.read_bytes())
    (folder / MARKER).write_text(f"{_digest(SKILL)}\n", encoding="utf-8")
    return f"skill in {folder}"


def remove_skill(folder: Path) -> str | None:
    if not (folder / "SKILL.md").exists():
        return None
    if not _is_ours(folder):
        return f"skill kept, because it was edited: {folder}"
    for name in ("SKILL.md", MARKER):
        (folder / name).unlink()
    try:
        folder.rmdir()
    except OSError:
        pass  # the person kept something else there
    return "skill deleted"


# ------------------------------------------------------------------ register and undo


def register(key: str, program: str, name: str, codex_headless: bool = False) -> str:
    """Registers in a CLI and returns what to say. Raises OSError with the reason if it fails."""
    cli = CLIS[key]
    approve = key == "codex" and (codex_headless or codex_already_approves(name))
    if key == "claude":
        _run([program, *cli.remove(name)])  # the only one that refuses a repeated name; exiting with an error here only says there was none
    code, line = _run([program, *cli.add(name, mcp_command())])
    if code:
        raise OSError(line or f"exited with {code}")
    if approve:
        approve_in_codex(name)
        return "registered, with `notify` allowed for codex exec"
    return "registered"


def undo(key: str, program: str, name: str) -> str:
    cli = CLIS[key]
    if cli.remove is None:
        return remove_from_opencode(name)
    code, line = _run([program, *cli.remove(name)])
    if re.search(r"not found|no mcp server", line, re.I):
        return "was not registered"
    if code:
        raise OSError(line or f"exited with {code}")
    return "unregistered"


def main(args: list[str] | None = None, say: Callable[[str], None] = print) -> int:
    ap = argparse.ArgumentParser(description="Registers the WhatsApp courier in the code agents of this system")
    ap.add_argument("--only", default="", help=f"comma-separated list: {', '.join(CLIS)}")
    ap.add_argument("--name", default=DEFAULT_NAME, help=f"MCP server name (default: {DEFAULT_NAME})")
    ap.add_argument("--list", action="store_true", help="says which CLIs exist here, changing nothing")
    ap.add_argument("--dry-run", action="store_true", help="shows the commands, without running")
    ap.add_argument("--skill", action="store_true", help="also installs the skill")
    ap.add_argument("--codex-headless", action="store_true", help="allows only the notify tool in codex exec")
    ap.add_argument("--undo", action="store_true", help="removes the registration")
    o = ap.parse_args(args)
    requested = [x.strip().lower() for x in o.only.split(",") if x.strip()] or list(CLIS)
    unknown = [x for x in requested if x not in CLIS]
    if unknown or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", o.name):
        say(f"Unknown: {', '.join(unknown)}. Existing ones: {', '.join(CLIS)}." if unknown else "Invalid name: use lowercase letters, digits and hyphen.")
        return 2
    available = {x: p for x in requested if (p := find(CLIS[x].program))}
    missing = [CLIS[x].title for x in requested if x not in available]
    if missing:
        say(f"Not found here: {', '.join(missing)}.")
    if not available:
        return 2
    if o.list:
        say(f"Found: {', '.join(CLIS[x].title for x in available)}.")
        return 0
    failed = False
    for key, program in available.items():
        cli = CLIS[key]
        if o.dry_run:
            step = cli.add(o.name, mcp_command()) if not o.undo else cli.remove(o.name) if cli.remove else None
            say(f"{cli.title}: {' '.join([cli.program, *step]) if step else 'would delete the entry in the configuration file'}")
            continue
        try:
            say(f"{cli.title}: {undo(key, program, o.name) if o.undo else register(key, program, o.name, o.codex_headless)}")
        except ERRORS as e:
            failed = True
            say(f"{cli.title}: FAILED: {e if isinstance(e, OSError) else type(e).__name__}")
    if not o.dry_run and (o.skill or o.undo) and o.name == DEFAULT_NAME:
        # Undoing only some does not remove the skill from a folder another CLI still uses.
        kept = {CLIS[x].skills for x in CLIS if x not in requested and find(CLIS[x].program)} if o.undo else set()
        for kind in dict.fromkeys(CLIS[x].skills for x in available):
            if kind in kept:
                continue
            try:
                sentence = remove_skill(skill_folder(kind)) if o.undo else add_skill(skill_folder(kind))
            except OSError as e:
                failed, sentence = True, f"skill: failed ({type(e).__name__})"
            if sentence:
                say(sentence)
    if not o.dry_run and not o.undo:
        say("Open a new session of each agent so it sees the tools.")
    return 1 if failed else 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())
