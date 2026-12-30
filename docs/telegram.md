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
drops the messages of that time.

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
| files sent | up to the limits in `config.json` | the same, and never above 50 MB |
| text with a file | up to `maxLength` | up to 1024 characters, signature included |
| files received | up to `receivedMB` | up to 20 MB |
| too many messages | the account may be restricted | Telegram says how long to wait; the courier waits, only on that account |
| deleted message | a notice arrives | bots are not told |

The text goes without markup: a `*` or a `<` arrives as written.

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

## If the token leaks

In @BotFather, `/revoke` creates another token and ends the old one. Run `npm run telegram` and paste the new one. The courier picks it up without
restarting.
