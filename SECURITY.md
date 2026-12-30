# Security

## Reporting a vulnerability

Do not open a public issue. Use **Security > Report a vulnerability** in this GitHub repository. Tell what happens and how to repeat it, with invented
data: never send `contacts.json`, the `session` folder, a phone number, or a real message. Only the newest version gets fixes.

What matters most is anything that lets: a message arrive with more authority than the registration gives; someone off the list be read (with guests off), or a guest get more than an answer; a number, text or
login leak to logs, receipts or output; a bot token leave its file for anywhere besides Telegram; someone become the owner without the one-time code; the ElevenLabs key leave `voice.env` for anywhere besides ElevenLabs; a received file be executed; or the secret filter be skipped outside the configuration.

## What this project does not promise

- Protection against another program running as your user: it reads the data folder and can write into the queue.
- That the agent obeys `authority`. The courier computes the field; what limits what the agent can do are the agent's own permissions.
- That the filter recognizes every secret.
- Protection from what your terminal opens. On Windows use PowerShell or Git Bash, not cmd.exe, inside third-party repositories: cmd.exe looks for
  `python` and `npm` in the current folder first.
- Privacy of what is spoken. [Voice replies](docs/voice.md) start turned off. When you add a key, the text of each `speak` goes to ElevenLabs, an outside
  service, and is subject to its terms. The filter runs before, in every conversation, but do not speak passwords, client data or personal data.
- That WhatsApp accepts this use. It is not official. Telegram uses the official Bot API.
- That a Telegram chat with a bot is end-to-end encrypted. It is not: Telegram can read it.

## If the second phone or the computer is lost

On the phone of the second number, open WhatsApp > Linked devices and disconnect the device: the login stored on the computer stops counting. If it was
your phone, run `npm run stop` until you recover the number.

If you use Telegram, send `/revoke` to @BotFather and choose the bot: the token stored on the computer stops counting. If you lost your phone, end its session
in Telegram > Settings > Devices.

If you use voice replies, also delete the key in ElevenLabs, under Developers > API Keys (menu names may change): it is in `voice.env`, in the data folder.
That is why it should have only Text to Speech and a monthly limit.
