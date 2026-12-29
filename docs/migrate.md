# Migrate from aviso-whatsapp

For people who already use the previous version, with the data folder `~/.aviso-whatsapp`. The login, the list and the limits carry over: there is no new
code to type and no list to rewrite.

1. In the folder of the old program, run `npm run desligar`, even if the courier is already closed. It leaves the mark that keeps the agents from
   starting it again, and the migration refuses to run without it. The same login in two places drops the session.
2. Clone this repository into another folder and run `npm ci`.
3. Still **before** starting the new one, take the old one out of the agents, on every system where it was registered:

   ```bash
   npm run unregister -- --name aviso-whatsapp
   python3 client/register.py --undo --name aviso-whatsapp   # inside WSL
   ```

   Close the agent sessions that were open: they still have the old tool.
4. Here, run `npm run migrate`. It finds the old folder (`~/.carteiro-whatsapp` or `~/.aviso-whatsapp`), copies the login, list, config and history
   to `~/.whatsapp-agent-courier` with the new names and fields, and generates a new pairing digest. Each number stays the same (one exception below), now
   written with `+`. Exception: a number that was already written with `+` and has 11 digits after it
   used to be read as Brazilian and is now read as written. If you have one, check it in the new `contacts.json`, and run `npm run target` if it is yours.
   The old folder is left untouched. To point at other folders, use `npm run migrate -- --from <old folder> --dir <new folder>`.
5. `npm run start`, and leave that terminal open. In another one, `npm run doctor`. Send one message in each conversation and check that it arrives with
   the right alias.
6. Register the new one: `npm run register -- --skill`. On WSL, `python3 client/register.py --skill`.
7. Restart the sessions and the open listeners. Change the MCP name (`aviso-whatsapp` to `whatsapp-agent-courier`) in your instructions and permissions: in
   Claude Code, for example, `mcp__aviso-whatsapp__avisar` becomes `mcp__whatsapp-agent-courier__notify`.

## If it refuses or stops halfway

- **Power cut or error in the middle.** The copy is made in a folder next to the new one, with `.migrating` at the end of the name, and is only put in
  place when complete. Run `npm run migrate` again: it throws that copy away and starts over. If you give up, delete that folder, which may hold a copy of
  the login.
- **The new folder already has a list or a login.** It refuses, so as not to overwrite it. Move that folder away or choose another with `--dir`. If there
  were only settings or logs, they are kept in a folder ending in `.before-migration-1`, and the settings are used in the new one.
- **Windows and WSL.** Run the migration on the same side the old courier ran. From WSL, a Windows process is invisible: if the old lock is still in the
  folder under `/mnt/c`, the migration refuses. In the opposite direction (old courier inside WSL, migration on Windows) it cannot tell: there, only the
  stop mark protects you.
- **"Run npm run target".** The old courier had not confirmed the destination number, so the new one asks for it.

## What changes

- **Numbers.** They now need `+` and the country code. The migration writes them that way; it matters when you add someone by hand.
- **Secret filter.** Before, your own conversation was not checked. Now it is, like all the others. If you receive approval links or long codes there,
  they may be refused. To go back, only in your conversation, set `"filterOwnerSecrets": false` in `config.json` in the data folder.
- **Owner alias.** It comes from your alias in the groups on the list. If there is none, it is `owner`. To choose one, set `"owner_alias"` in
  `contacts.json`. The name `owner` always counts as a destination.
- **Voice replies.** The migration does not carry a voice key or voice settings from the old folder: set them up again as in [voice replies](voice.md).
- **New alias rules.** No other conversation or person may use the owner's alias or `owner`. `npm run doctor` and the courier terminal show the refused
  entry.
- **Language.** The previous version only spoke Portuguese. The new one speaks English by default; to keep Portuguese, set `"language": "pt-BR"` in
  `config.json` in the new data folder.

## Data folder

The old folder is never deleted or changed by `npm run migrate`. It is only read as the source. Never run the new courier with the old folder
(`COURIER_DIR` pointing at it): the same login in two places drops the session. After checking everything, delete the old folder if you do not want to
keep it as a backup.

## Going back

`npm run stop` and `npm run unregister` here. Then, in the folder of the old program, `npm run ligar`, and register the old MCP again. The old folder
was never changed by the migration.
