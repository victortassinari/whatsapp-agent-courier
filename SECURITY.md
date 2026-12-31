# Security

## Reporting a vulnerability

Do not open a public issue. Use **Security > Report a vulnerability** in this GitHub repository. Tell what happens and how to repeat it, with invented
data: never send `contacts.json`, the `session` folder, a phone number, or a real message. Only the newest version gets fixes.

What matters most is anything that lets: a message arrive with more authority than the registration gives; someone off the list be read (with guests off), or a guest get more than an answer; a number, text or
login leak to logs, receipts or output; a bot token leave its file for anywhere besides Telegram; someone become the owner without the one-time code; the ElevenLabs key leave `voice.env` for anywhere besides ElevenLabs; a received file be executed; or the secret filter be skipped outside the configuration.

## What this project does not promise

- Protection against another program running as your user, agents included: it reads and writes the data folder, and **can forge a message from you**. See
  [who can write in the data folder](#who-can-write-in-the-data-folder).
- That the agent obeys `authority`. The courier computes the field; what limits what the agent can do are the agent's own permissions.
- That the filter recognizes every secret.
- Protection from what your terminal opens. On Windows use PowerShell or Git Bash, not cmd.exe, inside third-party repositories: cmd.exe looks for
  `python` and `npm` in the current folder first.
- Privacy of what is spoken. [Voice replies](docs/voice.md) start turned off. When you add a key, the text of each `speak` goes to ElevenLabs, an outside
  service, and is subject to its terms. The filter runs before, in every conversation, but do not speak passwords, client data or personal data.
- That WhatsApp accepts this use. It is not official. Telegram uses the official Bot API.
- That a Telegram chat with a bot is end-to-end encrypted. It is not: Telegram can read it.

## Who can write in the data folder

The courier checks who sent each message when it arrives from WhatsApp or Telegram. After that, the data folder (`~/.whatsapp-agent-courier`) is trusted: files there
are not signed. Whoever writes in it, as your user, can:

- put a file in `replies/` with `authority` as `owner`. `listen` and `read_replies` deliver it like a real one, so a program that takes approvals by message
  would take it as **your approval**. A file in `incoming/`, with your address, has the same effect;
- change `contacts.json`, to add a person or raise a `permission`, and `config.json`, to turn filters off or choose the program that transcribes audio, which
  the courier then runs;
- put a message in `outbox/`, signed with any agent and project.

Whoever reads it finds the login in `session/`, which is enough to use the account elsewhere.

There is no fence inside the same user: a signature would not help, because its key would be in the same place. What reduces the risk is not letting the
agents write there. The MCP tools go on working, because the MCP server writes the files, not the agent's file tools. In Claude Code, in
`~/.claude/settings.json`:

```json
{ "permissions": { "deny": ["Edit(~/.whatsapp-agent-courier/**)"] } }
```

This rule follows the [Claude Code documentation](https://code.claude.com/docs/en/permissions), read on 2026-12-31, and **was not tested here**. By that page:

- `Edit` covers every built-in tool that writes files, and the commands it recognizes in the terminal, like `sed` and `tee`. It does not stop a script that
  opens the file by itself.
- With another folder in `COURIER_DIR`, write that path with two slashes at the start: `//home/<user>/...` on Linux, `//c/...` on Windows.
- To hold scripts too there is the [sandbox](https://code.claude.com/docs/en/sandboxing), on macOS, Linux and WSL2, not on native Windows. By default its
  commands do not write outside the project, so `courier.py` in the terminal, `listen` included, stops working in it, while the MCP goes on. Its own page
  says that it is not a security boundary: a command can be run again outside it.
- Do not deny reading the whole folder: received files are in `received/`.

For what cannot be undone, confirm on the computer, not only by message. For a real separation, run the agents as another user of the system, or in a virtual
machine; there they do not reach the courier either, because this folder is how they talk to it.

## If the second phone or the computer is lost

On the phone of the second number, open WhatsApp > Linked devices and disconnect the device: the login stored on the computer stops counting. If it was
your phone, run `npm run stop` until you recover the number.

If you use Telegram, send `/revoke` to @BotFather and choose the bot: the token stored on the computer stops counting. If you lost your phone, end its session
in Telegram > Settings > Devices.

If you use voice replies, also delete the key in ElevenLabs, under Developers > API Keys (menu names may change): it is in `voice.env`, in the data folder.
That is why it should have only Text to Speech and a monthly limit.
