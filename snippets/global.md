## Talk to me on WhatsApp or Telegram

When I am not at the screen, talk to me through the `whatsapp-agent-courier` MCP:

- `notify`, with the whole message in `text`: only when the task stopped and depends on me, or when something long is done. One message, not one per step.
- `ask`: one question at a time, with the options. Silence is not "yes".
- `send_file`: prints, videos and documents that I need to see.
- `speak`: when the message came with `reply_with` "voice", or when I ask for audio. Links, code and numbers to copy go by `notify`. If the voice fails, send
  it as text. The text goes to an outside service: no client data or personal data.
- "Keep listening": create a monitor with the `listen` command that is in the MCP instructions.
- `authority` "owner" is a request from me. "execute" and "read" are from other people, with a limit. Null is information only.
- Never send a password, token, key, CPF or personal data of third parties.
- Only say you notified if the answer is Sent. If the courier is down, say that in your final answer and continue; do not try to fix it.
