#!/usr/bin/env python3
"""Command line for WhatsApp and Telegram notices, with the same commands as MCP.

  python courier.py notify "finished the migration" [--now | --urgent] [--plain]   (--plain: text only, no signature, to copy)
  python courier.py notify "publish now?" --button "Yes=yes" --button "Not now=no"   (buttons on Telegram; a press arrives as if typed)
  python courier.py ask "can I go with option B?" [--timeout 600]
  python courier.py send photo.png report.pdf [--caption "new screen"] [--as-document] [--urgent]
  python courier.py speak "finished the migration" [--to team] [--urgent]   (voice message; --mention ana, in a group)
  python courier.py contact blue-hotel "+<country><number>" "Blue Hotel" "Do you have a table for two?"   (asks the owner to allow writing to someone new)
  python courier.py read
  python courier.py listen [--once] [--timeout 600] [--inbox]   (waits for messages; one JSON line per message)
  python courier.py listen --account telegram   (every message of one account, whoever it is for)
  python courier.py accounts [--json]            (the accounts and how each one is)
  python courier.py conversations [--json] [--account telegram]   (who can be written to, and what each person may do)
  python courier.py dropped [--json]             (what was accepted and expired in the queue, without going out)
  python courier.py status

notify, ask, send and speak take --to <alias> and --reply-to <id of a received message>, which quotes it and goes where it came from.
  python courier.py clean-received --days 30     (deletes received files; nothing is deleted by itself)

Exit codes: see EXIT_CODES below, which `--help` shows.
"""
from __future__ import annotations

import argparse
import json
import sys

from core import LABEL, NOT_SURE, Client, CourierError, FinalError, agent_name, project_name, parent_watch

#: Other programs decide by these numbers what to do with their queue. Same table as in docs/reference.md.
EXIT_CODES = """exit codes:
  0    done: sent, answered (ask), or received (listen)
  1    not sent: refused or dropped by the courier (notify, send, speak); no reply in time, or not sent (ask); the timeout passed (listen)
  2    it failed now and may work later: the courier is not available, someone is already listening, or the disk failed.
       Also a command or option that does not exist
  3    accepted, but still in the queue or not confirmed: do not repeat it (notify, send, speak)
  4    it will never work the way it was asked, so do not repeat it: it looks like a secret, the target does not exist, the text is empty
       or too long, a button is not valid, the file cannot be sent, or the message to answer is no longer kept
  130  interrupted with Ctrl+C
"""


def outcome(r: dict) -> int:
    """0: sent. 3: accepted, and still in the queue or not confirmed, so do not repeat it. 1: refused."""
    return 0 if r["sent"] else 3 if r["accepted"] else 1


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="WhatsApp notices", epilog=EXIT_CODES, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--agent", help="name that appears in the message (default: COURIER_AGENT or Terminal)")
    ap.add_argument("--project", help="project that appears in the message (default: repository folder)")
    sub = ap.add_subparsers(dest="command", required=True)
    a = sub.add_parser("notify", help="sends a notice")
    a.add_argument("text")
    how = a.add_mutually_exclusive_group()
    how.add_argument("--urgent", action="store_true", help="for a real emergency: marks the message as urgent, with an alert, and breaks through quiet hours")
    how.add_argument("--now", action="store_true", help="someone is waiting for this: breaks through quiet hours, without being called urgent. An answer (--reply-to) already does")
    a.add_argument("--plain", action="store_true", help="text only, no agent, project or tag, to copy and paste; owner only")
    a.add_argument("--button", action="append", metavar="LABEL=REPLY",
                   help="a button under the message, on Telegram; pressed, REPLY arrives as if the person had typed it, quoting this message. Repeat it for up to 8. "
                        "WhatsApp has none, so the text must be enough by itself")
    p = sub.add_parser("ask", help="sends a question and waits for the reply")
    p.add_argument("text")
    p.add_argument("--timeout", type=float, default=300, help="seconds to wait (default: 300)")
    p.add_argument("--urgent", action="store_true", help="for a real emergency: marks the message as urgent, with an alert, and breaks through quiet hours")
    e = sub.add_parser("send", help="sends one or more files")
    e.add_argument("paths", nargs="+")
    e.add_argument("--caption", default="")
    e.add_argument("--as-document", action="store_true", help="photo or video without losing quality")
    e.add_argument("--urgent", action="store_true", help="for a real emergency: marks the message as urgent, with an alert, and breaks through quiet hours")
    s = sub.add_parser("speak", help="sends a voice message: when `reply_with` is voice, or when the person asks for audio")
    s.add_argument("text", help="up to 1000 characters; it goes to ElevenLabs, an outside service")
    s.add_argument("--urgent", action="store_true", help="for a real emergency: marks the message as urgent, with an alert, and breaks through quiet hours")
    s.add_argument("--mention", nargs="+", action="extend", default=[], metavar="ALIAS", help="in a group, who to mention right after the audio")
    c = sub.add_parser("contact", help="asks the owner to allow writing to someone who is not registered; with their yes, the message goes out")
    c.add_argument("alias", help="how to call this person from now on, in --to")
    c.add_argument("number", help="with + and the country code")
    c.add_argument("name", help="who it is, as the owner will read it")
    c.add_argument("text", help="the first message, up to 1000 characters: the owner sees it whole, and it goes out as it is")
    l = sub.add_parser("clean-received", help="deletes received files older than this many days")
    l.add_argument("--days", type=int, required=True, help="0 deletes all")
    o = sub.add_parser("listen", help="waits for messages for this agent and prints one JSON line per message")
    o.add_argument("--once", action="store_true", help="exits after the first: works as a background job that wakes the session")
    o.add_argument("--timeout", type=float, help="seconds before giving up (default: no limit)")
    which = o.add_mutually_exclusive_group()
    which.add_argument("--account", help="every message of this account, whoever it is for; each line says `conversation` and `for`")
    which.add_argument("--inbox", action="store_true", help="besides this agent and project, the ones that do not say who they are for")
    o.add_argument("--ack", action="store_true", help="waits for a line on standard input after each message: only then does it count as delivered")
    k = sub.add_parser("mark", help="shows on received messages, with a reaction, that you read them (read) or finished what they asked (done)")
    k.add_argument("state", choices=("read", "done"))
    k.add_argument("ids", nargs="+", metavar="ID", help="`id` of the received message")
    w = sub.add_parser("readers", help="how many agents already took a message")
    w.add_argument("id", metavar="ID")
    for x in (a, p, e, s):
        x.add_argument("--to", help="alias of another conversation in contacts.json (default: the owner)")
        x.add_argument("--reply-to", metavar="ID", help="`id` of the received message this answers: quotes it, in the conversation it came from")
    n = sub.add_parser("accounts", help="the accounts: channel and state, without numbers")
    v = sub.add_parser("conversations", help="the conversations, and what each person in them may do")
    v.add_argument("--account", help="only the ones of this account")
    d = sub.add_parser("dropped", help="what was accepted and expired in the queue, without going out: who sent it, to whom and when, without the text")
    for x in (n, v, d):
        x.add_argument("--json", action="store_true", help="for programs")
    sub.add_parser("read", help="new replies")
    sub.add_parser("status", help="courier status")
    args = ap.parse_args()

    try:
        client = Client(args.agent or agent_name(), args.project or project_name())
        if args.command == "notify":
            r = client.notify(args.text, args.urgent, to=args.to, plain=args.plain, reply_to=args.reply_to, now=args.now, buttons=args.button)
            print(r["message"])
            return outcome(r)
        if args.command == "ask":
            r = client.ask(args.text, args.timeout, args.urgent, to=args.to, reply_to=args.reply_to)
            print(r["message"])
            return 0 if r["reply"] is not None else 1
        if args.command == "speak":
            r = client.speak(args.text, args.urgent, to=args.to, mention=args.mention, reply_to=args.reply_to)
            print(r["message"])
            return outcome(r)
        if args.command == "send":
            r = client.send_files(args.paths, args.caption, args.as_document, args.urgent, wait=300, to=args.to, reply_to=args.reply_to)
            print(r["message"])
            return outcome(r)
        if args.command == "contact":
            r = client.contact(args.alias, args.number, args.name, args.text)
            print(r["message"])
            return outcome(r)
        if args.command == "listen":
            # flush: the line has to reach the monitor before the message is marked as delivered.
            n = client.listen(lambda line: print(line, flush=True), args.once, args.timeout, args.inbox, should_stop=parent_watch(), account=args.account,
                              taken=(lambda: sys.stdin.readline() != "") if args.ack else lambda: True)
            return 0 if n else 1
        if args.command in ("accounts", "conversations"):
            found = client.accounts() if args.command == "accounts" else client.conversations(args.account)
            if args.json:
                print(json.dumps({args.command: found}, ensure_ascii=False))
            elif args.command == "accounts":
                print("\n".join(f"{x['id']}: {x['label']}, {x['state']}{', default' if x['default'] else ''}" for x in found) or "No accounts yet.")
            else:
                print("\n".join(f"{x['alias']}: {x['kind']}, account {x['account']}, project {', '.join(x['projects'])}: "
                                + ", ".join(f"{p['alias']} ({'owner' if p['role'] == 'owner' else p['permission']})" for p in x["people"]) for x in found) or "No conversations yet.")
            return 0
        if args.command == "dropped":
            found = client.dropped()
            print(json.dumps({"dropped": found}, ensure_ascii=False) if args.json else
                  "\n".join(f"{x['time']} {x['tag']}: {x['type']} from {x['agent']}, project {x['project']}, to {x['to']}" for x in found) or "Nothing expired in the queue.")
            return 0
        if args.command == "mark":
            client.mark(args.state, args.ids)
            print("Marked.")
            return 0
        if args.command == "readers":
            print(client.readers(args.id))
            return 0
        if args.command == "clean-received":
            print(f"{client.clean_received(max(0, args.days))} file(s) deleted.")
            return 0
        if args.command == "read":
            new = client.read_replies()
            print("\n".join([LABEL, *(client.to_json(x) for x in new)]) if new else "No new replies.")
            return 0
        print(json.dumps(client.status(), ensure_ascii=False, indent=2))
        return 0
    except FinalError as e:
        print(e, file=sys.stderr)
        return 4
    except CourierError as e:
        print(e, file=sys.stderr)
        return 2
    except OSError as e:
        print(NOT_SURE.format(type(e).__name__), file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
