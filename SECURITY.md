# Security

## Reporting a vulnerability

Do not open a public issue. Use **Security > Report a vulnerability** in this GitHub repository. Tell what happens and how to repeat it, with invented
data: never send `contacts.json`, the `session` folder, a phone number, or a real message. Only the newest version gets fixes.

What matters most is anything that lets: a message arrive with more authority than the registration gives; someone off the list be read; a number, text or
login leak to logs, receipts or output; a received file be executed; or the secret filter be skipped outside the configuration.

## What this project does not promise

- Protection against another program running as your user: it reads the data folder and can write into the queue.
- That the agent obeys `authority`. The courier computes the field; what limits what the agent can do are the agent's own permissions.
- That the filter recognizes every secret.
- Protection from what your terminal opens. On Windows use PowerShell or Git Bash, not cmd.exe, inside third-party repositories: cmd.exe looks for
  `python` and `npm` in the current folder first.
- That WhatsApp accepts this use. It is not official.

## If the second phone or the computer is lost

On the phone of the second number, open WhatsApp > Linked devices and disconnect the device: the login stored on the computer stops counting. If it was
your phone, run `npm run stop` until you recover the number.
