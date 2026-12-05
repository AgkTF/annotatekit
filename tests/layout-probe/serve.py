#!/usr/bin/env python3
"""Serve a Markdown file on the review page with this folder as the assets folder.

Usage: serve.py FILE

The page loads the probe layout.js of this folder in place of the empty default. The command
prints the page URL, waits up to 10 minutes for one reply, and prints it. tests/layout-check.mjs
runs it. Exit 0: a reply was printed. Exit 1: no reply.
"""
import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent.parent / "scripts" / "review-page.py"
spec = importlib.util.spec_from_file_location("review_page", SCRIPT)
rp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rp)


def main(argv):
    if len(argv) != 1:
        print(__doc__.strip(), file=sys.stderr)
        return 1
    review = rp.Review(argv[0], assets=HERE)
    server = rp.Server(review)
    print(f"Review page: {rp.page_url(review)}", flush=True)
    if not server.run(timeout=600):
        return 1
    print(review.reply, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
