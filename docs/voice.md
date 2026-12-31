# Voice replies

Optional, and off until you add a key. With it, the agent uses `speak` to send a voice message on WhatsApp or Telegram, with a computer-generated voice from
[ElevenLabs](https://elevenlabs.io), in two cases: the person asks for audio, or the conversation is in `replyWithVoice`.

> **The spoken text goes to ElevenLabs, an outside service.** It is the only part of the courier that sends your text anywhere besides WhatsApp and Telegram. Never
> speak a password, CPF, account number, client data or other personal data. The secret filter counts here for every conversation, yours included, even
> with `filterOwnerSecrets: false`, but it only recognizes known formats.

## Turning it on

The names of the ElevenLabs menus below may change.

1. In ElevenLabs, under **Developers > API Keys**, create a key only for this: restricted, with only **Text to Speech** allowed, and with a monthly credit
   limit. If it leaks, that is all it can spend.
2. Copy `voice.env.example` to the data folder (`~/.whatsapp-agent-courier`) with the name `voice.env`, and fill it in there, never in the repository. The
   key lives only in that file: it does not go to the queue, the log, the command line or the error messages.
3. Choose a voice under **Voices** and copy its ID from the voice's menu. It is a code, not the name. Listen to it in your language first. Some voices
   need a paid plan to be used through the API.
4. If the courier was already running when you updated this project, run `npm run stop` and `npm run start`.
5. Try it: `npm run courier -- speak "The migration is done."`

| In `voice.env` | What it is |
| --- | --- |
| `ELEVENLABS_API_KEY` | the key. Required |
| `ELEVENLABS_VOICE` | the ID of the voice. Required. To change the voice, change the ID: it takes effect right away |
| `ELEVENLABS_MODEL` | empty: `eleven_flash_v2_5` |
| `ELEVENLABS_LANGUAGE` | a language code, like `en` or `pt`. Empty: the model decides from the text. Not every model accepts it |

## Always replying by voice

In `config.json`, in the data folder, list the aliases of the conversations. Yours is `owner`, or the alias you gave yourself:

```json
{ "replyWithVoice": ["owner", "team"] }
```

It starts empty. Each message that the agent reads carries `reply_with`, `voice` or `text`, so the agent does not have to remember: **when `reply_with` is
`voice`, it answers with `speak`.** A link, code, a table, a number to copy, an image and a file still go as usual. If the voice fails, the agent sends
the answer as text: nobody is left without one.

## Price

ElevenLabs charges per character, and the values are in its [API prices](https://elevenlabs.io/pricing/api). They depend on the
model and may change. As a reference, in the one call we measured, with the default model, 171 characters cost 38 credits. Each audio adds a line to
`voice-usage.json`, in the data folder, with only the date, characters, model and credits, and `status` shows the total of the month.

Before paying, the client checks secrets, target, length, mentions, repetition, and whether the courier is running. The courier checks it all again, with
the same quiet hours and interval as text. During quiet hours the audio is generated right away and waits in the queue.

## What the person receives

- **Up to 1,000 characters per audio**, or `maxLength` if it is smaller. Markdown, links and emoji are removed from what is spoken.
- **Signature.** In your own conversation the audio goes alone: quote it to answer the agent that spoke. In a group, or with a registered person, a short text
  goes right after it with the agent, the project, the tag and "Voice message above, with a computer-generated voice.", so that nobody mistakes it for the
  person who owns the account. Quoting either one works. A [contact](reference.md#writing-to-someone-new) gets only the audio, and quoting it is enough to answer. If the signature fails, the courier tries again without repeating the audio. It counts as one
  more message in the daily limit.
- **Mentioning someone**, only in a group: `--mention ana` (or more aliases, up to 20, or `@ana` in the text) mentions the person in that signature. An alias that is
  not in `participants` is refused before the audio is generated.
- The audio goes without the drawing of the sound wave, which would need one more package.

```bash
python client/courier.py speak "The migration is done, can you check it?" --to team --mention ana
```

## Turning it off

Delete `voice.env` from the data folder and empty `replyWithVoice`. Also delete the key in ElevenLabs.
