# Install with an agent

Instructions for the agent. Each step runs on its own, without questions, and ends by saying the next step. Exit 0: done. Exit 1: it did not work yet.
Exit 2: something is missing.

**The phone numbers belong to the person.** Never put them in a command argument (it shows in the process list), in a file of the repository, or in
your answer, except to confirm them in step 3. Best is for the person to type them: ask them to run `npm run setup` in a terminal of their own, or to
fill in `contacts.json`.

**WhatsApp or Telegram?** Ask the person. For Telegram, do steps 1 and 2, the part [Telegram](#telegram) below, and then steps 8 and 9.

1. `npm ci`
2. `npm run setup -- --step check` shows what is already ready, the data folder and the next step. If something already works, do not redo it.
3. **Numbers.** Explain that there are two: the one that sends (a second number) and the person's own, and why (it is in the
   [README](../README.md#install)). Ask the person to copy `contacts.example.json` into the data folder with the name `contacts.json`, change the numbers,
   and delete the example `accounts` and conversations. Then check with `npm run setup -- --step numbers`: it says the two country codes; confirm them with the person.
   - Every number needs `+` and the country code, like `+55 11 90000-0000`. If the person wrote it without them, **ask which country it is**. Never
     complete it yourself: a wrong number gives a stranger the owner's authority over the agents.
   - If the person already wrote the numbers in the conversation, send them through the standard input of that same step, three lines: `send_from=`,
     `notify_to=` and, if they want, `owner_alias=`. It answers with each number as understood, the country code apart, and saves nothing (exit 1).
   - Show those lines to the person and ask if they are right. Only after their yes, repeat with the same input:
     `npm run setup -- --step numbers --confirm`.
4. `npm run setup -- --step connect` shows the 8-character code. Tell it to the person right away, with the phone path that the command prints: it is
   valid for a few minutes. If there was already a good login, it connects without a code.
5. `npm run setup -- --step wait` waits up to 3 minutes. Expired code: go back to step 4. Do not ask for many codes in a row.
6. `npm run setup -- --step test` sends a message. Ask whether it arrived.
7. **Groups and people**, only if the person wants: `npm run setup -- --step groups` shows the groups; `npm run setup -- --step conversation` takes the
   registration as JSON on standard input (with no input, it shows the format). It saves right away, so confirm each number, with `+` and the country code,
   with the person first. Default permission: `read`. `execute` only if the person says so, person by person.
8. `npm run register -- --list` and, with the person's agreement, `npm run register -- --skill`. The `--codex-headless` option is a separate choice:
   explain what it releases ([here](agents.md#codex-headless)) and only use it if the person wants.
9. End by saying what is still missing: open new sessions of the agents, register on WSL, open the WhatsApp of the second phone once a week.

## Telegram

**The token belongs to the person.** Do not ask for it in the conversation. Ask them to run `npm run telegram` in a terminal of their own: it asks for the
token without showing it and does everything else. If that is not possible, these are the steps:

1. The person creates the bot with @BotFather and saves the token in a file outside any repository. Then
   `npm run telegram -- --step token` reads it from standard input. Delete the file afterwards.
2. `npm run telegram -- --step owner` starts the courier and shows a link. Give it to the person right away: whoever opens it becomes the owner.
3. `npm run telegram -- --step wait` waits up to 3 minutes. If the link expired, go back to step 2.
4. `npm run setup -- --step test --account telegram` sends a message. Ask whether it arrived.
5. Only if the person wants: [groups](telegram.md#groups) and [other people](telegram.md#other-people), with `--step group` and `--step person`. Explain the
   privacy mode. Default permission: `read`.
6. If there is also a WhatsApp, ask which one the notices should go through: `npm run use -- telegram`.
