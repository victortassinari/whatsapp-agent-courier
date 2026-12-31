# Telegram, and more than one account

The courier talks to Telegram through the [official Bot API](https://core.telegram.org/bots/api). It asks Telegram for new messages: no address of your
computer is exposed. The queue, the limits, the quiet hours, the secret filter, the permissions, the transcription and the voice replies are the same as on
WhatsApp.

## Set up

```bash
npm run telegram
```

1. On Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`, and choose a name and a username. It answers with a **token**.
2. Paste the token in the terminal. It does not show on the screen. Whoever has the token controls the bot: do not send it to anyone, nor to an agent.
3. Open the link the command shows, on **your** Telegram, and press Start. This makes you the owner. It works once, for 15 minutes.
4. Answer whether the notices should go through Telegram from now on, and try the test message.

Use a bot only for the courier: two programs reading the same bot take messages from each other. If the courier stays off for more than 24 hours, Telegram
drops the messages of that time. A message the courier could not save, because the disk is full for example, stays with Telegram and comes again.

An agent can do it in steps, without questions. The token goes on standard input, never as an argument:

```bash
npm run telegram -- --step token      # reads the token from standard input
npm run telegram -- --step owner      # shows the owner's link
npm run telegram -- --step wait       # waits until someone opens it
npm run telegram -- --step check      # what is missing
```

## Groups

Run `npm run telegram` again and answer yes to registering a group. It gives a link: open it on your phone and choose the group. The bot joins, and the
group goes to `contacts.json`. Only the owner can do this, and not as an anonymous admin. Without questions:

```bash
echo '{"alias":"team","project":"my-shop"}' | npm run telegram -- --step group
```

**What the bot hears.** Bots start in [privacy mode](https://core.telegram.org/bots/features#privacy-mode): in a group, they only receive commands and
replies to their own messages. Ordinary messages do not arrive, and Telegram does not say so. To receive everything, do one of these:

- make the bot an **admin** of the group; or
- in @BotFather: `/setprivacy`, choose the bot, **Disable**; then **remove the bot from the group and add it again**, or nothing changes.

`npm run doctor` says which groups are like this.

**What a bot cannot do.** Create a group, add people or list its groups: Telegram does not allow it. `npm run create-group`, `npm run add-members` and
`npm run groups` say so. Do it on your phone.

## Other people

Each person links their own account: you send them a link, they press Start, and only then the bot can write to them. There is no number or id to type.

```bash
echo '{"alias":"ana","project":"my-shop","permission":"read"}' | npm run telegram -- --step person   # talks to the bot in private
echo '{"alias":"ana","group":"team","permission":"read"}' | npm run telegram -- --step person        # is in a registered group
```

Whoever is not registered gets no answer in private, and in a group arrives as `unknown`, without authority. The proof of who wrote is the numeric id that
Telegram gives, never the @username or the name, which anyone can copy.

## Differences from WhatsApp

| | WhatsApp | Telegram |
| --- | --- | --- |
| "Sent" means | the server confirmed | the API accepted it. Bots are never told whether a message was delivered or read |
| no answer to a send | the confirmation may still come later | after about 10 minutes the bot tells the owner that the message may not have arrived; it is not sent again |
| files sent | up to the limits in `config.json` | the same, and never above 50 MB |
| text with a file | up to `maxLength` | up to 1024 characters, signature included |
| files received | up to `receivedMB` | up to 20 MB |
| too many messages | the account may be restricted | Telegram says how long to wait; the courier waits, only on that account |
| deleted message | a notice arrives | bots are not told |

The text goes without markup: a `*` or a `<` arrives as written.

## Buttons

```bash
python client/courier.py notify "Publish now? Answer yes or no." --button "Publish=yes" --button "Not now=no"
```

What comes before the first `=` shows on the button, up to 40 characters; the rest, up to 64 bytes, is what a press sends back. Up to 8 per notice. On WhatsApp
they are left out without a word, so the text must say how to answer.

- A press arrives as if the person had typed the reply quoting that message: the same `authority`, the same permissions, the same agent. In a group anyone can
  press, and an altered app can send any text as a press, as it can type it. Decide by `authority`, never by the text.
- When you, the owner, press, the buttons leave the message. A press of anyone else leaves them there. Each press is one message.
- Telegram does not say when a press was: `written` does not come, even if the courier was off meanwhile.
- `--reply-to` a press quotes the message with the buttons, and the marks go on it.

## More than one account

Each account has an alias. The first WhatsApp is `whatsapp`, and the bot is `telegram`, unless you choose another name. One courier runs them all. If one
stops, the others go on.

```bash
npm run telegram -- --account shop-bot                    # one more bot
npm run setup -- --account work --step numbers            # one more WhatsApp: send_from= on standard input
npm run setup -- --account work --step numbers --confirm  # the same input, after checking the number
npm run setup -- --account work --step connect            # shows the 8-character code
npm run setup -- --account work --step wait
```

- **Default.** Notices without `--to` go through one account. `npm run use` shows which, and `npm run use -- telegram` changes it, right away.
- **Choosing.** `--to telegram` reaches you through that account. `--to team` finds the account of the group by itself.
- **Answers** leave by the account and the conversation the message came from.
- **Limits** (interval, messages per day) count for each account.
- `npm run doctor` shows each account.

In `contacts.json` it is like this. Nothing changes in a file with a single WhatsApp:

```json
{
  "send_from": "+5511933333333",
  "notify_to": "+5511900000000",
  "accounts": {
    "telegram": { "type": "telegram", "owner_id": 1000000000 },
    "work": { "type": "whatsapp", "send_from": "+5511922222222" }
  },
  "default_account": "telegram",
  "conversations": {
    "team": {
      "account": "telegram",
      "type": "group",
      "id": "-1000000000",
      "project": "my-shop",
      "participants": [{ "alias": "ana", "user_id": 1100000000, "permission": "read" }]
    }
  }
}
```

- `account`: which account the conversation belongs to. Without it, the first WhatsApp.
- `owner_id`, `user_id`: numeric ids. The link fills them in. If you change `owner_id` by hand, nothing goes out until you link again.
- `notify_to` in an account: another number of yours, for that account only.

**To remove an account,** run `npm run stop`, delete it from `accounts` and delete its folder, `accounts/<alias>`, in the data folder. On Telegram, also use
`/revoke` in @BotFather.

### When an account loses its connection

With two accounts or more, an account that stays 5 minutes in a row without a connection is told to you **through another one that is working**, in your private
conversation there: which account, since when, how many messages wait, and what to do, if it needs you (the login ended, the token was refused). When it has
been connected for 1 minute, it says by itself from when to when it was out, also if nobody could tell you before.

- The time the computer slept, or the courier was stopped, does not count, and neither does an account that was never connected.
- With no other account connected, nothing is sent, and nothing is kept to send later as old news.
- In the quiet hours it waits. If the account is back before they end, you only get the second notice.
- An account that comes and goes gives at most one pair of notices every 30 minutes.
- `"backupNotice": false`, in `config.json`, turns it off. The notice on the computer stays as it was.

## Guests: people who are not registered

**Off by default, and no command turns it on.** With it on, anyone who finds the bot or the number can write to it in private and reach the agent that
listens to the account. Before turning it on:

- **A stranger will try to trick the agent.** They can ask for secrets or files, or pretend to be you. The courier marks their messages, but it does not
  control what the agent does. Give guests only to an agent that has no access to anything private, and that can do little.
- **Prefer Telegram, or a WhatsApp number only for this.** The WhatsApp side is not official: a number used for customer service may be banned, and you
  lose the notices with it.
- **It costs.** Each message is work for the agent.
- What guests write is kept on your computer for `keepDays`. If they are customers, privacy laws may apply to you.

It goes in the account, in `contacts.json`. For the first WhatsApp, it goes at the top of the file. It takes effect right away:

```json
{ "accounts": { "telegram": { "type": "telegram", "owner_id": 1000000000,
  "guests": { "enabled": true, "messages_per_day": 30, "people_per_day": 20 } } } }
```

- `messages_per_day` is for each person; `people_per_day`, for the account. Beyond that, messages are dropped, and you get one notice a day.
- Only in private. In a group, nothing changes.
- Their messages come only in `listen --account`, never in `read`, in `listen` or in the MCP, and with `authority` `guest`. Nothing in the message changes that.
- Each guest has an alias, like `guest-3f9a1c0b7d2e`: always the same for the same person, and it does not tell the number. `label` is the name the person
  chose, which proves nothing.
- A guest can only be **answered**, with `--reply-to` and a message of theirs from the last 24 hours. The secret filter and the other limits apply. If they wrote
  within the last hour, the answer does not wait for the end of the quiet hours. It goes without the names of the agent and the project.
- Files and audio are not downloaded: the agent only knows that one came.

## If the token leaks

In @BotFather, `/revoke` creates another token and ends the old one. Run `npm run telegram` and paste the new one. The courier picks it up without
restarting.
