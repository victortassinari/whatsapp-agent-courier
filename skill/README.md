# Install the skill

The shortest way is `npm run register -- --skill` (on WSL, `python3 client/register.py --skill`). It copies `SKILL.md` into the folders of the agents it
finds, and running it again updates the copy. A copy that you edited is never swapped or deleted.

By hand, copy `SKILL.md` into a folder called `whatsapp-agent-courier`:

| Agent | Where |
| --- | --- |
| Claude Code | `~/.claude/skills/whatsapp-agent-courier/SKILL.md` |
| Codex, opencode, Grok, Qwen Code | `~/.agents/skills/whatsapp-agent-courier/SKILL.md` |
| Antigravity | `~/.gemini/config/skills/whatsapp-agent-courier/SKILL.md` |

On Windows, `~` is your user folder. WSL has its own, separate.

An agent that does not read skills works just the same: the main rules already go in the MCP instructions. To reinforce them, use the short texts in
[`snippets/`](../snippets/README.md).
