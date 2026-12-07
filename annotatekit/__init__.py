"""annotatekit: show a Markdown file in the browser, collect comments on it, and hand on one reply.

The public API is the names below, the page API of `web/` (README.md), and protocol.md.
"""
from .server import (
    ReplyError,
    Server,
    Session,
    deliver_hc,
    display_path,
    git_files,
    open_browser,
    page_url,
    parse_comments,
)

__version__ = "0.1.1"

__all__ = [
    "ReplyError",
    "Server",
    "Session",
    "deliver_hc",
    "display_path",
    "git_files",
    "open_browser",
    "page_url",
    "parse_comments",
    "__version__",
]
