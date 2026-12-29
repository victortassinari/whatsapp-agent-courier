# Register with the agents

```bash
npm run register                        # in every agent found
npm run register -- --skill             # and installs the skill that teaches how to use it
npm run register -- --only claude,codex # only in these
npm run register -- --list              # says which agents exist, without changing anything
npm run register -- --dry-run           # shows the commands, without running them
npm run unregister                      # undoes
```

Without Node, as on WSL, it is the same program: `python3 client/register.py`, with the same options. **Windows and WSL have separate configurations:**
run it once in each. On Windows use PowerShell or Git Bash, not cmd.exe, inside third-party repositories. On WSL, Windows programs that appear in PATH are ignored.

The registration is at user level and counts for every project. Each agent's own `mcp add` writes it, and running again only updates. Open a new session
afterwards. No approval is turned off.

## By hand

Replace `<python>` and `<folder>` with full paths.

```bash
claude   mcp add -s user whatsapp-agent-courier -- <python> <folder>/client/courier_mcp.py
codex    mcp add whatsapp-agent-courier -- <python> <folder>/client/courier_mcp.py
opencode mcp add --global whatsapp-agent-courier -- <python> <folder>/client/courier_mcp.py
grok     mcp add -s user -e COURIER_AGENT=Grok whatsapp-agent-courier -- <python> <folder>/client/courier_mcp.py
agy      mcp add whatsapp-agent-courier -- <python> <folder>/client/courier_mcp.py
qwen     mcp add -s user whatsapp-agent-courier <python> <folder>/client/courier_mcp.py
```

Grok gets the fixed name because it introduces itself to the MCP as another program, and the message would come out signed wrong. In any agent,
`COURIER_AGENT` and `COURIER_PROJECT` change the names that appear in the message.

To undo: `claude mcp remove whatsapp-agent-courier -s user`, `codex mcp remove whatsapp-agent-courier`, `grok mcp remove -s user whatsapp-agent-courier`,
`agy mcp remove whatsapp-agent-courier`, `qwen mcp remove -s user whatsapp-agent-courier`. opencode has no remove command: delete the
`whatsapp-agent-courier` block in `~/.config/opencode/opencode.json`. If the file has comments, `npm run unregister` also asks you to do that, so as not to
erase them.

## Running headless

In an agent with no screen there is nobody to ask for approval.

### Codex headless

`codex exec` cancels the tool with "interactive approval is unavailable in exec mode". If you want it to notify anyway:

```bash
npm run register -- --only codex --codex-headless
```

This adds to `~/.codex/config.toml`:

```toml
[mcp_servers.whatsapp-agent-courier.tools.notify]
approval_mode = "approve"
```

It applies only to `notify`, and only from this server ([Codex documentation](https://learn.chatgpt.com/docs/config-file/config-reference)). The other
approvals stay as they are. `npm run unregister` also removes the release: `codex mcp remove` deletes the server with everything in its `tools`, including
what you had added (checked on Codex 0.177.4). It is optional because, with it, Codex can send a message without asking you; the courier still applies
limit, quiet hours and filter.

### Claude Code headless

```bash
claude -p "..." --allowedTools mcp__whatsapp-agent-courier__notify
```

To let it answer [by voice](voice.md) too, also allow `mcp__whatsapp-agent-courier__speak`. Each call is paid.

### Light models that forget the text

Some smaller models call `notify` without the `text` field. The tool answers with the right example, and usually it gets it right the second time. Writing
"call `notify` with the `text` argument" in the request solves it.

## Waiting longer for an answer

`ask` waits 50 seconds by default, and an answer that arrives later shows up in `read_replies`. Codex cuts tools at 60 seconds. To wait longer there, put
`tool_timeout_sec = 1900` inside `[mcp_servers.whatsapp-agent-courier]`, in `config.toml`.
