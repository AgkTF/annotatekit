"""The loopback server of one annotatekit page: one file, one token, one reply.

A host makes a `Session` with its reply policy `compose`, serves it with `Server(session).run()`,
and hands the reply on. The routes and statuses are in protocol.md. Only the standard library.
"""
import hashlib
import http.server
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from collections.abc import Mapping
from pathlib import Path

WEB = Path(__file__).resolve().parent / "web"
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".woff2": "font/woff2",
}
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
MAX_SOURCE_BYTES = 1_000_000  # a repository file that the file viewer shows
MAX_BODY_BYTES = 1_000_000
MAX_REPLY_BYTES = 100_000
TIMEOUT_SECONDS = 24 * 60 * 60
HC_TIMEOUT_SECONDS = 120
DEFAULT_TARGET = "the agent that waits for this page"
VERSION = re.compile(r"[0-9a-f]{12}")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f  ]")
ANCHOR_KINDS = ("quote", "item", "row", "paragraph", "code", "heading", "blockquote")
MAX_ANCHOR_TEXT = 201  # the page keeps the first 200 characters and adds "…"
MAX_LINE = 10_000_000
MAX_SECTIONS = 500


class ReplyError(Exception):
    """A submit that the server refuses. It carries the HTTP status."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def one_line(text):
    """The text on one line, with no control character."""
    return CONTROL.sub(" ", str(text)).replace("\n", " ").replace("\t", " ").strip()


def multi_line(text):
    """The text with its line breaks, with no other control character."""
    text = str(text).replace("\r\n", "\n").replace("\r", "\n")
    return CONTROL.sub(" ", text.replace("\t", "    ")).strip()


def file_version(data):
    """The first 12 hex digits of the sha256 of the file bytes."""
    return hashlib.sha256(data).hexdigest()[:12]


def display_path(path):
    """The path as text that encodes as UTF-8: a byte that is not valid UTF-8 shows as U+FFFD."""
    return os.fsencode(path).decode("utf-8", errors="replace")


def static_files(folders):
    """Map each URL path under the token to (file, content type). Only these paths are served.

    The first folder that has a path wins. The empty path is page.html.
    """
    files = {}
    for folder in reversed([Path(folder) for folder in folders]):
        for path in sorted(folder.rglob("*")):
            if path.is_file() and path.suffix in TYPES:
                files[path.relative_to(folder).as_posix()] = (path, TYPES[path.suffix])
    if "page.html" in files:
        files[""] = files["page.html"]
    return files


def assets_folder(folder):
    """Resolve one assets folder. Raise ValueError for an empty path or a path that is not a directory."""
    # Path("") is Path("."): refuse an empty path in each form, not only the str "".
    if Path(folder) == Path(""):
        raise ValueError(f"The assets folder path is empty: {os.fspath(folder)!r}")
    resolved = Path(folder).resolve()
    if not resolved.is_dir():
        raise ValueError(f"The assets folder is not a directory: {os.fspath(folder)!r}")
    return resolved


def parse_anchor(anchor):
    """Check the anchor of a section entry. Return None or {kind, text, line}."""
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


def parse_comments(payload):
    """Check the comments of a submit body. Return (comments, version).

    `comments` is a list of (heading, anchor, text), in the order of the body: the section entries,
    then the general comment. `heading` is None for the general comment. `anchor` is None, or a
    dict with `kind`, `text`, and `line` (None for no line). A comment with no text other than
    space is left out. `version` is the version that the page showed, or None when the body has no
    valid one. A host reads its own fields, such as a decision, from the payload.
    """
    if not isinstance(payload, dict):
        raise ReplyError(400, "The body must be a JSON object.")
    sections = payload.get("sections", [])
    general = payload.get("general", "")
    if not isinstance(sections, list) or len(sections) > MAX_SECTIONS or not isinstance(general, str):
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
    version = payload.get("version")
    if not (isinstance(version, str) and VERSION.fullmatch(version)):
        version = None
    return comments, version


def deliver_hc(terminal):
    """A `deliver` callable that runs `hc send <terminal> <reply>`. A failure raises ReplyError(502)."""

    def deliver(reply):
        try:
            done = subprocess.run(
                ["hc", "send", terminal, reply],
                capture_output=True, text=True, timeout=HC_TIMEOUT_SECONDS,
            )
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            raise ReplyError(502, f"hc send failed: {error}") from error
        if done.returncode != 0:
            detail = (done.stderr or done.stdout).strip()[:300]
            raise ReplyError(502, f"hc send failed (exit {done.returncode}): {detail}")

    return deliver


class Session:
    """The state of one page: one file, one token, one reply.

    `compose(session, payload)` is the host's reply policy. It returns (reply, answer): the reply
    text, and the fields that the page answer adds. It refuses a body only by raising ReplyError;
    any other exception drops the request. `assets` is a list of folders whose files the server
    sends before the files of `web/`: the first folder with a path wins. `deliver` is None, which
    keeps the reply in `session.reply` for the host, or a callable `deliver(reply)` that raises
    ReplyError(502) when it fails. `target` names who gets the reply, on the page and in the
    answer. `root` and `tracked` are the Git top level and its tracked files, for the file viewer.
    """

    def __init__(self, path, *, compose, assets=(), deliver=None, title=None, target=DEFAULT_TARGET,
                 root=None, tracked=()):
        if not callable(compose):
            raise TypeError("compose must be a callable compose(session, payload)")
        self.path = Path(path).resolve()
        self.compose = compose
        self.static = static_files([*(assets_folder(folder) for folder in assets), WEB])
        self.deliver = deliver
        self.title = title
        self.target = target
        self.root = Path(root).resolve() if root is not None else None
        self.tracked = sorted(tracked) if self.root is not None else []
        self.tracked_set = frozenset(self.tracked)
        self.token = secrets.token_urlsafe(24)
        self.shown_version = None
        self.reply = None
        self.lock = threading.Lock()
        self.finished = threading.Event()
        self.port = None

    def hosts(self):
        """The Host values that the server accepts."""
        return (f"127.0.0.1:{self.port}", f"localhost:{self.port}")

    def origins(self):
        """The Origin values that the server accepts: the same names as the Host values."""
        return tuple(f"http://{host}" for host in self.hosts())

    def read_file(self):
        """The file bytes and their version."""
        data = self.path.read_bytes()
        return data, file_version(data)

    def document(self):
        """The answer to `GET doc`. It records the version that the page shows."""
        data, version = self.read_file()
        self.shown_version = version
        return {
            "file_name": display_path(self.path.name),
            "path": display_path(self.path),
            "title": self.title,
            "version": version,
            "markdown": data.decode("utf-8", errors="replace"),
            "target": self.target,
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

    def submit(self, payload):
        """Build the reply with `compose`, deliver it once, and return the JSON answer for the page.

        The order: the lock, the one-reply checks (409), `compose`, the UTF-8 check (400), the NUL
        check (400), the size check (413), the delivery, and the finish step. A refused reply keeps
        the page open. A `compose` that returns other than a str and a mapping raises TypeError
        before the delivery: the request is dropped, and the page stays open.
        """
        with self.lock:
            if self.finished.is_set():
                raise ReplyError(409, "A reply was already sent.")
            if self.shown_version is None:
                raise ReplyError(409, "The page has not loaded the file yet.")
            reply, answer = self.compose(self, payload)
            if not isinstance(reply, str) or not isinstance(answer, Mapping):
                # A host bug, not a bad body: raise before anything is delivered or recorded.
                raise TypeError("compose must return (reply, answer): a str and a mapping, "
                                f"not ({type(reply).__name__}, {type(answer).__name__})")
            try:
                data = reply.encode("utf-8")
            except UnicodeEncodeError:
                # A lone surrogate that valid JSON can hold, copied into the reply.
                raise ReplyError(400, "The reply has a character that is not valid UTF-8.") from None
            if "\0" in reply:
                raise ReplyError(400, "The reply has a NUL character.")
            if len(data) > MAX_REPLY_BYTES:
                raise ReplyError(413, "The reply is too long. Shorten the comments.")
            if self.deliver is not None:
                self.deliver(reply)
            self.reply = reply
            self.finished.set()
        return {"ok": True, "target": self.target, **dict(answer)}


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "annotatekit"
    sys_version = ""

    @property
    def session(self):
        return self.server.session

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
        """Return the path after the token, percent-decoded, or None when the request is refused."""
        if self.headers.get("Host") not in self.session.hosts():
            self.send_text(403, "Forbidden: wrong host.")
            return None
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        parts = path.split("/", 2)
        given = parts[1] if len(parts) > 1 else ""
        if not secrets.compare_digest(given.encode(), self.session.token.encode()):
            self.send_text(403, "Forbidden: missing or wrong token.")
            return None
        if len(parts) == 2:
            self.send_response(301)
            self.send_header("Location", f"/{given}/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        return urllib.parse.unquote(parts[2])

    def do_GET(self):
        rest = self.route()
        if rest is None:
            return
        if rest in self.session.static:
            path, content_type = self.session.static[rest]
            self.send_body(200, content_type, path.read_bytes())
        elif rest == "doc":
            try:
                self.send_json(200, self.session.document())
            except OSError as error:
                self.send_text(500, f"Cannot read the file: {error}")
        elif rest == "files":
            self.send_json(200, {"files": self.session.tracked})
        elif rest == "file":
            # Each refusal is the same 404, so the answer tells nothing about files off the list.
            query = self.path.split("#", 1)[0].partition("?")[2]
            names = urllib.parse.parse_qs(query, keep_blank_values=True).get("path", [])
            text = self.session.source(names[0]) if len(names) == 1 else None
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
        if origin is not None and origin not in self.session.origins():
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
                answer = self.session.submit(payload)
            except ReplyError as error:
                self.send_json(error.status, {"ok": False, "error": error.message})
            else:
                self.send_json(200, answer)
        finally:
            # Stop after the reply is recorded, also when the response write fails.
            if self.session.finished.is_set():
                self.server.stop = True

    def refuse(self):
        if self.route() is not None:
            self.send_text(405, "Method not allowed.")

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = refuse


class Server(http.server.ThreadingHTTPServer):
    """The loopback server of one Session, on 127.0.0.1 at a random free port."""

    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, session):
        super().__init__(("127.0.0.1", 0), Handler)
        self.session = session
        self.stop = False
        session.port = self.server_address[1]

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
        return self.session.finished.is_set()


def page_url(session):
    """The page root: http://127.0.0.1:<port>/<token>/."""
    return f"http://127.0.0.1:{session.port}/{session.token}/"


def git_files(root):
    """Return (top level, tracked paths) of the Git work tree at `root`. Raise OSError.

    A tracked path that is not valid UTF-8 is left out: the page cannot name it.
    """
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
    except subprocess.TimeoutExpired as error:
        raise OSError(str(error)) from error
    tracked = []
    for raw in listed.stdout.split(b"\0"):
        try:
            name = raw.decode("utf-8")
        except UnicodeDecodeError:
            continue
        if name:
            tracked.append(name)
    return resolved, tracked


def open_browser(url):
    """Open the URL with the browser's stdout and stderr sent to /dev/null. Return True when a browser opened.

    A browser that inherits the command's output writes log lines there and keeps a pipe on it
    open after the command exits. Call it before any server thread runs: the descriptor swap is
    then safe.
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
        except Exception:  # webbrowser can fail in many ways; the caller prints the URL
            opened = False
    finally:
        os.dup2(saved[0], 1)
        os.dup2(saved[1], 2)
        for descriptor in (devnull, *saved):
            os.close(descriptor)
    return bool(opened)
