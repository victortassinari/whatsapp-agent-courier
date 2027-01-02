# WhatsApp Agent Courier

[Português](README.pt-BR.md)

Your coding agents message you on WhatsApp or [Telegram](docs/telegram.md) (or [Teams](docs/teams.md), new) when they finish or get stuck, and they read your reply. It works with Claude Code, Codex, opencode, Grok,
Antigravity and Qwen Code, on Windows, Linux and WSL. It runs on your computer, with no third-party server in the middle, except for
[voice replies](docs/voice.md), which start turned off. It is written to run on macOS too, but it has not been tested there yet.

> **On WhatsApp it is unofficial.** This project has no link to Meta or to WhatsApp. It uses the WhatsApp Web protocol through an open package, which the WhatsApp terms do
> not provide for: **the sending account may be restricted or banned.** It is for your own notices, in low volume, to you and a few people who accepted to
> receive them. Never for bulk messaging, advertising, or contacting people who did not ask. On
> Telegram it uses the official Bot API, which does not have this risk.

## What it looks like

```text
[Claude Code · my-shop] #k7mn
The migration passed the tests. Publish now (A) or wait for Monday (B)?
Reply here. If another question is open, start with #k7mn

                                                              B, and remind me on Monday  👍
```

The agent receives "B, and remind me on Monday", with proof that you wrote it, and keeps working. You can also:

- ask the agent to "keep listening to my WhatsApp" and send work from the phone;
- receive prints, videos and PDFs, and send photos, documents and audio;
- get [spoken answers](docs/voice.md), as voice messages, if you add an ElevenLabs key;
- put the courier in a group, with one permission per person;
- answer with [buttons](docs/telegram.md#buttons), on Telegram and Teams;
- use WhatsApp, Telegram or both, with [more than one account](docs/telegram.md#more-than-one-account);
- hear through one account that [the other lost its connection](docs/telegram.md#when-an-account-loses-its-connection);
- let [Agent Tray](https://github.com/victortassinari/agent-tray) wake the right agent for each conversation, so that nobody has to keep a session
  listening. It also keeps your agent terminals one click away.

## Install

You need [Node 22.16 or newer](https://nodejs.org/), [Python 3.10 or newer](https://www.python.org/downloads/) and, for
WhatsApp, **a second number**, for sending only. A prepaid SIM works. Telegram needs no number: a free bot does it.

```bash
git clone https://github.com/victortassinari/whatsapp-agent-courier.git
cd whatsapp-agent-courier
npm ci
npm run setup
```

The last command asks whether you want WhatsApp or Telegram, and runs the rest. On WhatsApp it asks for the two numbers, shows an 8-character code for you to type on the second number's phone, sends a test message,
helps you register groups, and records the courier in the agents it finds. Running it again breaks nothing: what is ready is kept.

**Write every number with `+` and the country code**, like `+55 11 90000-0000` or `+1 200 000-0000`. The courier never guesses the country: it shows how
it understood each number and saves only after you confirm. A wrong number would give a stranger your authority over the agents.

**Telegram**, alone or besides WhatsApp: `npm run telegram`. You create a bot with @BotFather, paste its token (it does not show on the screen) and open a
link on your phone. See [docs/telegram.md](docs/telegram.md).

**Microsoft Teams**: `npm run teams`. You log in with your work account in the browser, and it registers a new bot in the organization you confirm. It was not
tested with a real bot yet. See [docs/teams.md](docs/teams.md).

**Why a second number?** A message to yourself does not ring the phone. The courier would have access to all your conversations. And if WhatsApp
restricts an account, let it not be yours.

**Using WSL?** Clone into your Windows folder and install from Windows. Then, inside WSL, only register the agents there, in the same folder through
`/mnt/c`: `python3 client/register.py --skill`.

**Having an agent install it for you?** Tell it to read [docs/install-with-agent.md](docs/install-with-agent.md).

**Already used the previous version, called aviso-whatsapp?** The login and the list carry over: see [docs/migrate.md](docs/migrate.md).

## Use

Open a new agent session and ask: "notify me on WhatsApp when you finish", or "on Telegram". On the phone:

- **One open question:** just answer. **More than one:** start with the tag (`#k7mn yes`) or reply by quoting the message.
- **Talking to an agent that asked nothing:** start with the project or agent name: `my-shop: go ahead and publish`.
- 👍 means "it arrived complete". With [Agent Tray](https://github.com/victortassinari/agent-tray), it becomes 👀 when the agent has really read it, and ✅ when it
  finished or answered (👌 on Telegram, where bots cannot use ✅).

From the terminal it is the same:

```bash
npm run courier -- notify "the migration is done"
npm run courier -- ask "should I go with option B?" --timeout 600
npm run courier -- send screenshot.png --caption "how it came out"
npm run courier -- speak "the migration is done"      # voice message, after you set up a key
```

From another folder: `npm --prefix <courier folder> run courier -- ...`. Without npm: `python client/courier.py ...` on Windows and
`python3 client/courier.py ...` on macOS, Linux and WSL. For an agent to keep listening, always use this second form, with `listen`: opened through npm,
the listener would not notice that the agent closed.

**On Windows, use PowerShell or Git Bash, not cmd.exe, inside third-party repositories.** cmd.exe runs a program planted in the current folder before the
real one, so a `python.exe` or an `npm.cmd` inside a cloned repository would run in its place. The courier itself never opens a program by bare name, but
the first command is found by your terminal.

| Command | What it does |
| --- | --- |
| `npm run setup` | guided install; also checks what is missing |
| `npm run telegram` | sets up a Telegram bot, and registers groups and people there ([how](docs/telegram.md)) |
| `npm run teams` | registers a Microsoft Teams bot, and groups and people there ([how](docs/teams.md)) |
| `npm run use -- [account]` | chooses the account the notices go through; without a name, shows the accounts |
| `npm run doctor` | says if login, target and conversations are right, without sending anything |
| `npm run start`, `npm run stop` | runs in this terminal; stops, and the agents do not restart it by themselves |
| `npm run groups` | shows the groups of the second number, with the id |
| `npm run create-group -- <alias> <project> "<name>"` | creates a group with only you in it, as an admin, and adds it to `contacts.json` |
| `npm run add-members -- <alias>` | puts in the group whoever is in its `participants` and is not there yet |
| `npm run make-admin -- <alias> [person]` | makes someone an admin of the group; without the person, you |
| `npm run group-picture -- <alias> "<image>"` | changes the photo of the group |
| `npm run group-invite -- <alias>` | shows the invite link of the group; it is sent to nobody |
| `npm run courier -- <command>` | notify, ask, send, speak, read, accounts, conversations and status from the terminal |
| `npm run register`, `npm run unregister` | adds the courier to the agents and takes it out ([details](docs/agents.md)) |
| `npm run pair`, `npm run target` | changes the login; confirms a new destination number |
| `npm run update` | updates the package that talks to WhatsApp, tests, and rolls back if something fails |
| `npm run migrate` | copies an old data folder to the new contract, leaving the old folder untouched |

For the agent to know when to notify and when not to, install the [skill](skill/README.md) (`npm run register -- --skill`) or copy one of the
[ready snippets](snippets/README.md). The full manual is in [docs/reference.md](docs/reference.md).

## Voice replies

Off by default. With your own ElevenLabs key, the agent can answer with a voice message: when you ask for audio, or always, in the conversations you list
in `replyWithVoice`. **The spoken text goes to ElevenLabs**, which charges per character. Create a key with only Text to Speech and a monthly limit, copy
`voice.env.example` to the data folder as `voice.env`, and fill in the key and the ID of a voice. The steps, the price and the care to take are in
[docs/voice.md](docs/voice.md).

## How it works

```mermaid
flowchart LR
  A["Coding agents<br/>(Windows, Linux, WSL or macOS)"] -- "MCP or terminal" --> C["Python client"]
  C -- "files in the data folder" --> K["Node courier<br/>queue, limits, permissions, filter"]
  K -- "files in the data folder" --> C
  K <-- "second-number connection" --> W["WhatsApp servers"]
  K <-- "official Bot API" --> T["Telegram servers"]
  T <--> V
  T <--> G
  W <--> V["Your phone"]
  W <--> G["Groups and people<br/>from your list"]
```

The courier stays connected as a device of the second number, with no browser, through the [baileys](https://github.com/WhiskeySockets/Baileys) package.
The agents talk to it through files: there is no open network port. If it is stopped, the first notice starts it. The agent only says "Sent" after the
WhatsApp or Telegram server confirms it took the message.

## Safety and privacy

- **Who sends is the number, not the text.** Each message reaches the agent with an `authority` field, computed from the number the WhatsApp server
  reports or, on Telegram, from the numeric user id (on Teams, the Entra id), never from the @username, the e-mail or the name. Writing "I am the owner" changes nothing. A forwarded message, or one from an author with no proof, arrives as information, not as a request.
- **Only people on the list.** A message from a conversation that is not in `contacts.json` is dropped without being written, unless you turn
  on [guests](docs/telegram.md#guests-people-who-are-not-registered), which start off. In a group on the list, a
  message from someone unregistered arrives as "unknown". Each person has one permission: `read` (the default) or `execute`.
- **A secret filter on every conversation**, yours included: known keys, tokens, passwords and CPFs are refused, and credential files too. It is a net,
  not a guarantee: images, PDFs and ZIPs are not checked inside.
- **The agent sees aliases, not numbers.** Logs, receipts and state also carry no number. A mention of someone arrives as `@alias`, or `@unknown`. The
  exception is a number that a person types inside the message, or in a file name: that is content, and it passes as it came.
- **Where numbers live on disk:** in `contacts.json`, in the login (`session/`) and, for a few moments, in `incoming/`, which keeps each message with the
  address of who wrote it until it is delivered. The exact list is in [what stays on disk](docs/reference.md#what-stays-on-disk).
- **A received file is never executed.** Audio becomes text only if you configure a program of your own computer for that.
- **Voice replies send the spoken text to ElevenLabs**, and only that. Without `voice.env`, nothing goes there. A text that looks like a secret is refused
  first, in every conversation.
- **The data folder counts as a password.** `~/.whatsapp-agent-courier` holds the login of the second number and the bot token: whoever copies it reads and writes as them.
  Do not sync it.
- **Whoever uses your WhatsApp commands your agents.** Turn on two-step verification and check "Linked devices".

Also read [SECURITY.md](SECURITY.md) and the [known risks](docs/reference.md#risks).

## Limits and quiet hours

| Default | Value |
| --- | --- |
| messages per day | no limit; set `dailyLimit` to have one |
| gap between them | 20 seconds |
| quiet hours | 22:00 to 07:00; only answers and what is urgent pass |
| same text repeated within 30 minutes | not sent again, unless it is urgent now and the first one was not |

They count for each account apart, and change in `config.json`, in the data folder ([how](docs/reference.md#limits)). They protect the account: do not raise them without a reason.

## Common problems

| What happens | What to do |
| --- | --- |
| "needs + and the country code" | write the number like `+55 11 90000-0000`, also inside `contacts.json` |
| the code does not appear, or it expired | check the sending number, wait a few minutes and run `npm run setup` again |
| it connected, but nothing arrives | `npm run doctor` says what is missing. Is it quiet hours? |
| it arrives, but the phone does not ring | save the second number in your contacts, with notifications on |
| "the device was disconnected" | WhatsApp does this after 14 days without opening the app on the second phone. `npm run pair` |
| the agent does not see the tools | open a new session; check with `npm run register -- --list` |
| `codex exec` answers "interactive approval is unavailable" | [release for this tool only](docs/agents.md#codex-headless), optional |
| `claude -p` does not use the tool | add `--allowedTools mcp__whatsapp-agent-courier__notify` |
| in a Telegram group, the bot does not hear what people write | privacy mode: [how to change it](docs/telegram.md#groups) |
| `version_refused` in `status` | `npm run stop` and `npm run update` |

## Uninstall

1. `npm run unregister` (on WSL, also `python3 client/register.py --undo`)
2. `npm run stop`
3. On the second phone: WhatsApp > Linked devices > tap the device > Disconnect
4. On Telegram: @BotFather > /mybots > choose the bot > Delete Bot. On Teams: dev.teams.microsoft.com > Apps > the bot > Delete
5. Delete the data folder (`~/.whatsapp-agent-courier`) and this folder. The data folder has the logins, the numbers and the received files
6. If you used voice replies, delete the key in ElevenLabs

## License

[MIT](LICENSE). The [baileys](https://github.com/WhiskeySockets/Baileys) package is also MIT, by Rajeh Taher/WhiskeySockets. The licenses of the other
dependencies are in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). WhatsApp is a Meta trademark and Telegram belongs to Telegram, mentioned here
only to say what the project works with.

Want to help? Read [CONTRIBUTING.md](CONTRIBUTING.md).
