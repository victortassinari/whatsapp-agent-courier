# Ready-to-copy snippets

With the skill installed, these texts are optional. They make the agent remember the courier without anyone asking.

## In one project

Copy [`project.md`](project.md) into the `AGENTS.md` of the repository (Codex, opencode, Grok, Antigravity, Qwen Code) or into `CLAUDE.md` (Claude Code).
If the `CLAUDE.md` already imports the `AGENTS.md` with `@AGENTS.md`, the first one is enough.

If the repository is public or belongs to a team, prefer the global instruction: not everybody there has the courier.

## In every project

Copy [`global.md`](global.md) into the file of your user:

| Agent | File |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md`, or a file of its own at `~/.claude/rules/whatsapp-agent-courier.md` |
| Codex | `~/.codex/AGENTS.md` |
| opencode | `~/.config/opencode/AGENTS.md` |
| Grok | `~/.grok/rules/whatsapp-agent-courier.md` (it also reads `~/.claude/rules/`) |
| Antigravity | `~/.gemini/GEMINI.md` |
| Qwen Code | `~/.qwen/QWEN.md` |

Add to what already exists, without deleting the rest. Windows and WSL have separate files.
