#!/usr/bin/env python3
"""Serve a Markdown file on the annotatekit page, with this folder as the assets folder.

Usage: serve.py FILE [--plain] [--slow]

The page loads the probe host.js of this folder in place of the default one. With --plain it
loads the engine's default host.js: no plugin and one Send button. With --slow the delivery of a
reply takes 1.5 seconds, and the first one fails with status 502. The command prints the page
URL, waits up to 10 minutes for one reply, and prints it. tests/layout-check.mjs runs it.
Exit 0: a reply was printed. Exit 1: no reply, or wrong usage.
"""
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent.parent))
import annotatekit  # noqa: E402


def compose(session, payload):
    """A reply with the decision and one numbered line per comment, in the order of the page."""
    comments, version = annotatekit.parse_comments(payload)
    decision = "APPROVED" if payload.get("decision") == "approve" else "SENT"
    lines = [f"[probe] {annotatekit.display_path(session.path)}", f"Version: {version}", f"Decision: {decision}"]
    for number, (heading, anchor, text) in enumerate(comments, 1):
        label = "General" if heading is None else f'Section "{heading}"'
        if anchor:
            label += f', {anchor["kind"]} "{anchor["text"]}"'
            if anchor["line"] is not None:
                label += f' (line {anchor["line"]})'
        lines.append(f"{number}. {label}: {text}")
    return "\n".join(lines), {"decision": decision}


def slow_delivery():
    """A `deliver` that sleeps on each call and refuses its first reply with 502."""
    calls = 0

    def deliver(reply):
        nonlocal calls
        calls += 1
        time.sleep(1.5)
        if calls == 1:
            raise annotatekit.ReplyError(502, "The probe refused the first reply.")

    return deliver


def main(argv):
    flags = argv[1:]
    if not argv or len(set(flags)) != len(flags) or not set(flags) <= {"--plain", "--slow"}:
        print(__doc__.strip(), file=sys.stderr)
        return 1
    assets = [] if "--plain" in flags else [HERE]
    deliver = slow_delivery() if "--slow" in flags else None
    session = annotatekit.Session(argv[0], compose=compose, assets=assets, deliver=deliver)
    server = annotatekit.Server(session)
    print(f"Review page: {annotatekit.page_url(session)}", flush=True)
    if not server.run(timeout=600):
        return 1
    print(session.reply, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
