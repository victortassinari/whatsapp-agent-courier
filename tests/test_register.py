#!/usr/bin/env python3
"""Tests for registering in agents and choosing the data folder. The home is always temporary: no real configuration is read or changed.

  python tests/test_register.py
"""
from __future__ import annotations

import contextlib
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(os.path.abspath(__file__)).parent.parent
sys.path.insert(0, str(ROOT / "client"))
import core  # noqa: E402
import register  # noqa: E402

NAME = register.DEFAULT_NAME
APPROVAL = f'[mcp_servers.{NAME}.tools.notify]\napproval_mode = "approve"\n'


class FakeCli:
    """Imitates what each real CLI did in an isolated folder: repeated name, removing what does not exist and the block Codex erases on rewrite."""

    def __init__(self) -> None:
        self.registrations: dict[str, dict[str, list[str]]] = {}
        self.calls: list[list[str]] = []
        self.broken: str | None = None

    def run(self, command: list[str]) -> tuple[int, str]:
        self.calls.append(command)
        program, _, action, *rest = command
        own = self.registrations.setdefault(program, {})
        if program == self.broken:
            return 1, "broken configuration, café"
        name = next(x for x in rest if x.startswith(("whatsapp-agent-courier", "carteiro", "aviso")))
        if program == "codex":
            self._codex(action, name)
        if action == "remove":
            return (0, "Removed") if own.pop(name, None) else (0 if program in ("codex", "qwen") else 1, f'No MCP server named "{name}" found')
        if program == "claude" and name in own:
            return 1, f"MCP server {name} already exists in user config"
        own[name] = rest
        return 0, "Added"

    @staticmethod
    def _codex(action: str, name: str) -> None:
        file = register.codex_config()
        file.parent.mkdir(parents=True, exist_ok=True)
        text = file.read_text(encoding="utf-8") if file.exists() else ""
        text = text.split(f"[mcp_servers.{name}]")[0].rstrip() + "\n"
        file.write_text(text + (f'\n[mcp_servers.{name}]\ncommand = "python"\n' if action == "add" else ""), encoding="utf-8")


class Registration(unittest.TestCase):
    def setUp(self) -> None:
        self.home = Path(tempfile.mkdtemp(prefix="courier-test-"))
        self.addCleanup(shutil.rmtree, self.home, ignore_errors=True)
        clean = {k: v for k, v in os.environ.items() if k not in ("CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "GROK_HOME")}
        p = mock.patch.dict(os.environ, {**clean, "HOME": str(self.home), "USERPROFILE": str(self.home)}, clear=True)
        p.start()
        self.addCleanup(p.stop)
        self.assertEqual(Path.home(), self.home)
        self.cli = FakeCli()
        self.existing = {c.program for c in register.CLIS.values()}
        for target, add in (("find", lambda x: x if x in self.existing else None), ("_run", self.cli.run)):
            m = mock.patch.object(register, target, add)
            m.start()
            self.addCleanup(m.stop)
        self.said: list[str] = []

    def run_cli(self, *args: str) -> int:
        self.said = []
        return register.main(list(args), self.said.append)

    def test_registers_in_all_and_again_does_not_break(self) -> None:
        for _ in range(2):
            self.assertEqual(self.run_cli(), 0, self.said)
            for program in self.existing:
                self.assertEqual(list(self.cli.registrations[program]), [NAME], program)
        python, script = register.mcp_command()
        self.assertTrue(os.path.isabs(python) and os.path.isfile(script))
        for program in self.existing:
            self.assertEqual(self.cli.registrations[program][NAME][-2:], [python, script])
        self.assertIn("COURIER_AGENT=Grok", self.cli.registrations["grok"][NAME])
        # Nothing that turns off approvals in general.
        self.assertNotRegex(json.dumps(self.cli.calls), r"--trust|yolo|bypass|dangerously")

    def test_only_the_existing_and_requested_ones(self) -> None:
        self.existing = {"codex", "grok"}
        self.assertEqual(self.run_cli(), 0)
        self.assertEqual(set(self.cli.registrations), {"codex", "grok"})
        self.assertIn("Claude Code", self.said[0])
        self.cli.registrations.clear()
        self.assertEqual(self.run_cli("--only", "grok"), 0)
        self.assertEqual(set(self.cli.registrations), {"grok"})
        self.assertEqual(self.run_cli("--only", "other"), 2)
        self.assertEqual(self.run_cli("--name", "x; rm"), 2)
        self.existing = set()
        self.assertEqual(self.run_cli(), 2)

    def test_list_and_dry_run_change_nothing(self) -> None:
        self.assertEqual((self.run_cli("--list"), self.run_cli("--dry-run"), self.run_cli("--dry-run", "--undo", "--skill")), (0, 0, 0))
        self.assertEqual((self.cli.calls, list(self.home.iterdir())), ([], []))

    def test_one_failure_does_not_stop_the_others(self) -> None:
        self.cli.broken = "codex"
        self.assertEqual(self.run_cli(), 1)
        self.assertTrue(any("Codex: FAILED: broken configuration, café" in x for x in self.said), self.said)
        self.assertIn(NAME, self.cli.registrations["qwen"])

    def test_codex_headless_is_optional_and_only_for_notify(self) -> None:
        file = register.codex_config()
        file.parent.mkdir(parents=True)
        file.write_text('model = "x"\napproval_policy = "on-request"\n', encoding="utf-8")
        self.run_cli("--only", "codex")
        self.assertNotIn("approval_mode", file.read_text(encoding="utf-8"))
        for args in (["--codex-headless"], ["--codex-headless"], []):  # the last one: registering again keeps the choice
            self.assertEqual(self.run_cli("--only", "codex", *args), 0, self.said)
            text = file.read_text(encoding="utf-8")
            self.assertEqual(text.count(APPROVAL), 1, text)
            self.assertIn('approval_policy = "on-request"', text)
        self.assertEqual(self.run_cli("--only", "codex", "--undo"), 0)
        self.assertNotIn(NAME, file.read_text(encoding="utf-8"))

    def test_undo_in_opencode_only_removes_our_entry(self) -> None:
        folder = self.home / ".config" / "opencode"
        folder.mkdir(parents=True)
        file = folder / "opencode.json"
        other = {"type": "local", "command": ["x"]}
        for mcp in ({"servers": {NAME: other, "other": other}}, {NAME: other, "other": other}):
            file.write_text(json.dumps({"theme": "café", "mcp": mcp}), encoding="utf-8")
            self.assertEqual(self.run_cli("--only", "opencode", "--undo"), 0, self.said)
            text = file.read_text(encoding="utf-8")
            self.assertNotIn(NAME, text)
            self.assertIn('"other"', text)
            self.assertIn("café", text)
        self.assertEqual(self.run_cli("--only", "opencode", "--undo"), 0)
        self.assertIn("was not registered", self.said[0])
        with_comment = f'{{ // mine\n "mcp": {{ "{NAME}": {{}} }} }}'
        file.write_text(with_comment, encoding="utf-8")
        self.assertEqual(self.run_cli("--only", "opencode", "--undo"), 1)
        self.assertEqual(file.read_text(encoding="utf-8"), with_comment)

    def test_undo_all_and_the_old_name(self) -> None:
        self.run_cli()
        self.assertEqual(self.run_cli("--undo"), 0, self.said)
        self.assertEqual(self.run_cli("--undo"), 0, self.said)
        self.assertTrue(all(not v for k, v in self.cli.registrations.items() if k != "opencode"), self.cli.registrations)
        self.run_cli("--name", "aviso-whatsapp")
        self.run_cli()
        self.run_cli("--undo", "--name", "aviso-whatsapp")
        self.assertEqual(list(self.cli.registrations["claude"]), [NAME])

    def test_skill_updates_copy_but_never_edited_one(self) -> None:
        self.assertEqual(self.run_cli("--skill"), 0)
        copies = [register.skill_folder(t) / "SKILL.md" for t in ("claude", "agents", "gemini")]
        for copy in copies:
            self.assertEqual(copy.read_bytes(), register.SKILL.read_bytes())
        # Our copy, from an earlier version: updated.
        copies[0].write_text("old version", encoding="utf-8")
        (copies[0].parent / register.MARKER).write_text(register._digest(copies[0]), encoding="utf-8")
        copies[1].write_text("my edit, café", encoding="utf-8")
        self.run_cli("--skill")
        self.assertEqual(copies[0].read_bytes(), register.SKILL.read_bytes())
        self.assertEqual(copies[1].read_text(encoding="utf-8"), "my edit, café")
        # Undoing only in Codex leaves the folder the others use.
        self.run_cli("--undo", "--only", "codex")
        self.assertTrue(copies[1].exists())
        self.run_cli("--undo")
        self.assertEqual([c.parent.exists() for c in copies], [False, True, False])

    def test_skill_has_the_format_agents_read(self) -> None:
        text = register.SKILL.read_text(encoding="utf-8")
        _, head, body = text.split("---\n", 2)
        fields = dict(x.split(": ", 1) for x in head.strip().splitlines())
        self.assertEqual(fields["name"], NAME)
        self.assertLessEqual(len(fields["description"]), 1024)
        for f in ("notify", "ask", "send_file", "read_replies", "status", "listen"):
            self.assertIn(f"`{f}", body)


class RealCommand(unittest.TestCase):
    """A real program, on PATH, called through the path the registry uses."""

    def setUp(self) -> None:
        self.folder = Path(tempfile.mkdtemp(prefix="courier-test-"))
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.bin = self.folder / "bin"
        self.bin.mkdir()
        if sys.platform == "win32":
            (self.bin / "grok.cmd").write_text("@echo off\r\necho [%1] [%2]\r\nexit /b 3\r\n", encoding="ascii")
        else:
            (self.bin / "grok").write_text('#!/bin/sh\necho "[$1] [$2]"\nexit 3\n', encoding="ascii")
            (self.bin / "grok").chmod(0o755)

    def test_finds_and_runs_with_space_in_argument(self) -> None:
        with mock.patch.dict(os.environ, {"PATH": str(self.bin)}):
            program = register.find("grok")
            self.assertIsNone(register.find("codex"))
        self.assertEqual(Path(program).parent, self.bin)
        code, line = register._run([program, "mcp", "with space"])
        self.assertEqual(code, 3)
        self.assertTrue(line.startswith("[mcp] ["), line)

    def test_cmd_refuses_what_windows_would_interpret(self) -> None:
        for bad in ("a&calc", "%PATH%", 'a"b', "a|b"):
            with self.assertRaises(OSError):
                register._run(["x.cmd", bad])

    def test_in_wsl_windows_programs_are_left_out(self) -> None:
        with mock.patch.object(core, "in_wsl", return_value=True), mock.patch.object(core, "find_program") as find, \
                mock.patch.dict(os.environ, {"PATH": os.pathsep.join(["/usr/bin", "/mnt/c/npm", "/mnt/data/bin"])}):
            seen = []
            find.side_effect = lambda _name: seen.append(os.environ["PATH"])
            register.find("qwen")
            if os.pathsep == ":":  # on Windows the separator is different, but the cut is the same
                self.assertEqual(seen[0], "/usr/bin:/mnt/data/bin")
            self.assertNotIn("/mnt/c/npm", seen[0])
            self.assertIn("/mnt/c/npm", os.environ["PATH"], "PATH comes back as it was")


class Folder(unittest.TestCase):
    """The data folder is always the new one; the old folders are not picked automatically."""

    def test_old_folder_is_not_picked_automatically(self) -> None:
        with tempfile.TemporaryDirectory(prefix="courier-test-") as tmp:
            home = Path(tmp)
            new, old = (home / n for n in (core.DATA_FOLDER, ".carteiro-whatsapp"))
            clean = {k: v for k, v in os.environ.items() if k != "COURIER_DIR"}
            with mock.patch.object(core, "in_wsl", return_value=False), mock.patch.dict(os.environ, clean, clear=True), \
                    mock.patch.object(core.Path, "home", return_value=home):
                self.assertEqual(core.data_dir(), new)
                old.mkdir()
                self.assertEqual(core.data_dir(), new)
                (old / "contacts.json").write_text("{}", encoding="utf-8")
                self.assertEqual(core.data_dir(), new)
                new.mkdir()
                self.assertEqual(core.data_dir(), new)
                (new / "contacts.json").write_text("{}", encoding="utf-8")
                self.assertEqual(core.data_dir(), new)
                os.environ["COURIER_DIR"] = str(home / "chosen")
                self.assertEqual(core.data_dir(), home / "chosen")

    def test_in_wsl_folder_follows_repository_disk(self) -> None:
        outside = {k: v for k, v in os.environ.items() if k != "COURIER_DIR"}
        cases = ((("/", "mnt", "c", "Users", "example", "courier"), True), (("/", "home", "example", "courier"), False))
        for parts, windows in cases:
            with mock.patch.object(core, "in_wsl", return_value=True), mock.patch.object(core, "ROOT", Path(*parts)), \
                    mock.patch.dict(os.environ, outside, clear=True):
                self.assertEqual(core.uses_windows(), windows)
                expected = Path(*parts[:5]) / core.DATA_FOLDER if windows else Path.home() / core.DATA_FOLDER
                self.assertEqual(core.data_dir(), expected)


if __name__ == "__main__":
    with contextlib.suppress(AttributeError):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    unittest.main(verbosity=2)
