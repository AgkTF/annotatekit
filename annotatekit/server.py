#!/usr/bin/env python3
"""Open a Markdown file as a review page in the browser and return the user's reply.

Usage: review-page.py open FILE [--deliver stdout|hc] [--title TEXT] [--root REPO]

The command starts a local server on 127.0.0.1 and prints the page URL.
It then opens the browser. The page shows the file by sections. The user
writes comments, and then approves or requests changes. The server sends one
reply and stops. The format of the reply is in ../SKILL.md.

--deliver stdout (default): the command waits, prints the reply, and exits.
--deliver hc: the command returns at once, and the server stays in the
background. On submit, the server runs `hc send $HC_TERMINAL_ID <reply>`.

--root REPO: the page links file paths in code spans to the files that Git
tracks in REPO. The command resolves REPO to its Git top level. The server
sends a file only when `git ls-files` listed it at start, it is inside the
root, it is a regular file of at most 1 MB, and it has no NUL byte.

Set BROWSER=true to open no browser (see the webbrowser module).

Exit 0: the reply was printed (stdout), or the server started (hc).
Exit 2: wrong usage (argparse).
Exit 3: FILE is missing, is not a regular file, is too large, or cannot be read.
Exit 4: --deliver hc, and HC_TERMINAL_ID is not set.
Exit 5: no reply in 24 hours (stdout). The server stopped.
Exit 6: the server could not start.
Exit 7: --root is not inside a Git work tree, or Git cannot list its files.
Exit 130: the user interrupted the command (Ctrl-C, stdout).
"""
import argparse
import hashlib
import http.server
import json
import os
import re
import secrets
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from pathlib import Path

ASSETS = Path(__file__).resolve().parent.parent / "assets"
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".woff2": "font/woff2",
}


def static_files(folders):
    """Map each URL path under the token to (file, content type). Only these paths are served.

    The first folder that has a path wins, so a host's folder before ASSETS replaces or adds
    files. The empty path is page.html.
    """
    files = {}
    for folder in reversed([Path(folder) for folder in folders]):
        for path in sorted(folder.rglob("*")):
            if path.is_file() and path.suffix in TYPES:
                files[path.relative_to(folder).as_posix()] = (path, TYPES[path.suffix])
    if "page.html" in files:
        files[""] = files["page.html"]
    return files


CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; "
    "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
}
MAX_FILE_BYTES = 5_000_000
MAX_SOURCE_BYTES = 1_000_000  # a repository file that the file viewer shows
MAX_BODY_BYTES = 1_000_000
MAX_REPLY_BYTES = 100_000
TIMEOUT_SECONDS = 24 * 60 * 60
HC_TIMEOUT_SECONDS = 120
DECISIONS = {"approve": "APPROVED", "changes": "CHANGES REQUESTED"}
VERSION = re.compile(r"[0-9a-f]{12}")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f  ]")
ANCHOR_KINDS = ("quote", "item", "row", "paragraph", "code", "heading", "blockquote")
MAX_ANCHOR_TEXT = 201  # the page keeps the first 200 characters and adds "…"
MAX_LINE = 10_000_000
BAD_ROOT = 7  # exit code: --root is not inside a Git work tree


class ReplyError(Exception):
    """A submit that the server refuses. It carries the HTTP status."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def one_line(text):
    return CONTROL.sub(" ", str(text)).replace("\n", " ").replace("\t", " ").strip()


def multi_line(text):
    text = str(text).replace("\r\n", "\n").replace("\r", "\n")
    return CONTROL.sub(" ", text.replace("\t", "    ")).strip()


def file_version(data):
    return hashlib.sha256(data).hexdigest()[:12]


def format_reply(path, version, decision, warning, comments):
    """Build the reply text.

    `comments` is a list of (heading, anchor, text). `heading` is None for General. `anchor` is
    None, or a dict with `kind`, `text`, and `line` (None for no line). A double quote in the
    anchor text becomes \\", so the text between the quotes is clear.
    """
    lines = [
        f"[review-page] {one_line(path)}",
        f"Version: {version}",
        f"Decision: {DECISIONS[decision]}",
    ]
    if warning:
        lines.append("Warning: the file changed after the page opened.")
    if comments:
        lines.append("")
    for number, (heading, anchor, text) in enumerate(comments, 1):
        body = multi_line(text).replace("\n", "\n   ")
        label = "General" if heading is None else f'Section "{one_line(heading)}"'
        if anchor:
            quoted = one_line(anchor["text"]).replace('"', '\\"')
            label += f', {anchor["kind"]} "{quoted}"'
            if anchor.get("line") is not None:
                label += f' (line {anchor["line"]})'
        lines.append(f"{number}. {label}: {body}")
    return "\n".join(lines)


def check_utf8(reply):
    """Refuse a reply that cannot be UTF-8: a lone surrogate that valid JSON can hold, or a file
    name that is not valid UTF-8."""
    try:
        reply.encode("utf-8")
    except UnicodeEncodeError:
        raise ReplyError(400, "The reply has a character that is not valid UTF-8.") from None


def parse_anchor(anchor):
    """Validate the anchor of a section entry. Return None or {kind, text, line}."""
    if anchor is None:
        return None
    if not isinstance(anchor, dict):
        raise ReplyError(400, "An anchor must be a JSON object.")
    kind, text, line = anchor.get("kind"), anchor.get("text"), anchor.get("line")
    if not isinstance(kind, str) or kind not in ANCHOR_KINDS:
        raise ReplyError(400, "The anchor kind must be quote, item, row, paragraph, code, heading, or blockquote.")
    if not isinstance(text, str) or not one_line(text) or len(text) > MAX_ANCHOR_TEXT:
        raise ReplyError(400, f"The anchor text must have 1 to {MAX_ANCHOR_TEXT} characters.")
    if line is not None:
        # The page sends a line on a quote only for text selected inside one code block.
        if isinstance(line, bool) or not isinstance(line, int) or not 1 <= line <= MAX_LINE:
            raise ReplyError(400, "The anchor line must be a positive whole number.")
    return {"kind": kind, "text": text, "line": line}


def parse_submission(payload):
    """Validate the JSON body. Return (decision, comments, version).

    `version` is the version that the page showed, or None when the body has no valid one.
    """
    if not isinstance(payload, dict):
        raise ReplyError(400, "The body must be a JSON object.")
    decision = payload.get("decision")
    if not isinstance(decision, str) or decision not in DECISIONS:
        raise ReplyError(400, "The decision must be approve or changes.")
    sections = payload.get("sections", [])
    general = payload.get("general", "")
    if not isinstance(sections, list) or len(sections) > 500 or not isinstance(general, str):
        raise ReplyError(400, "The sections or the general comment are not valid.")
    comments = []
    for item in sections:
        if not isinstance(item, dict) or not isinstance(item.get("heading"), str) \
                or not isinstance(item.get("comment"), str):
            raise ReplyError(400, "A section entry is not valid.")
        anchor = parse_anchor(item.get("anchor"))
        if multi_line(item["comment"]):
            comments.append((item["heading"], anchor, item["comment"]))
    if multi_line(general):
        comments.append((None, None, general))
    if decision == "changes" and not comments:
        raise ReplyError(400, "Request changes needs one comment or more.")
    version = payload.get("version")
    if not (isinstance(version, str) and VERSION.fullmatch(version)):
        version = None
    return decision, comments, version


class Review:
    """The state of one review page: one file, one token, one reply."""

    def __init__(self, path, deliver="stdout", title=None, hc_terminal=None, root=None, tracked=(),
                 assets=None):
        self.path = Path(path).resolve()
        # The page files: those of `assets`, a host's folder, then the default ones.
        folders = [ASSETS]
        if assets is not None:
            # Path("") is Path("."): refuse an empty path in each form, not only the str "".
            if Path(assets) == Path(""):
                raise ValueError(f"The assets folder path is empty: {os.fspath(assets)!r}")
            folder = Path(assets).resolve()
            if not folder.is_dir():
                raise ValueError(f"The assets folder is not a directory: {os.fspath(assets)!r}")
            folders.insert(0, folder)
        self.static = static_files(folders)
        self.deliver = deliver
        self.title = title
        self.hc_terminal = hc_terminal
        # The repository top level and the files that Git tracked at start, for the file viewer.
        self.root = Path(root).resolve() if root is not None else None
        self.tracked = sorted(tracked) if self.root is not None else []
        self.tracked_set = frozenset(self.tracked)
        self.token = secrets.token_urlsafe(24)
        self.shown_version = None
        self.reply = None
        self.target = None
        self.lock = threading.Lock()
        self.finished = threading.Event()
        self.port = None

    def hosts(self):
        """The Host values that the server accepts."""
        return (f"127.0.0.1:{self.port}", f"localhost:{self.port}")

    def origins(self):
        """The Origin values that the server accepts: the same names as the Host values."""
        return tuple(f"http://{host}" for host in self.hosts())

    @property
    def target_label(self):
        if self.deliver == "hc":
            return f"terminal {self.hc_terminal} (through hc)"
        return "the agent that waits for this page"

    def read_file(self):
        data = self.path.read_bytes()
        return data, file_version(data)

    def document(self):
        data, version = self.read_file()
        self.shown_version = version
        return {
            "file_name": self.path.name,
            "path": str(self.path),
            "title": self.title,
            "version": version,
            "markdown": data.decode("utf-8", errors="replace"),
            "target": self.target_label,
        }

    def source(self, name):
        """The text of one tracked file, or None when the file viewer may not send it.

        The name must be on the list from start, and so must the file that it resolves to: a
        tracked symlink to an ignored file, such as `.env`, or into `.git/` is refused. The file
        must be a regular file of at most MAX_SOURCE_BYTES, with no NUL byte.
        """
        if self.root is None or name not in self.tracked_set:
            return None
        try:
            real = (self.root / name).resolve(strict=True)
        except (OSError, RuntimeError):
            return None
        target = real.relative_to(self.root).as_posix() if real.is_relative_to(self.root) else None
        if target not in self.tracked_set:
            return None
        # O_NONBLOCK: a FIFO put in place of a tracked file must not hang the request.
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            descriptor = os.open(real, flags)
        except OSError:
            return None
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SOURCE_BYTES:
                return None
            with os.fdopen(descriptor, "rb", closefd=False) as handle:
                data = handle.read(MAX_SOURCE_BYTES + 1)
        except OSError:
            return None
        finally:
            os.close(descriptor)
        if len(data) > MAX_SOURCE_BYTES or b"\0" in data:
            return None
        return data.decode("utf-8", errors="replace")

    def compose(self, payload):
        """The reply policy: validate the JSON body and build the reply.

        Return (reply, answer): the reply text, and the fields of the page answer (`decision`,
        `version`, `warning`, and any other). Refuse the body only by raising ReplyError, with its
        HTTP status: any other exception drops the request. `submit` calls it under the lock,
        after the one-reply check; a host's subclass overrides it to change the policy.
        """
        decision, comments, version = parse_submission(payload)
        try:
            _, current = self.read_file()
        except OSError:
            current = None
        # Name the version that the submitting page showed. A body with no valid version gets
        # the last version that any page loaded, and a warning.
        shown = version or self.shown_version
        warning = version is None or current != shown
        reply = format_reply(self.path, shown, decision, warning, comments)
        return reply, {"decision": DECISIONS[decision], "version": shown, "warning": warning}

    def submit(self, payload):
        """Build the reply with `compose`, deliver it once, and return the JSON answer for the page."""
        with self.lock:
            if self.finished.is_set():
                raise ReplyError(409, "A reply was already sent.")
            if self.shown_version is None:
                raise ReplyError(409, "The page has not loaded the file yet.")
            reply, answer = self.compose(payload)
            check_utf8(reply)
            if len(reply.encode("utf-8")) > MAX_REPLY_BYTES:
                raise ReplyError(413, "The reply is too long. Shorten the comments.")
            self.deliver_reply(reply)
            self.reply = reply
            self.target = self.target_label
            self.finished.set()
        return {"ok": True, **answer, "target": self.target}

    def deliver_reply(self, reply):
        if self.deliver != "hc":
            return
        try:
            done = subprocess.run(
                ["hc", "send", self.hc_terminal, reply],
                capture_output=True, text=True, timeout=HC_TIMEOUT_SECONDS,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise ReplyError(502, f"hc send failed: {error}") from error
        if done.returncode != 0:
            detail = (done.stderr or done.stdout).strip()[:300]
            raise ReplyError(502, f"hc send failed (exit {done.returncode}): {detail}")


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "review-page"
    sys_version = ""

    @property
    def review(self):
        return self.server.review

    def log_message(self, format, *args):  # keep the terminal clean
        pass

    def end_headers(self):
        for name, value in HEADERS.items():
            self.send_header(name, value)
        super().end_headers()

    def send_body(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, data):
        self.send_body(status, "application/json; charset=utf-8", json.dumps(data).encode())

    def send_text(self, status, text):
        self.send_body(status, "text/plain; charset=utf-8", (text + "\n").encode())

    def route(self):
        """Return the path after the token, or None when the request is refused."""
        if self.headers.get("Host") not in self.review.hosts():
            self.send_text(403, "Forbidden: wrong host.")
            return None
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        parts = path.split("/", 2)
        given = parts[1] if len(parts) > 1 else ""
        if not secrets.compare_digest(given.encode(), self.review.token.encode()):
            self.send_text(403, "Forbidden: missing or wrong token.")
            return None
        if len(parts) == 2:
            self.send_response(301)
            self.send_header("Location", f"/{given}/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        return parts[2]

    def do_GET(self):
        rest = self.route()
        if rest is None:
            return
        if rest in self.review.static:
            path, content_type = self.review.static[rest]
            self.send_body(200, content_type, path.read_bytes())
        elif rest == "doc":
            try:
                self.send_json(200, self.review.document())
            except OSError as error:
                self.send_text(500, f"Cannot read the file: {error}")
        elif rest == "files":
            self.send_json(200, {"files": self.review.tracked})
        elif rest == "file":
            # Each refusal is the same 404, so the answer tells nothing about files off the list.
            query = self.path.split("#", 1)[0].partition("?")[2]
            names = urllib.parse.parse_qs(query, keep_blank_values=True).get("path", [])
            text = self.review.source(names[0]) if len(names) == 1 else None
            if text is None:
                self.send_text(404, "Not found.")
            else:
                self.send_json(200, {"path": names[0], "text": text})
        else:
            self.send_text(404, "Not found.")

    do_HEAD = do_GET

    def do_POST(self):
        rest = self.route()
        if rest is None:
            return
        if rest != "submit":
            self.send_text(404, "Not found.")
            return
        origin = self.headers.get("Origin")
        if origin is not None and origin not in self.review.origins():
            self.send_text(403, "Forbidden: wrong origin.")
            return
        if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            self.send_text(415, "The body must be application/json.")
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self.send_text(411, "Content-Length is required.")
            return
        if length < 0 or length > MAX_BODY_BYTES:
            self.send_text(413, "The body is too large.")
            return
        try:
            try:
                payload = json.loads(self.rfile.read(length))
            except (ValueError, RecursionError):  # bad JSON, invalid UTF-8, or nesting too deep
                self.send_json(400, {"ok": False, "error": "The body is not valid JSON."})
                return
            try:
                answer = self.review.submit(payload)
            except ReplyError as error:
                self.send_json(error.status, {"ok": False, "error": error.message})
            else:
                self.send_json(200, answer)
        finally:
            # Stop after the reply is recorded, also when the response write fails.
            if self.review.finished.is_set():
                self.server.stop = True

    def refuse(self):
        if self.route() is not None:
            self.send_text(405, "Method not allowed.")

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, review):
        super().__init__(("127.0.0.1", 0), Handler)
        self.review = review
        self.stop = False
        review.port = self.server_address[1]

    def run(self, timeout=TIMEOUT_SECONDS):
        """Serve until one reply is sent, or until the timeout. Return True when a reply was sent."""
        deadline = time.monotonic() + timeout
        self.timeout = 0.5
        try:
            while not self.stop and time.monotonic() < deadline:
                self.handle_request()
            time.sleep(0.2)  # let the last response reach the browser
        finally:
            self.server_close()
        return self.review.finished.is_set()


def page_url(review):
    return f"http://127.0.0.1:{review.port}/{review.token}/"


def git_root(root):
    """Return (top level, tracked paths) of the Git work tree at `root`. Raise SystemExit(BAD_ROOT)."""
    try:
        top = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel"],
                             capture_output=True, text=True, timeout=60)
        if top.returncode != 0 or not top.stdout.strip():
            raise OSError((top.stderr.strip() or "not a Git work tree").splitlines()[-1])
        resolved = Path(top.stdout.strip()).resolve()
        listed = subprocess.run(["git", "-C", str(resolved), "ls-files", "-z"],
                                capture_output=True, timeout=60)
        if listed.returncode != 0:
            raise OSError("git ls-files failed")
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"review-page: cannot use --root {root}: {error}", file=sys.stderr)
        raise SystemExit(BAD_ROOT)
    tracked = []
    for raw in listed.stdout.split(b"\0"):
        try:
            name = raw.decode("utf-8")
        except UnicodeDecodeError:  # the page cannot name such a path
            continue
        if name:
            tracked.append(name)
    return resolved, tracked


def start(path, deliver="stdout", title=None, root=None):
    """Create the server for a file. Raise SystemExit with a message for each failure."""
    path = Path(path)
    try:
        if not path.is_file():
            raise OSError("not a regular file")
        if path.stat().st_size > MAX_FILE_BYTES:
            raise OSError(f"the file is larger than {MAX_FILE_BYTES // 1_000_000} MB")
        path.read_bytes()
    except OSError as error:
        print(f"review-page: cannot use {path}: {error}", file=sys.stderr)
        raise SystemExit(3)
    terminal = os.environ.get("HC_TERMINAL_ID", "").strip()
    if deliver == "hc" and not terminal:
        print("review-page: --deliver hc needs HC_TERMINAL_ID.", file=sys.stderr)
        raise SystemExit(4)
    top, tracked = git_root(root) if root is not None else (None, ())
    review = Review(path, deliver, title, terminal or None, top, tracked)
    try:
        return Server(review)
    except OSError as error:
        print(f"review-page: cannot start the server: {error}", file=sys.stderr)
        raise SystemExit(6)


def open_browser(url):
    """Open the URL with the browser's stdout and stderr sent to /dev/null.

    A browser that inherits the command's output writes log lines there and keeps a pipe on it
    open after the command exits. No server thread runs yet, so the descriptor swap is safe.
    """
    sys.stdout.flush()
    sys.stderr.flush()
    saved = [os.dup(1), os.dup(2)]
    devnull = os.open(os.devnull, os.O_WRONLY)
    try:
        os.dup2(devnull, 1)
        os.dup2(devnull, 2)
        try:
            opened = webbrowser.open(url)
        except Exception:  # webbrowser can fail in many ways; the URL is already printed
            opened = False
    finally:
        os.dup2(saved[0], 1)
        os.dup2(saved[1], 2)
        for descriptor in (devnull, *saved):
            os.close(descriptor)
    if not opened:
        print("review-page: no browser opened. Open the URL by hand.", file=sys.stderr)


def command_open(args):
    server = start(args.file, args.deliver, args.title, args.root)
    url = page_url(server.review)
    print(f"Review page: {url}", flush=True)
    open_browser(url)
    if args.deliver == "hc":
        if os.fork() != 0:
            return 0
        os.setsid()
        devnull = os.open(os.devnull, os.O_RDWR)
        for descriptor in (0, 1, 2):
            os.dup2(devnull, descriptor)
        server.run()
        return 0
    try:
        sent = server.run()
    except KeyboardInterrupt:
        return 130
    if not sent:
        print("review-page: no reply in 24 hours. The server stopped.", file=sys.stderr)
        return 5
    print(server.review.reply, flush=True)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="Show a Markdown file as a review page.")
    commands = parser.add_subparsers(dest="command", required=True)
    open_parser = commands.add_parser("open", help="open a file in the review page")
    open_parser.add_argument("file")
    open_parser.add_argument("--deliver", choices=("stdout", "hc"), default="stdout")
    open_parser.add_argument("--title", help="text for the page header (default: the first # heading)")
    open_parser.add_argument("--root", help="Git repository whose tracked files the page links to")
    args = parser.parse_args(argv)
    return command_open(args)


if __name__ == "__main__":
    sys.exit(main())
