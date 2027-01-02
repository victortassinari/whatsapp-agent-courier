# Microsoft Teams

A bot of your own, in your organization, that your agents write through. It listens from this computer: there is no server and no public address.
**It was tested only against a fake Microsoft, not yet with a real bot.** See [what is not confirmed](#what-is-not-confirmed).

## Setting it up

```bash
npm run teams
```

It asks everything, in a terminal. You need a work or school account; the login happens in your browser, and the courier never sees your password.

1. It downloads the Teams CLI of Microsoft, in an exact version, and opens the browser for you to log in.
2. It shows the account and the organization, and asks if that is the one. Until you say yes, nothing is created.
3. It registers a **new** bot. Nothing is created in Azure, it costs nothing, and no other app of the organization is read or changed.
4. It gives a link that installs the bot in your Teams, and then a one-time code. Whoever sends the code to the bot becomes the owner: that is you.
5. If you were not logged in to the CLI before, it logs out.

### What the organization has to allow

An administrator may have to allow this for your account:

| What | Where |
| --- | --- |
| upload a custom app | Teams admin center > Teams apps > Setup policies > the policy of your account > Upload custom apps |
| use custom apps | Teams admin center > Teams apps > Manage apps > Actions > Org-wide app settings > Custom apps |
| register an app | Microsoft Entra > Users > User settings > Users can register applications, or a role that allows it |
| hear every message of a group (only if you ask for it) | who owns the chat or the team accepts when adding the bot; the organization may require an administrator |

### Groups and people

```bash
npm run teams -- --step group     # JSON on standard input: {"alias":"team","project":"shop"}
npm run teams -- --step person    # {"alias":"ana","project":"shop","permission":"read"}
npm run teams -- --step wait      # waits for the code to be used
```

Add the bot to the group chat or to the team first. The code of a group works only from you, and mentioning the bot.

### The secret ends

The bot logs in with a secret that lasts two years. From 30 days before, the courier tells you. `npm run teams -- --step renew` makes another one.

### By hand

If you would rather register the bot in the [Developer Portal](https://dev.teams.microsoft.com/), turn on socket mode there and give the login on standard input,
never as an argument: `npm run teams -- --step login`, with `{"tenant_id":"…","app_id":"…","secret":"…","name":"Courier","expires":"2028-12-31"}`.

## What works

| | In private | In a group chat or channel |
| --- | --- | --- |
| text, quotes, mentions, buttons, reactions | yes | yes; the answer goes in the thread |
| hearing | everything | what mentions the bot, or everything, if you asked for it |
| a picture from an agent | yes, reduced to 1024 pixels | the same |
| a document or a voice answer from an agent | yes, after the person accepts each one, for 24 hours while the courier runs | no: Teams does not take it from a bot |
| a document or a picture from a person | yes | only pictures |

What is written while the computer is off **is not delivered later**. On WhatsApp and Telegram it is.

## What is not confirmed

These follow the documentation and the code of Microsoft, and were not seen working: how a forwarded message is marked (one that is not recognized would have the
authority of who forwarded it), the look of quotes and mentions, the largest picture inside a message, and whether a recorded voice message reaches a bot.

## Why a bot in socket mode: the ways, compared (December 2026)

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
- **Forwarded** messages get no authority, as in the other networks. How Teams marks them is not confirmed yet.
- **Secret.** The client secret stays in the data folder of the account, as the token of Telegram does, and it expires: the courier tells before that.

Slack has a socket mode, and Discord a gateway: both also open the connection from here, so they may follow the same shape. They were not studied yet.
