# Microsoft Teams: the design

**Not available yet.** This page is the plan, and `src/teams.mjs` is its first part: it listens and sends text, but nothing in the courier starts it.

## The ways, compared (December 2026)

| | Needs | Good | Bad |
| --- | --- | --- | --- |
| **Bot in socket mode** (chosen) | a bot registered in Teams, without an Azure subscription; permission to upload a custom app | this computer opens the connection, as on Telegram: no public address. The bot has a name of its own, and its messages notify | public preview, which Microsoft recommends for development, not for production; only new bots. What is written while the computer is off is not delivered later |
| Bot with an HTTPS address | the same, and a public address always on | generally available | exposes this computer through a tunnel, or needs a server |
| Microsoft Graph, as a person | an app in Entra; an administrator for channels (`ChannelMessage.Read.All`) | reads the history, and files everywhere | writes as the person: your own account does not notify you, so it takes a second licensed account. Without a public address, it has to keep asking for news |
| Workflows webhook | a flow in Power Automate | the simplest | only sends. The old incoming webhooks were retired in May 2026 |
| Outgoing webhook | a public address | simple | only public channels, and only when mentioned |

Price: the registration made in Teams is free and needs no subscription. In Azure Bot Service, messages of standard channels, as Teams, are free too.

Sources: [delivery methods](https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/agent-connectivity),
[registration types](https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/choose-agent-registration-type),
[the protocol](https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/connect-agent-without-sdk),
[files](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4),
[all the messages of a group](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/conversations/channel-messages-for-bots-and-agents),
[Graph permissions](https://learn.microsoft.com/en-us/graph/permissions-reference).

If socket mode changes or ends, only how messages arrive changes: the same bot may use an HTTPS address, and the messages are the same.

## How it fits

- **An account of type `teams`**, beside WhatsApp and Telegram, with the same queue, limits, quiet hours and authority.
- **One bot for all.** Each group chat or channel is a conversation in `contacts.json`, with its project and its agent, as today.
- **Groups.** The bot hears only what mentions it. To hear everything, its package asks for `ChatMessage.Read.Chat` and `ChannelMessage.Read.Group`, and the owner of
  the chat or team accepts when installing it there.
- **Who writes** is the Entra id of the person, in the organization of the bot. A guest, somebody from another organization, or a message without that id has no
  authority. The name and the e-mail are never looked at. The owner is linked once, with a one-time code, as on Telegram.
- **Forwarded** messages get no authority, as in the other networks. How Teams marks them has to be confirmed with a real one.
- **Files.** In private, the bot receives documents, and sends them after the person accepts each one. In groups and channels Teams does not give files to a bot: that
  takes Graph, with an administrator, and stays for later.
- **Voice.** Teams does not show audio cards, so a spoken answer goes as a file in private, or as text. Whether a recorded voice message reaches a bot is not in
  the documentation: it has to be tried.
- **Secret.** The client secret stays in the data folder of the account, as the token of Telegram does, and it expires: the courier has to tell before that.

## Steps

1. Listening, sending text and telling who wrote, over a fake Microsoft in the tests. **Done.**
2. Linking the owner, `contacts.json`, and the account running in the courier. Then a try with a real bot.
3. Quotes, buttons, reactions, mentions in groups, documents in private.
4. Voice and files in groups, if the try shows that they are worth it.

Slack has a socket mode, and Discord a gateway: both also open the connection from here, so they may follow the same shape. They were not studied yet.
