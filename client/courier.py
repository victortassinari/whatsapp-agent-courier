#!/usr/bin/env python3
"""Command line for WhatsApp notices, with the same commands as MCP.

  python courier.py notify "finished the migration" [--urgent] [--plain]   (--plain: text only, no signature, to copy)
  python courier.py ask "can I go with option B?" [--timeout 600]
  python courier.py send photo.png report.pdf [--caption "new screen"] [--as-document] [--urgent]
  python courier.py speak "finished the migration" [--to team] [--urgent]   (voice message; --mention ana, in a group)
  python courier.py read
  python courier.py listen [--once] [--timeout 600] [--inbox]   (waits for messages; one JSON line per message)
  python courier.py status
  python courier.py clean-received --days 30     (deletes received files; nothing is deleted by itself)

Exit 0: done. 1: not sent or no reply. 2: refused or courier unavailable.
"""
from __future__ import annotations

import argparse
import json
import sys

from core import LABEL, NOT_SURE, Client, CourierError, agent_name, project_name, parent_watch


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="WhatsApp notices")
    ap.add_argument("--agent", help="name that appears in the message (default: COURIER_AGENT or Terminal)")
    ap.add_argument("--project", help="project that appears in the message (default: repository folder)")
    sub = ap.add_subparsers(dest="command", required=True)
    a = sub.add_parser("notify", help="sends a notice")
    a.add_argument("text")
    a.add_argument("--urgent", action="store_true", help="breaks through quiet hours")
    a.add_argument("--plain", action="store_true", help="text only, no agent, project or tag, to copy and paste; owner only")
    p = sub.add_parser("ask", help="sends a question and waits for the reply")
    p.add_argument("text")
    p.add_argument("--timeout", type=float, default=300, help="seconds to wait (default: 300)")
    p.add_argument("--urgent", action="store_true")
    e = sub.add_parser("send", help="sends one or more files")
    e.add_argument("paths", nargs="+")
    e.add_argument("--caption", default="")
    e.add_argument("--as-document", action="store_true", help="photo or video without losing quality")
    e.add_argument("--urgent", action="store_true")
    s = sub.add_parser("speak", help="sends a voice message: when `reply_with` is voice, or when the person asks for audio")
    s.add_argument("text", help="up to 1000 characters; it goes to ElevenLabs, an outside service")
    s.add_argument("--urgent", action="store_true", help="breaks through quiet hours")
    s.add_argument("--mention", nargs="+", action="extend", default=[], metavar="ALIAS", help="in a group, who to mention right after the audio")
    l = sub.add_parser("clean-received", help="deletes received files older than this many days")
    l.add_argument("--days", type=int, required=True, help="0 deletes all")
    o = sub.add_parser("listen", help="waits for messages for this agent and prints one JSON line per message")
    o.add_argument("--once", action="store_true", help="exits after the first: works as a background job that wakes the session")
    o.add_argument("--timeout", type=float, help="seconds before giving up (default: no limit)")
    o.add_argument("--inbox", action="store_true", help="besides this agent and project, the ones that do not say who they are for")
    for x in (a, p, e, s):
        x.add_argument("--to", help="alias of another conversation in contacts.json (default: the owner)")
    sub.add_parser("read", help="new replies")
    sub.add_parser("status", help="courier status")
    args = ap.parse_args()

    try:
        client = Client(args.agent or agent_name(), args.project or project_name())
        if args.command == "notify":
            r = client.notify(args.text, args.urgent, to=args.to, plain=args.plain)
            print(r["message"])
            return 0 if r["sent"] else 1
        if args.command == "ask":
            r = client.ask(args.text, args.timeout, args.urgent, to=args.to)
            print(r["message"])
            return 0 if r["reply"] is not None else 1
        if args.command == "speak":
            r = client.speak(args.text, args.urgent, to=args.to, mention=args.mention)
            print(r["message"])
            return 0 if r["sent"] else 1
        if args.command == "send":
            r = client.send_files(args.paths, args.caption, args.as_document, args.urgent, wait=300, to=args.to)
            print(r["message"])
            return 0 if r["sent"] else 1
        if args.command == "listen":
            # flush: the line has to reach the monitor before the message is marked as delivered.
            n = client.listen(lambda line: print(line, flush=True), args.once, args.timeout, args.inbox, should_stop=parent_watch())
            return 0 if n else 1
        if args.command == "clean-received":
            print(f"{client.clean_received(max(0, args.days))} file(s) deleted.")
            return 0
        if args.command == "read":
            new = client.read_replies()
            print("\n".join([LABEL, *(client.to_json(x) for x in new)]) if new else "No new replies.")
            return 0
        print(json.dumps(client.status(), ensure_ascii=False, indent=2))
        return 0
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
