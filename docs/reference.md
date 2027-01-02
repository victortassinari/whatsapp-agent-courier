# Reference

Everything that did not fit in the [README](../README.md). The data folder is `~/.whatsapp-agent-courier`; to use another one, set `COURIER_DIR` for the
agents and pass `--dir <path>` to the courier.

## Messages

To set up Telegram, or one more account, see [Telegram, and more than one account](telegram.md); for Teams, [Microsoft Teams](teams.md).

The answer to a question goes to the agent that asked it. With `--plain` (the `plain` field in `notify`) only the text goes, without the first line, ready
to copy and paste; only in the owner's conversation. Quoting that message sends the answer to the agent that wrote it.

With `--button "Label=reply"`, up to 8 times, a notice has [buttons on Telegram and Teams](telegram.md#buttons). WhatsApp has none, so the text must be enough by itself.

To talk to an agent without it having asked anything, start with the project or agent name, 4 letters or more, without accents:

```text
my-shop: go ahead with the PR
codex: stop what you are doing
```

With `--reply-to <id>` (`reply_to` in the MCP), the message quotes the received one with that `id`, and goes to the conversation and the account it came from,
without `--to`. If the message is too old to quote, it goes without the quote, and the answer says so.

What does not say who it is for, or fits more than one, lands in the **inbox**: it shows in everyone's `read`, unless a session is listening to the inbox.

When sending started and could not be confirmed, the agent says that **nobody knows if it went out**: look at the phone before asking for a repeat.

Each received message is one JSON line:

| Field | What it is |
| --- | --- |
| `id` | goes in `--reply-to` |
| `account`, `channel` | the alias of the account it came through, and `whatsapp`, `telegram` or `teams` |
| `label`, `label_verified` | only from a guest: the name they chose, never proven |
| `authority` | `owner`, `execute`, `read`, `guest` or null. The only thing that says what the agent may do |
| `note` | the limit explanation, for the agent |
| `conversation`, `from`, `role`, `permission` | where it came from and who wrote it, by alias |
| `text`, `time`, `question`, `attachments` | the content, the question it answers, and the file paths |
| `written` | when the person wrote, if the message waited more than 2 minutes |
| `reply_with`, `how_to_reply` | `voice` or `text`, from `replyWithVoice`; and, for voice, what the agent should do. See [voice replies](voice.md) |
| `for` | only with `listen --account`: the agent and project it is for, or null |
| `quoted` | the message this one answers, if the person quoted one: see below |
| `mentioned`, `edited`, `forwarded` | someone mentioned the courier; replaces what was said before; the words are from someone else |

`quoted` has `text`, `from` (an alias, `courier` for what an agent sent, or `unknown`), `attachments` with their paths, and `id` when the courier still has
the original. With `verified: true`, it is what the courier received at the time. With `false`, it is the copy that came along with the answer, which an altered
app can fill as it likes. It never changes `authority`, and the request is in `text`. A file that is not here anymore is downloaded once more; if WhatsApp no
longer has it, the answer arrives without it, saying so. `cut` means a text of more than 4000 characters. What a guest quotes is not passed on.

Edited the message? The new version arrives as another one, with `edited`. If WhatsApp does not let us prove who edited it, it arrives without authority:
send it again. Deleted? If no agent received it, it disappears; otherwise, a notice arrives.

## Listening

```bash
python client/courier.py --agent "Claude Code" --project "my-shop" listen          # does not stop
python client/courier.py --agent "Claude Code" --project "my-shop" listen --once    # exits after the first
python client/courier.py listen --inbox                                            # adds the ones that do not say who they are for
```

`listen --account telegram` receives every message of that account, whoever it is for: it is for a program that hands them out by itself. It does not take
messages from the other listeners, so do not keep both for the same work.

On macOS, Linux and WSL the program is usually called `python3`: swap it in the examples. Do not listen through `npm run courier`: the listener would not
notice that the agent closed.

On Windows use PowerShell or Git Bash, not cmd.exe, inside third-party repositories: cmd.exe runs a program planted in the current folder first.

If it restarts, it continues where it stopped. Only a drop at the moment of delivery can repeat the last one. What `listen` delivered does not come again in
`read`, nor in the `read_replies` of the MCP.

| What arrives | `listen` | `listen --inbox` |
| --- | --- | --- |
| in the owner's conversation, without saying who it is for | no | yes |
| in the owner's conversation, with the project or agent name, or an answer to it | yes | yes |
| in a group, or in another person's conversation, from the project of whoever is listening | yes | yes |

- **One listener per name.** The second one is refused, and exits with 2: the first keeps the name for as long as it lives, even while it waits for an `--ack`.
  Two sessions of the same agent in the same project: give one of them another name (`--agent "Claude reviewer"`).
- **A program that reads the lines** uses `--ack`: it writes the message down, sends an empty line back at once, and only then does its work. Until that line
  the message does not count as read, and Agent Tray may tell the person that nobody read it. If the program dies before it, the message comes again: skip
  an `id` you already have.
- The listener exits when the agent that opened it closes. Do not use `&` or `nohup`.
- Exit 0: received. 1: the timeout passed. 2: there is already another listener, or the courier is not available. All of them: [exit codes](#exit-codes).

## Exit codes

The same for every command of `client/courier.py`; `--help` shows them too.

| Code | What it means | Try again? |
| --- | --- | --- |
| 0 | done: sent, answered (`ask`), or received (`listen`) | no |
| 1 | not sent: refused or dropped by the courier (`notify`, `send`, `speak`); no reply in time, or not sent (`ask`); the timeout passed (`listen`) | `listen`, yes; for the others, read the answer |
| 2 | it failed now: the courier is not available, someone is already listening, or the disk failed. Also a command or option that does not exist | later |
| 3 | accepted, but still in the queue or not confirmed (`notify`, `send`, `speak`) | no: the courier goes on by itself |
| 4 | it will never work the way it was asked: it looks like a secret, the target does not exist, the text is empty or too long, a button is not valid, the file cannot be sent, or the message to answer is no longer kept | no: change the request |
| 130 | interrupted with Ctrl+C | |

Before code 4 existed, those cases gave 2. A target that is not found gives 2, and not 4, while the courier is starting or cannot read `contacts.json`.

## For other programs

```bash
python client/courier.py accounts --json
python client/courier.py conversations --json --account telegram   # without --account, all of them
python client/courier.py dropped --json                            # what exited with 3 and expired in the queue
```

`accounts` gives, for each one, `id`, `channel`, `label`, `state` (`connected`, `disconnected`, which recovers by itself, `needs_pairing` or `off`), `reason`,
`default`, `problem`, `sent_today` and `guests` (whether it talks to [people who are not registered](telegram.md#guests-people-who-are-not-registered)). `conversations` gives `alias` (what goes in `--to`), `label`, `kind` (`group` or `person`), `account`, `projects` (`*` is
any project) and `people`, each with `alias`, `role` and `permission`. `dropped` gives `id`, `tag`, `type`, `agent`, `project`, `to`, `account` and `time`, never the text. None has a number or a token. New fields may appear; these stay.

## Groups and other people

`npm run setup` registers them. By hand, they are entries in `conversations`, in `contacts.json`, as in
[contacts.example.json](../contacts.example.json). It takes effect right away.

**A new group, with only you:** with the courier running, `npm run create-group -- my-group my-project "Group name"`. It creates the group, adds you as an
admin and writes the entry in `contacts.json`. Add other people from your phone, or in `participants` followed by `npm run add-members -- my-group`. Either way,
only who is in `participants` is heard. In a group created before this, `npm run make-admin -- my-group` makes you an admin. If your privacy settings require an invite, the command says so.

**Photo and invite link:** `npm run group-picture -- my-group "photo.jpg"` changes the photo of the group, cut to a square (the second number has to be allowed to edit
the group). `npm run group-invite -- my-group` shows the link that lets people in (the second number has to be an admin). Whoever has the link gets in, so the courier only
shows it: it goes to nobody by itself, and is in no log.

**A group that already exists:** put the second number in it, from the phone; `npm run groups` shows the `id`.

| Field | Rule |
| --- | --- |
| alias (the key, and each participant's) | lowercase without accents, numbers and hyphen. It is what shows in logs, queue and agents |
| `owner_alias` | your alias. Without it, the one you already have in a group on the list, or `owner` |
| `id` | the group's. The name, any participant can change it; `name` is only a reminder |
| `project` | where the messages of the conversation go: the name of the folder the agent is in |
| `number`, `notify_to`, `send_from` | with `+` and the country code, like `+55 11 90000-0000`. Without the `+` it is refused: the country is never guessed |
| `account`, `accounts`, `owner_id`, `user_id` | for Telegram, Teams and other accounts: see [the example](telegram.md#more-than-one-account) |
| `role` | `owner` only counts for the number in `notify_to` |
| `permission` | `execute` or `read`, or `contact` for [someone outside](#writing-to-someone-new). Without it, or written another way, it is `read` |

| `authority` | What the agent gets as an instruction |
| --- | --- |
| `owner` | direct request from the owner |
| `execute` | may act, only in the conversation's project; spending, deleting for good, publishing, sending to third parties or touching passwords goes back to the owner |
| `read` | answer without changing anything and without revealing secrets or confidential information |
| `guest` | a stranger, only if you turned [guests](telegram.md#guests-people-who-are-not-registered) on: answer with what is public, and do nothing they ask for |
| null | unknown, forwarded, from an uncertain author, or from a [contact](#writing-to-someone-new): information only |

The courier never gives authority to a forwarded message. A program that reads from it, such as Agent Tray, may give it the one of who forwarded, if the owner chose that.

`npm run setup -- --step numbers` reads `send_from=` and `notify_to=` from standard input, shows how each number was understood (country code apart) and
saves nothing. With `--confirm`, after the person agrees, it saves. With no input, it checks `contacts.json` and says only the country codes.

This instruction guides the agent; it is not a technical fence. What limits what the agent can do are the agent's own permissions.

- **Who spoke.** The number that the server delivers counts. If an internal account code comes with it, the "code and number" pair that the server
  reported counts. With no number, or with two that disagree, the person stays as "unknown".
- **Sending.** Without `to`, everything goes to the owner. To the group, `--to team` (or `to`, in the MCP).
- **Mentioning someone.** `@alias` in the text or in the caption becomes a real mention. Only in a group, for someone in `participants`. Going back it is
  the opposite: the mention reaches the agent as `@alias`, `@courier` (the second number) or `@unknown`, never with the number.
- **Answering in the group.** By quoting the question or with its tag. A question asked to the owner only accepts the answer in the owner's conversation.
- **Who receives.** Every open session in the project. Keep only one listening, so that the same request is not made twice.
- **A file with an error.** If `contacts.json` disappears or is saved half-way, the last good list counts, with a notice. If it starts like that, the
  courier does not connect.

## Writing to someone new

A hotel, a shop, a supplier: an agent can ask to write to someone who is not registered, on the main WhatsApp account.

```bash
python client/courier.py --agent "Claude Code" --project "trip" contact blue-hotel "+55 11 90000-0000" "Blue Hotel" "Hello! Do you have a table for two tonight?"
```

1. The courier asks you, in your own conversation, with the name, the number and the exact message.
2. You quote that question and answer only `yes` (or `sim`). Anything else allows nothing. `no` closes the request, and after a day it expires.
3. The courier registers the person in `contacts.json`, with `"permission": "contact"`, and sends that message. From then on the agent uses `--to blue-hotel`.
4. What they answer goes to the project that asked, always with a null `authority`, whatever is written in it.

Only your yes counts: new, not forwarded, not edited, in your own conversation. A yes in a group, from another person or by voice does not. Each yes is worth
one person. To take it back, delete the entry in `contacts.json`. A contact reads only the words, as if you had written them: no agent, project or
tag at the top, in any message to them. What they answer still finds its way: to the agent of the message they quote, or of the only open question; otherwise,
to whoever is in the project. Groups, your own conversation and people registered with `read` or `execute` keep the first line.
A program that runs as your user can still edit `contacts.json` by itself: this protects you from a mistake of an agent, not from a hostile program.
Write to few people: WhatsApp may block an unofficial account that writes first to many strangers.

## Files, photos, videos and audio

**Sending.** JPG, PNG, WEBP, MP4, MOV, 3GP and M4V go as media; the rest, as documents. `as_document` sends the image without losing quality. If one of
the batch is refused, none goes out, also when it is the courier that refuses it (the 50 MB of a Telegram bot, for example): the others get the reason
`batch_refused`. Each file counts in the daily cap, if there is one.

Refused in any conversation: `.env`, `.pem`, `.key`, `id_rsa`, `credentials` and look-alikes; the password files of the browsers; credential folders
(`.ssh`, `.aws` and others); the courier's data folder; and text files that look like a secret or a CPF. **PDF, Office, ZIP and images have no content
check.** The lists live in `shared/`.

**Receiving.** It stays in `received/YYYY-MM-DD/`, in the data folder. Nothing is opened or executed. In the name, what a shell could understand (quotes,
`$`, `&` and the like) becomes `_`. What passes the limit, or does not download in two
minutes of attempts, each after a longer wait (the two minutes are for the whole conversation, not for each file), becomes a notice to see on the phone. After ten minutes without a connection the text is delivered
without its file. While a file downloads, the next messages of the same conversation wait for it, to keep the order; the
other conversations do not. Up to three files download at once in each account. Nothing is deleted on its own:

```bash
python client/courier.py clean-received --days 30    # 0 deletes all
```

**Voice message.** It arrives with the path of the audio. For the text to come too, say in `config.json` which program of your computer transcribes. It
receives the audio path at the end of the line and writes the text to standard output. The program needs the full path:

```json
{ "transcription": { "command": ["/path/to/python", "/path/to/transcribe.py"], "timeoutSeconds": 180 } }
```

It is optional and the courier does not send the audio anywhere else. If the program fails, the audio is delivered anyway.

The transcription starts as soon as the audio is downloaded. Audios of the same conversation are delivered in the order they arrived; a text sent
after an audio does not wait for it. When several audios arrive in a row, two optional settings inside `transcription` make them faster:

- `batch` (1 to 16, default 1): how many audios one call may receive. The first goes alone, right away, and those that arrive meanwhile go together in
  the next call, so the program loads its model once for all of them. The program must accept several paths and write **one line per audio, in the same
  order, blank when there is no speech**. If the call fails or the number of lines does not match, the courier sends each audio alone.
  `timeoutSeconds` counts for the whole call, also when the program ends and leaves another one holding its output: the text written until then counts.
- `parallel` (1 to 4, default 1): how many calls run at the same time. Each one loads its own model: raise it only if they fit in memory or in the
  graphics card, or when the program uses an outside service.

**Answering with a voice message** is another setting, with an outside service: see [voice replies](voice.md).

## Limits

The interval and the messages per day count for each account.

Create `config.json` in the data folder with only what you want to change. It takes effect right away.

```json
{
  "minIntervalSeconds": 20,
  "dailyLimit": null,
  "urgentReserve": 10,
  "quietHours": { "start": "22:00", "end": "07:00" },
  "repeatMinutes": 30,
  "expireHours": 24,
  "maxLength": 1500,
  "keepDays": 14,
  "react": true,
  "filterOwnerSecrets": true,
  "allowLinks": false,
  "backupNotice": true,
  "language": "en",
  "replyWithVoice": [],
  "files": { "mediaMB": 64, "documentMB": 100, "receivedMB": 200, "perRequest": 10 }
}
```

- `language`: texts people read, `en` (default) or `pt-BR`. Messages and errors for agents are always in English.
- `replyWithVoice`: aliases of the conversations that agents answer with a voice message. It needs a key: see [voice replies](voice.md).
- `dailyLimit`: `null` is no limit, the default. With a number, the courier stops when it gets there and goes on the next day.
- An answer to a received message (`--reply-to`), and a notice with `--now`, pass the quiet hours: someone is waiting. `--urgent` passes too, and shows `🚨 URGENT` on
  the message: only for a real emergency. The three have a reserve beyond the cap, if there is one, but respect the interval. `"quietHours": null` turns quiet hours off.
- The same text repeated within `repeatMinutes` is merged with the first one. If the repeated one is urgent, or has `--now`, and the first is still in the
  queue, that one becomes urgent too, or stops waiting; if the first already went out as a common notice, the urgent one goes out as well.
- `react`: the 👍 after delivering the message. If a file was missing, it does not react. It also turns 👀 and ✅ on and off: `courier.py mark read <id>` and
  `courier.py mark done <id>` put them on a received message, in place of the 👍. They wait on disk for up to a day while there is no connection.
- `filterOwnerSecrets: false` turns the secret filter off **only in the owner's conversation**, and never for `speak`. What passes stays in the WhatsApp history of the two
  numbers. In the other conversations the filter never turns off, and credential files are always refused.
- `allowLinks: true` lets web links through **in every conversation**, even with a long code or token inside (a sign-in link, for example). Everyone in the
  conversation can open them. The text around the link is still checked, a link with user and password in the address is still refused, and `speak` and the
  content of files do not change.
- `backupNotice`: with more than one account, one that lost its connection is told through another. See [when an account loses its connection](telegram.md#when-an-account-loses-its-connection).
- One message goes out at a time. A large file that takes minutes to go out holds the next notices, never what arrives.
- The interval never goes below 10 seconds, even if the file asks for it.
- `maxLength`: the longest text of one message, in characters, up to 3000. A longer one is refused.
- A notice stuck in the queue for more than `expireHours` is dropped, with a receipt. Nobody is told: `courier.py dropped` lists them, while the receipts are kept.

## Login

This is about WhatsApp. On Telegram the login is the bot token: `npm run telegram` changes it. On Teams it is the secret of the bot: `npm run teams -- --step renew`.

It lives in `session/`, in a SQLite database, with a copy rebuilt every 15 minutes. If the database breaks, the copy is used on its own. An older login is
never deleted: it stays beside it, under another name. A drop of the internet recovers on its own. The courier stops and notifies on the desktop when:

| `reason` in `status` | What happened | What to do |
| --- | --- | --- |
| `session_ended` | the device was unlinked, or WhatsApp ended it | `npm run pair` |
| `account_blocked` | WhatsApp refused the account | open WhatsApp on the second phone and read the reason |
| `replaced` | another program came in with this same login | close the other one and `npm run start` |
| `version_refused` | the protocol changed | `npm run stop` and `npm run update` |

WhatsApp disconnects the devices if the phone of the second number goes unused for more than 14 days ([help](https://faq.whatsapp.com/1324084875126592/)),
and a device that stays off for 30 days ([help](https://faq.whatsapp.com/378279804439436/)). Never use the same `session` folder in two places.

**Updating.** The baileys version is pinned: nothing updates on its own. `npm run update` installs the new one without running any program from the
packages, checks the origin and the npm signatures, runs the tests, and rolls back if something fails.

**Changing the destination.** Edit `notify_to` and run `npm run target`. Until then, nothing goes out.

## Risks

- **Unofficial program, on WhatsApp.** The sending account may be restricted or banned. That is why there is a second number, low volume, and an interval.
- **Whoever has the bot token** reads what is written to the bot and writes as it, but does not become the owner. Revoke it in @BotFather.
- **Whoever has your WhatsApp or your Telegram commands the agents.** An unlocked phone, a forgotten linked device, or a cloned number count as you. Text that you copy
  and paste is also yours.
- **Any program running as your user**, agents included, can read the data folder, put a message in the queue and forge one from you. See
  [who can write in the data folder](../SECURITY.md#who-can-write-in-the-data-folder).
- **baileys and what it brings run as your user.** They are 51 packages, with pinned version and digest, and none of them runs a program when installed. Besides them there is only [sharp](https://sharp.pixelplumbing.com/), which
  opens the image you choose for the photo of a group, and nothing that arrives.
- **A power loss at the exact moment a message arrives can lose it.** You notice by the missing 👍.
- **The secret filter misses in both directions.** It blocks known formats.
- **What is spoken leaves your computer.** With `voice.env`, the text of `speak` goes to ElevenLabs, and what happens there follows its terms.
- **In a group,** start with everyone on `read` and check that each person arrives with the right alias before giving `execute`.

## Inside

| Where | What it is |
| --- | --- |
| `src/start.mjs`, `node-version.mjs` | the entry of the `npm run` commands: checks Node before opening the rest |
| `src/setup.mjs`, `src/courier.mjs` | guided install; start, stop, doctor and the other commands |
| `src/programs.mjs`, `python.mjs` | find outside programs by full path, never by name in the current folder |
| `src/guests.mjs` | people who are not registered: aliases and daily limits |
| `src/outreach.mjs` | writing first to someone new: what is checked before asking the owner, and what counts as a yes |
| `src/hub.mjs` | all the accounts in one process: one service for each |
| `src/backup.mjs` | tells the owner, through another account, that one lost its connection |
| `src/service.mjs` | the cycle of one account: queue, sending, and delivery of what arrives |
| `src/telegram.mjs`, `telegramsetup.mjs` | what talks to Telegram, with the same functions as the WhatsApp one; its setup |
| `src/teams.mjs`, `teamschannel.mjs`, `teamssetup.mjs` | the protocol of Teams; the channel, with the same functions as the others; its setup |
| `src/linksteps.mjs` | what the setup of Telegram and of Teams have in common: the one-time codes |
| `src/engine.mjs`, `package.mjs`, `session.mjs` | what talks to WhatsApp, and the login on disk |
| `src/contacts.mjs`, `rules.mjs`, `secrets.mjs`, `attachments.mjs`, `locales.mjs` | numbers and permissions, limits, filters, files, and texts in `en` and `pt-BR` |
| `src/migrate.mjs` | copies an old data folder to the new contract, without deleting the old one |
| `client/core.py`, `courier.py`, `courier_mcp.py`, `register.py` | the agent side, with only the Python standard library |
| `client/voice.py` | cleans the text, asks ElevenLabs for the audio and records the cost |
| `shared/` | secret and file patterns, used by both sides |

### What stays on disk

Everything lives in the data folder (`~/.whatsapp-agent-courier`). Outside Windows, only your user can open it.

| Where | Has numbers? | Has text? | Until |
| --- | --- | --- | --- |
| `contacts.json` | yes, the ones you registered, and Telegram and Teams ids | no | you delete it |
| `session/` | yes: the account, `numbers.json` with the registered numbers, and the codes and numbers that WhatsApp reports | no | you delete it |
| `session/bot.json` | no: the bot token, on a Telegram account | no | you delete it, and revoke the token |
| `session/first-bot.json` | no: the id of the first bot of a Telegram account, which is public, to tell its messages from those of a later one | no | you delete it |
| `session/teams.json` | no: the login of the bot with its secret, on a Teams account | no | you delete it, and the bot |
| `session/teams-places.json` | no: the Teams ids of who is registered, and where to write to them | no | you delete it |
| `session/offers/` | no | the documents waiting for the person to accept them, on Teams | accepted, refused, or 24 hours |
| `accounts/<alias>/` | each account besides the first WhatsApp, with the same files as here | as here | you delete it |
| `quotes.json` | no: aliases and message ids; in a group, also the internal code or number of the author | no | the last 300 messages |
| `contact-requests.json` | yes: who an agent asked to write to, and the first message | until you answer, or a day | until you answer; an expired one, at the next request |
| `guest-replies/` | no: aliases, and the name each guest chose | yes, only with guests on | `keepDays` |
| `guests.json` | yes, of the guests who wrote lately, and the secret behind the aliases | no | the numbers, about a day; the secret, you delete it |
| `backup-notice.json` | no: aliases, and since when an account is out | no | the account leaves `contacts.json` |
| `link.json`, `linked.json` | no: the one-time code of `npm run telegram` or `npm run teams` | no | the code is used, or 15 minutes |
| `incoming/` | yes, the address of who wrote, and the profile name | yes | the message being delivered; usually, seconds |
| `incoming/*.damaged` | may have | may have | `keepDays` (14 days) |
| `replies/`, `transcribe/` | no: aliases. Only what the person typed in the text or put in a file name | yes | `keepDays`; the wait for transcription, until it ends |
| `outbox/`, `attachments/` | no, unless the agent writes one | yes | the message going out or being refused |
| `received/` | only what the files carry | the files | you delete it (`clean-received`) |
| `receipts/`, `state.json`, `courier.log` | no | no | receipts, `keepDays`; the log keeps 2 files of 1 MB |
| `code.json` (temporary, only during `npm run setup`) | no: the connection code | no | connecting, the courier stopping or the next attempt |
| `pairing.json` | a salted digest. Whoever has the file can test numbers until one is found | no | you change the target |
| `voice.env` | no: the ElevenLabs key and the voice ID | no | you delete it |
| `voice-usage.json` | no: date, characters, model and credits of each audio | no | you delete it |
| `groups.json` | no: ids and group names | no | it is deleted when shown, or in 1 minute with the courier running |
| `group-created.json` (the new group's result) | no | no | it is deleted when read |
| `group-invite.json` (the invite link of a group) | the link | no | it is deleted when read |

The message of a conversation that is not on the list never goes to disk, unless guests are on. The id of an old group may carry the number of whoever created it. The history of
the conversations also stays in the WhatsApp of the two numbers.
