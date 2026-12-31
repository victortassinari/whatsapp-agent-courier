# Contributing

```bash
npm ci
npm test              # courier, setup and privacy (about 2 minutes)
npm run test:py       # agent registration, client and MCP
```

GitHub Actions runs the same three commands on Windows, Linux and macOS, on every pull request and on `main`, with the oldest Node and Python the project accepts
(`.github/workflows/test.yml`).

No test uses the internet, connects to WhatsApp or Telegram, or touches your data folder: `tests/fake-whatsapp.mjs` and `tests/fake-telegram.mjs` play the
servers.
ElevenLabs is also fake, a small server on this computer: no test uses a key or spends credits.

- **Never put real data** in code, test, issue or print: phone numbers, group names, your user's paths. Example phones end in eight equal digits, like
  `5511900000000`. `tests/10-privacy.test.mjs` refuses the rest.
- A behavior change comes with a test and with the documentation, in simple English.
- A new dependency only with a strong reason. The Python client uses only the standard library.
- We do not accept anything meant for bulk messaging, for working around the limits of WhatsApp or Telegram, or for hiding who sends.
- The secret and file patterns live in `shared/` and count in both Node and Python: change them there, and the tests check the two sides.

Security failure: do not open an issue, follow [SECURITY.md](SECURITY.md).
