"""Unit and integration tests for review-page.py. Run:

    PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover review-page/tests
"""
import importlib.util
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
SCRIPT = SKILL / "scripts" / "review-page.py"
spec = importlib.util.spec_from_file_location("review_page", SCRIPT)
rp = importlib.util.module_from_spec(spec)
sys.modules["review_page"] = rp
spec.loader.exec_module(rp)

JS_RUNTIMES = (("gjs",), ("node",), ("bun",), ("deno", "run", "--allow-read"))


def start_js_check(name):
    """Run a headless check in tests/ with gjs, node, bun, or deno. None when none is installed."""
    command = next((c for c in JS_RUNTIMES if shutil.which(c[0])), None)
    if not command:
        return None
    return subprocess.run([shutil.which(command[0]), *command[1:], str(SKILL / "tests" / name),
                           str(SKILL / "assets")], capture_output=True, text=True, timeout=60)


def check_js_run(case, done):
    """Skip when no runtime ran the check. Else assert that it passed, and return its output."""
    if done is None:
        case.skipTest("none of gjs, node, bun, deno is installed")
    case.assertEqual(done.returncode, 0, done.stdout + done.stderr)
    return done.stdout


HOSTILE = '# Plan\n\n## One\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n## Two\n\ntext\n'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def request(url, method="GET", body=None, headers=None):
    """Return (status, headers, body bytes). Never raises on an HTTP error status."""
    data = None
    headers = dict(headers or {})
    if body is not None:
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with OPENER.open(req, timeout=10) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read()


class Running:
    """A review server on a temporary file, served in a thread."""

    def __init__(self, text=HOSTILE, deliver="stdout", terminal=None, root=None, make_review=None):
        """`make_review`, when given, makes the Review from the file path, as a host does."""
        self.dir = tempfile.mkdtemp(prefix="review-page-test-")
        self.file = Path(self.dir) / "plan.md"
        self.file.write_text(text, encoding="utf-8")
        if terminal:
            os.environ["HC_TERMINAL_ID"] = terminal
        if make_review is None:
            self.server = rp.start(self.file, deliver, root=root)
        else:
            self.server = rp.Server(make_review(self.file))
        self.review = self.server.review
        self.base = rp.page_url(self.review)
        self.result = []
        self.thread = threading.Thread(target=lambda: self.result.append(self.server.run(timeout=30)))
        self.thread.start()

    def load(self):
        status, _, body = request(self.base + "doc")
        assert status == 200, status
        self.doc = json.loads(body)
        return self.doc

    def submit(self, body, **kwargs):
        """Submit like the page: the body carries the version of the last load. Pass an own version to override."""
        if isinstance(body, dict) and "version" not in body and getattr(self, "doc", None):
            body = {**body, "version": self.doc["version"]}
        return request(self.base + "submit", "POST", body, **kwargs)

    def close(self):
        self.server.stop = True
        self.thread.join(10)
        shutil.rmtree(self.dir, ignore_errors=True)


class ServerCase(unittest.TestCase):
    def start(self, **kwargs):
        running = Running(**kwargs)
        self.addCleanup(running.close)
        return running


class RawHtmlTest(ServerCase):
    def test_page_has_no_inline_script_and_the_file_text_stays_data(self):
        run = self.start()
        status, headers, page = request(run.base)
        self.assertEqual(status, 200)
        html = page.decode()
        self.assertNotIn("<script>alert", html)
        self.assertNotIn("onerror", html)
        # Each <script> tag loads a file; none has inline code.
        self.assertEqual(html.count("<script"), html.count("<script src="))
        self.assertNotIn("style=", html)
        # The hostile text travels only as JSON data, for the renderer to escape.
        doc = run.load()
        self.assertIn("<script>alert(1)</script>", doc["markdown"])

    def test_csp_header_on_every_kind_of_response(self):
        run = self.start()
        for url, method in ((run.base, "GET"), (run.base + "doc", "GET"), (run.base + "page.js", "GET"),
                            (run.base + "nothing", "GET"), (run.base.replace(run.review.token, "bad"), "GET")):
            status, headers, _ = request(url, method)
            csp = headers["Content-Security-Policy"]
            self.assertIn("script-src 'self'", csp, url)
            self.assertNotIn("unsafe-inline", csp)
            self.assertNotIn("unsafe-eval", csp)
            self.assertIn("default-src 'none'", csp)
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    def test_renderer_escapes_html(self):
        check_js_run(self, start_js_check("render-check.js"))


class StaticAssetTest(ServerCase):
    def referenced_assets(self):
        """Each local file that page.html, page.css, and code.js load."""
        assets = SKILL / "assets"
        html = (assets / "page.html").read_text()
        css = (assets / "page.css").read_text()
        code = (assets / "code.js").read_text()
        names = re.findall(r'(?:src|href)="([^"]+)"', html)
        names += re.findall(r"url\((fonts/[^)]+)\)", css)
        names += [name[2:] for name in re.findall(r"from '(\./[^']+)'", code)]
        return names

    def test_every_referenced_asset_is_served_with_its_type(self):
        run = self.start()
        names = self.referenced_assets()
        self.assertIn("code.js", names)
        self.assertTrue(any(name.endswith(".woff2") for name in names))
        self.assertTrue(any(name.startswith("highlight/languages/") for name in names))
        types = {".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2"}
        for name in names:
            status, headers, body = request(run.base + name)
            self.assertEqual(status, 200, name)
            self.assertTrue(body, name)
            self.assertTrue(headers["Content-Type"].startswith(types[Path(name).suffix]), name)

    def test_csp_allows_fonts_only_from_the_server(self):
        run = self.start()
        _, headers, _ = request(run.base + "fonts/ibm-plex-sans-latin-400-normal.woff2")
        csp = headers["Content-Security-Policy"]
        self.assertIn("font-src 'self'", csp)
        self.assertNotIn("http", csp)

    def test_page_and_css_load_nothing_from_outside(self):
        assets = SKILL / "assets"
        for name in ("page.html", "page.css", "logic.js", "comments.js", "page.js", "code.js",
                     "files.js", "viewer.js", "viewer.css", "layout.js", "layout.css"):
            text = (assets / name).read_text()
            self.assertNotRegex(text, r"(?:src|href|url\(|from )\s*=?\s*[\"']?https?://", name)
            self.assertNotIn("@import", text, name)

    def test_other_paths_get_404(self):
        run = self.start()
        for path in ("../scripts/review-page.py", "%2e%2e/scripts/review-page.py", "fonts/../page.js",
                     "highlight/LICENSE", "LICENSE-marked", "fonts/", "page.css/"):
            self.assertEqual(request(run.base + path)[0], 404, path)


class AssetsFolderTest(ServerCase):
    """A host passes a folder whose files are served before the default assets."""

    def folder(self, files):
        directory = Path(tempfile.mkdtemp(prefix="review-page-assets-"))
        self.addCleanup(shutil.rmtree, directory, True)
        for name, text in files.items():
            (directory / name).parent.mkdir(parents=True, exist_ok=True)
            (directory / name).write_text(text)
        return directory

    def start_with(self, assets):
        return self.start(make_review=lambda path: rp.Review(path, assets=assets))

    def test_the_default_layout_files_are_served(self):
        run = self.start()
        for name, kind in (("layout.js", "text/javascript"), ("layout.css", "text/css")):
            status, headers, _ = request(run.base + name)
            self.assertEqual(status, 200, name)
            self.assertTrue(headers["Content-Type"].startswith(kind), name)

    def test_a_folder_file_replaces_a_default_and_adds_a_file(self):
        assets = self.folder({"layout.js": "window.ReviewLayout = {};\n", "extra/pins.css": ".pin {}\n",
                              "notes.txt": "not served\n"})
        run = self.start_with(assets)
        self.assertEqual(request(run.base + "layout.js")[2], b"window.ReviewLayout = {};\n")
        status, headers, body = request(run.base + "extra/pins.css")
        self.assertEqual((status, body), (200, b".pin {}\n"))
        self.assertTrue(headers["Content-Type"].startswith("text/css"))
        self.assertEqual(request(run.base + "notes.txt")[0], 404)
        # The default files that the folder does not replace are still served.
        for name in ("", "page.js", "page.css", "layout.css", "fonts/ibm-plex-sans-latin-400-normal.woff2"):
            status, _, body = request(run.base + name)
            self.assertEqual(status, 200, name)
            self.assertEqual(body, (SKILL / "assets" / (name or "page.html")).read_bytes(), name)

    def test_a_folder_page_replaces_the_page(self):
        run = self.start_with(self.folder({"page.html": "<!doctype html><title>host</title>\n"}))
        self.assertEqual(request(run.base)[2], b"<!doctype html><title>host</title>\n")

    def test_two_servers_with_different_folders_serve_different_files(self):
        first = self.start_with(self.folder({"layout.js": "// first\n"}))
        second = self.start_with(self.folder({"layout.js": "// second\n"}))
        plain = self.start()
        self.assertEqual(request(first.base + "layout.js")[2], b"// first\n")
        self.assertEqual(request(second.base + "layout.js")[2], b"// second\n")
        self.assertEqual(request(plain.base + "layout.js")[2], (SKILL / "assets" / "layout.js").read_bytes())


    def test_a_relative_folder_is_resolved_when_the_review_is_made(self):
        assets = self.folder({"layout.js": "// relative\n"})
        here = os.getcwd()
        self.addCleanup(os.chdir, here)
        os.chdir(assets.parent)
        run = self.start_with(Path(assets.name))
        os.chdir(here)  # a later change of directory does not move the folder
        self.assertEqual(request(run.base + "layout.js")[2], b"// relative\n")

    def test_a_folder_that_is_not_a_directory_is_refused(self):
        page = self.folder({"plan.md": "# Plan\n", "layout.js": "// a file\n"})
        for assets, message in ((page / "missing", "not a directory"), (page / "layout.js", "not a directory"),
                                ("", "empty"), (Path(""), "empty"), (Path("."), "empty")):
            with self.assertRaisesRegex(ValueError, message, msg=repr(assets)):
                rp.Review(page / "plan.md", assets=assets)


class TokenTest(ServerCase):
    def test_missing_and_wrong_token_get_403(self):
        run = self.start()
        port = run.review.port
        for path in ("/", "/doc", "/submit", "/wrong/", "/wrong/doc", "/" + "x" * len(run.review.token) + "/doc"):
            self.assertEqual(request(f"http://127.0.0.1:{port}{path}")[0], 403, path)
        status, _, _ = request(f"http://127.0.0.1:{port}/wrong/submit", "POST", {"decision": "approve"})
        self.assertEqual(status, 403)
        self.assertFalse(run.review.finished.is_set())

    def test_token_in_a_query_string_does_not_work(self):
        run = self.start()
        self.assertEqual(request(f"http://127.0.0.1:{run.review.port}/doc?t={run.review.token}")[0], 403)

    def test_good_token_works_and_a_bare_token_path_redirects(self):
        run = self.start()
        self.assertEqual(request(run.base)[0], 200)
        self.assertEqual(request(run.base.rstrip("/"))[0], 301)

    def test_wrong_host_gets_403(self):
        run = self.start()
        status, _, _ = request(run.base + "doc", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

    def test_cross_origin_post_gets_403(self):
        run = self.start()
        run.load()
        status, _, _ = run.submit({"decision": "approve"}, headers={"Origin": "http://evil.example"})
        self.assertEqual(status, 403)
        self.assertFalse(run.review.finished.is_set())

    def test_post_origin_accepts_the_same_names_as_the_host(self):
        run = self.start()
        run.load()
        port = run.review.port
        status, _, _ = run.submit({"decision": "approve"},
                                  headers={"Host": f"localhost:{port}", "Origin": f"http://localhost:{port}"})
        self.assertEqual(status, 200)

    def test_form_content_type_is_refused(self):
        run = self.start()
        run.load()
        status, _, _ = run.submit(b'{"decision":"approve"}', headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)

    def test_server_listens_only_on_loopback(self):
        run = self.start()
        self.assertEqual(run.server.server_address[0], "127.0.0.1")


class ReplyFormatTest(unittest.TestCase):
    def test_approve_without_comments(self):
        text = rp.format_reply("/tmp/plan.md", "abc123abc123", "approve", False, [])
        self.assertEqual(text, "[review-page] /tmp/plan.md\nVersion: abc123abc123\nDecision: APPROVED")

    def test_changes_with_section_and_general_comments(self):
        text = rp.format_reply("/tmp/plan.md", "abc123abc123", "changes", False,
                               [("Approach", None, "Too vague."), (None, None, "Add a risk row.\nAnd a test.")])
        self.assertEqual(text, "\n".join([
            "[review-page] /tmp/plan.md",
            "Version: abc123abc123",
            "Decision: CHANGES REQUESTED",
            "",
            '1. Section "Approach": Too vague.',
            "2. General: Add a risk row.",
            "   And a test.",
        ]))

    def test_warning_line_comes_after_decision(self):
        text = rp.format_reply("/tmp/plan.md", "abc123abc123", "approve", True, [])
        self.assertEqual(text.splitlines()[3], "Warning: the file changed after the page opened.")

    def test_control_characters_are_removed(self):
        text = rp.format_reply("/tmp/p.md", "v", "changes", False, [("A\x1b[2J\nB", None, "x\x1b[31my")])
        self.assertNotIn("\x1b", text)
        self.assertIn('Section "A [2J B"', text)

    def comment_line(self, anchor):
        text = rp.format_reply("/tmp/p.md", "v", "changes", False, [("Approach", anchor, "Say why.")])
        return text.splitlines()[-1]

    def test_quote_anchor_has_no_line(self):
        self.assertEqual(self.comment_line({"kind": "quote", "text": "one comment box", "line": None}),
                         '1. Section "Approach", quote "one comment box": Say why.')

    def test_item_anchor_with_a_line(self):
        self.assertEqual(self.comment_line({"kind": "item", "text": "Check the token", "line": 12}),
                         '1. Section "Approach", item "Check the token" (line 12): Say why.')

    def test_row_anchor_with_a_line(self):
        self.assertEqual(self.comment_line({"kind": "row", "text": "a | b", "line": 40}),
                         '1. Section "Approach", row "a | b" (line 40): Say why.')

    def test_block_anchors_with_a_line(self):
        for kind, text, line in (("paragraph", "The page shows one file.", 14), ("code", "npm test -- --watch", 21),
                                 ("heading", "Step 2: the server", 30), ("blockquote", "Note: keep the token.", 44)):
            with self.subTest(kind=kind):
                self.assertEqual(self.comment_line({"kind": kind, "text": text, "line": line}),
                                 f'1. Section "Approach", {kind} "{text}" (line {line}): Say why.')

    def test_quote_anchor_in_code_with_a_line(self):
        self.assertEqual(self.comment_line({"kind": "quote", "text": "x = 1", "line": 23}),
                         '1. Section "Approach", quote "x = 1" (line 23): Say why.')

    def test_item_and_row_anchors_without_a_line(self):
        self.assertEqual(self.comment_line({"kind": "item", "text": "x", "line": None}),
                         '1. Section "Approach", item "x": Say why.')
        self.assertEqual(self.comment_line({"kind": "row", "text": "a | b", "line": None}),
                         '1. Section "Approach", row "a | b": Say why.')

    def test_double_quote_in_anchor_text_is_escaped(self):
        self.assertEqual(self.comment_line({"kind": "item", "text": 'say "hi"', "line": 5}),
                         '1. Section "Approach", item "say \\"hi\\"" (line 5): Say why.')

    def test_escaped_pipe_in_row_text_stays(self):
        self.assertEqual(self.comment_line({"kind": "row", "text": "a \\| b | c", "line": 9}),
                         '1. Section "Approach", row "a \\| b | c" (line 9): Say why.')

    def test_anchor_text_is_one_line(self):
        line = self.comment_line({"kind": "quote", "text": "two\nlines\x1b[2J", "line": None})
        self.assertEqual(line, '1. Section "Approach", quote "two lines [2J": Say why.')


class CommentModelTest(unittest.TestCase):
    """comments.js builds the submit body in JS, and the server parses it in Python."""

    REPLIES = {
        "approve-empty": ["Decision: APPROVED"],
        "changes-in-order": [
            "Decision: CHANGES REQUESTED",
            "",
            '1. Section "Approach", item "First step" (line 5): ok',
            '2. Section "Steps": Too vague.',
            '3. Section "Steps", quote "one comment box": Why one box?',
            '4. Section "Steps", item "Check the \\"token\\"" (line 20): Add a test.',
            "   And a note.",
            '5. Section "Steps", row "a \\| b | c" (line 30): Say why.',
            '6. Section "Approach": Second Approach.',
            "7. General: Add a risk row.",
        ],
        "changes-after-fail": [
            "Decision: CHANGES REQUESTED",
            "",
            '1. Section "Approach", item "First step" (line 5): ok',
            '2. Section "Steps": Typed during the submit.',
            '3. Section "Steps", quote "one comment box": Why one box?',
            '4. Section "Steps", item "Check the \\"token\\"" (line 20): Add a test.',
            "   And a note.",
            '5. Section "Steps", row "a \\| b | c" (line 30): Say why.',
            '6. Section "Approach": Second Approach.',
            "7. General: Add a risk row.",
        ],
        "changes-general-only": ["Decision: CHANGES REQUESTED", "", "1. General: Only this."],
        "approve-with-comments": ["Decision: APPROVED", "", '1. Section "One": ok', "2. General: Thanks."],
        "changes-no-sections": ["Decision: CHANGES REQUESTED", "", "1. General: All comments here."],
        "changes-blocks": [
            "Decision: CHANGES REQUESTED",
            "",
            '1. Section "Steps", paragraph "Before the code block." (line 3): Fix paragraph.',
            '2. Section "Steps", code "const first = 1; run(first);" (line 5): Fix code.',
            '3. Section "Steps", quote "run(first);" (line 7): Fix quote.',
            '4. Section "Steps", heading "Fourth-level heading" (line 10): Fix heading.',
            '5. Section "Steps", blockquote "Note: keep the \\"token\\"." (line 12): Fix blockquote.',
        ],
    }

    @classmethod
    def setUpClass(cls):
        # One run of comments-check.js serves both tests.
        cls.done = start_js_check("comments-check.js")

    def test_comment_model_runs_headless(self):
        output = check_js_run(self, self.done)
        self.assertIn("all checks passed", output)

    def test_page_bodies_give_the_expected_reply(self):
        output = check_js_run(self, self.done)
        bodies = {}
        for line in output.splitlines():
            if line.startswith("BODY "):
                name, body = line[5:].split(" ", 1)
                bodies[name] = json.loads(body)
        self.assertEqual(sorted(bodies), sorted(self.REPLIES))
        for name, body in bodies.items():
            decision, comments, version = rp.parse_submission(body)
            self.assertEqual(version, body["version"], name)
            text = rp.format_reply("/tmp/plan.md", version, decision, False, comments)
            self.assertEqual(text.splitlines(), ["[review-page] /tmp/plan.md", f"Version: {version}",
                                                 *self.REPLIES[name]], name)


class FileRulesTest(unittest.TestCase):
    def test_file_viewer_rules_run_headless(self):
        output = check_js_run(self, start_js_check("files-check.js"))
        self.assertIn("files-check: all passed", output)


def missing_for_layout_check():
    """What layout-check.mjs needs and this machine lacks, or None. It imports Playwright from the global folder."""
    for tool in ("node", "npm"):
        if not shutil.which(tool):
            return f"{tool} is not installed"
    root = subprocess.run([shutil.which("npm"), "root", "-g"], capture_output=True, text=True, timeout=60)
    playwright = Path(root.stdout.strip()) / "playwright" / "index.js"
    if root.returncode != 0 or not playwright.is_file():
        return f"Playwright is not installed globally ({playwright} not found)"
    return None


class LayoutCheckTest(unittest.TestCase):
    def test_layout_hooks_run_in_a_browser(self):
        missing = missing_for_layout_check()
        if missing:
            self.skipTest(missing)
        done = subprocess.run([shutil.which("node"), str(SKILL / "tests" / "layout-check.mjs")],
                              capture_output=True, text=True, timeout=120)
        output = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, output)
        lines = output.splitlines()
        self.assertTrue(any(line.startswith("PASS ") for line in lines), output)
        self.assertFalse([line for line in lines if line.startswith("FAIL ")], output)


def git(directory, *args):
    subprocess.run(["git", "-C", str(directory), *args], check=True, capture_output=True)


def make_repository():
    """A temporary Git repository for the file viewer, and a directory outside it.

    Tracked: `src/app.py`, `docs/note.md`, `blob.bin` (a NUL byte), `big.txt` (over 1 MB),
    `out-link` (a symlink to a file outside), `in-link` (a symlink to `src/app.py`), `env-link`
    (a symlink to `.env`), and `config-link` (a symlink to `.git/config`).
    Ignored and untracked: `.env`.
    """
    base = Path(tempfile.mkdtemp(prefix="review-page-repo-"))
    repo = base / "repo"
    (repo / "src").mkdir(parents=True)
    (repo / "docs").mkdir()
    (repo / "src" / "app.py").write_text("".join(f"line {n}\n" for n in range(1, 21)))
    (repo / "docs" / "note.md").write_text("# Note\n")
    (repo / "blob.bin").write_bytes(b"text\0more")
    (repo / "big.txt").write_text("x" * (rp.MAX_SOURCE_BYTES + 1))
    (repo / ".gitignore").write_text(".env\n")
    (repo / ".env").write_text("SECRET=1\n")
    (base / "outside.txt").write_text("outside\n")
    os.symlink(base / "outside.txt", repo / "out-link")
    os.symlink("src/app.py", repo / "in-link")
    os.symlink(".env", repo / "env-link")
    os.symlink(".git/config", repo / "config-link")
    git(repo, "init", "-q")
    git(repo, "add", "src/app.py", "docs/note.md", "blob.bin", "big.txt", ".gitignore", "out-link", "in-link",
        "env-link", "config-link")
    return base, repo


class FileViewerTest(ServerCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("git"):
            raise unittest.SkipTest("git is not installed")
        cls.base, cls.repo = make_repository()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.base, ignore_errors=True)

    def file(self, run, path):
        return request(run.base + "file?path=" + urllib.parse.quote(path, safe=""))

    def test_files_lists_the_tracked_files(self):
        run = self.start(root=self.repo)
        status, headers, body = request(run.base + "files")
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(json.loads(body)["files"], [".gitignore", "big.txt", "blob.bin", "config-link",
                                                     "docs/note.md", "env-link", "in-link", "out-link",
                                                     "src/app.py"])

    def test_a_tracked_text_file_is_sent(self):
        run = self.start(root=self.repo)
        status, _, body = self.file(run, "src/app.py")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["path"], "src/app.py")
        self.assertEqual(data["text"], (self.repo / "src" / "app.py").read_text())
        # A symlink to a tracked file inside the root is sent too.
        self.assertEqual(json.loads(self.file(run, "in-link")[2])["text"], data["text"])

    def test_a_line_is_not_part_of_the_path(self):
        run = self.start(root=self.repo)
        self.assertEqual(self.file(run, "src/app.py:3")[0], 404)
        self.assertEqual(self.file(run, "src/app.py:3-5")[0], 404)

    def test_refused_paths_get_the_same_404(self):
        run = self.start(root=self.repo)
        refused = (
            ".env",  # ignored, and not on the list
            "../outside.txt",  # outside the root
            str(self.base / "outside.txt"),  # an absolute path
            str(self.repo / "src" / "app.py"),  # an absolute path inside the root
            "out-link",  # a tracked symlink out of the root
            "env-link",  # a tracked symlink to the ignored .env inside the root
            "config-link",  # a tracked symlink to .git/config inside the root
            "blob.bin",  # binary: a NUL byte
            "big.txt",  # over 1 MB
            "src",  # a directory
            "src/../src/app.py",  # not the exact path on the list
            "./src/app.py",
            "",
            "nothing.txt",
        )
        bodies = set()
        for path in refused:
            status, _, body = self.file(run, path)
            self.assertEqual(status, 404, path)
            bodies.add(body)
        self.assertEqual(bodies, {b"Not found.\n"})

    def test_a_query_without_one_path_is_refused(self):
        run = self.start(root=self.repo)
        for query in ("file", "file?", "file?name=src/app.py", "file?path=src/app.py&path=docs/note.md",
                      "file/src/app.py", "files/src/app.py"):
            self.assertEqual(request(run.base + query)[0], 404, query)

    def test_a_file_removed_after_start_is_refused(self):
        base, repo = make_repository()
        self.addCleanup(shutil.rmtree, base, True)
        run = self.start(root=repo)
        (repo / "docs" / "note.md").unlink()
        self.assertEqual(self.file(run, "docs/note.md")[0], 404)
        # A FIFO in place of a tracked file gets 404 at once, and does not hang the request.
        (repo / "src" / "app.py").unlink()
        os.mkfifo(repo / "src" / "app.py")
        self.assertEqual(self.file(run, "src/app.py")[0], 404)

    def test_the_token_and_host_checks_stay(self):
        run = self.start(root=self.repo)
        port = run.review.port
        for path in ("/files", "/file?path=src/app.py", "/wrong/files", "/wrong/file?path=src/app.py"):
            self.assertEqual(request(f"http://127.0.0.1:{port}{path}")[0], 403, path)
        status, _, _ = request(run.base + "files", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

    def test_without_a_root_there_are_no_files(self):
        run = self.start()
        status, _, body = request(run.base + "files")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"files": []})
        self.assertEqual(self.file(run, "src/app.py")[0], 404)

    def test_the_root_resolves_to_the_top_level(self):
        top, tracked = rp.git_root(self.repo / "src")
        self.assertEqual(top, self.repo.resolve())
        self.assertIn("src/app.py", tracked)
        self.assertNotIn(".env", tracked)

    def test_a_root_outside_a_work_tree_exits_7(self):
        for root in (self.base, self.repo / ".git", self.base / "missing"):
            with self.assertRaises(SystemExit) as caught, \
                    unittest.mock.patch("sys.stderr", new_callable=io.StringIO) as err:
                rp.git_root(root)
            self.assertEqual(caught.exception.code, rp.BAD_ROOT, root)
            self.assertIn("--root", err.getvalue())
        self.assertEqual(rp.BAD_ROOT, 7)


class SubmitTest(ServerCase):
    def test_approve_with_a_section_comment(self):
        run = self.start()
        doc = run.load()
        status, _, body = run.submit({"decision": "approve", "sections": [{"heading": "One", "comment": "ok"}], "general": ""})
        self.assertEqual(status, 200)
        answer = json.loads(body)
        self.assertEqual(answer["decision"], "APPROVED")
        self.assertFalse(answer["warning"])
        self.assertEqual(run.review.reply.splitlines()[:3],
                         [f"[review-page] {run.file.resolve()}", f"Version: {doc['version']}", "Decision: APPROVED"])
        self.assertIn('1. Section "One": ok', run.review.reply)

    def test_request_changes_without_a_comment_is_refused(self):
        run = self.start()
        run.load()
        for body in ({"decision": "changes"},
                     {"decision": "changes", "sections": [{"heading": "One", "comment": "  \n "}], "general": "  "}):
            status, _, raw = run.submit(body)
            self.assertEqual(status, 400)
            self.assertIn("one comment or more", json.loads(raw)["error"])
        self.assertFalse(run.review.finished.is_set())

    def test_request_changes_with_only_a_general_comment(self):
        run = self.start()
        run.load()
        status, _, _ = run.submit({"decision": "changes", "sections": [], "general": "Rework it."})
        self.assertEqual(status, 200)
        self.assertIn("Decision: CHANGES REQUESTED", run.review.reply)
        self.assertIn("1. General: Rework it.", run.review.reply)

    def test_bad_payloads_are_refused(self):
        run = self.start()
        run.load()
        for body in ([], {"decision": "maybe"}, {"decision": "approve", "sections": "x"},
                     {"decision": "approve", "sections": [{"heading": 1, "comment": "x"}]},
                     {"decision": ["approve"]}, {"decision": "approve", "sections": [["x"]]},
                     b"not json", b"\xff\xfe{}", b"[" * 100_000 + b"]" * 100_000):
            status, headers, raw = run.submit(body)
            self.assertEqual(status, 400, body)
            self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
            self.assertFalse(json.loads(raw)["ok"])
        self.assertFalse(run.review.finished.is_set())

    def test_anchored_comments_keep_their_order_and_name_the_anchor(self):
        run = self.start()
        run.load()
        sections = [
            {"heading": "One", "comment": "Whole section."},
            {"heading": "One", "comment": "Why?", "anchor": {"kind": "quote", "text": "alert(1)"}},
            {"heading": "One", "comment": "Drop it.", "anchor": {"kind": "item", "text": "first", "line": 7}},
            {"heading": "Two", "comment": "Wrong.", "anchor": {"kind": "row", "text": "a | b", "line": 12}},
            {"heading": "Two", "comment": "Plain.", "anchor": None},
        ]
        status, _, body = run.submit({"decision": "changes", "sections": sections, "general": "All."})
        self.assertEqual(status, 200, body)
        self.assertEqual(run.review.reply.splitlines()[4:], [
            '1. Section "One": Whole section.',
            '2. Section "One", quote "alert(1)": Why?',
            '3. Section "One", item "first" (line 7): Drop it.',
            '4. Section "Two", row "a | b" (line 12): Wrong.',
            '5. Section "Two": Plain.',
            "6. General: All.",
        ])

    def test_block_anchors_and_a_quote_with_a_line_name_the_line(self):
        run = self.start()
        run.load()
        sections = [
            {"heading": "One", "comment": "Shorter.", "anchor": {"kind": "paragraph", "text": "The page shows it.", "line": 5}},
            {"heading": "One", "comment": "Rename.", "anchor": {"kind": "heading", "text": "Step 2", "line": 9}},
            {"heading": "One", "comment": "Add a flag.", "anchor": {"kind": "code", "text": "make test", "line": 11}},
            {"heading": "One", "comment": "Why 2?", "anchor": {"kind": "quote", "text": "retry = 2", "line": 13}},
            {"heading": "Two", "comment": "Keep it.", "anchor": {"kind": "blockquote", "text": "Note: \"x\"", "line": 20}},
        ]
        status, _, body = run.submit({"decision": "changes", "sections": sections})
        self.assertEqual(status, 200, body)
        self.assertEqual(run.review.reply.splitlines()[4:], [
            '1. Section "One", paragraph "The page shows it." (line 5): Shorter.',
            '2. Section "One", heading "Step 2" (line 9): Rename.',
            '3. Section "One", code "make test" (line 11): Add a flag.',
            '4. Section "One", quote "retry = 2" (line 13): Why 2?',
            '5. Section "Two", blockquote "Note: \\"x\\"" (line 20): Keep it.',
        ])

    def test_anchor_with_an_empty_comment_is_dropped(self):
        run = self.start()
        run.load()
        sections = [{"heading": "One", "comment": " \n", "anchor": {"kind": "quote", "text": "x"}}]
        status, _, _ = run.submit({"decision": "approve", "sections": sections})
        self.assertEqual(status, 200)
        self.assertNotIn("quote", run.review.reply)

    def test_text_with_a_lone_surrogate_is_refused(self):
        run = self.start()
        run.load()
        version = run.doc["version"]
        for text in ('"general": "\\ud800"',
                     '"sections": [{"heading": "One", "comment": "x\\udfff"}]',
                     '"sections": [{"heading": "\\ud800", "comment": "x"}]',
                     '"sections": [{"heading": "One", "comment": "x", "anchor": {"kind": "quote", "text": "\\ud800"}}]'):
            body = ('{"decision": "changes", "version": "%s", %s}' % (version, text)).encode()
            status, headers, raw = run.submit(body)
            self.assertEqual(status, 400, body)
            self.assertIn("UTF-8", json.loads(raw)["error"], body)
        self.assertFalse(run.review.finished.is_set())

    def test_a_file_name_that_is_not_utf8_gets_400_not_a_dropped_request(self):
        directory = tempfile.mkdtemp(prefix="review-page-test-")
        self.addCleanup(shutil.rmtree, directory, True)
        name = os.path.join(os.fsencode(directory), b"d\xff.md")
        try:
            with open(name, "wb") as handle:
                handle.write(b"# Plan\n\n## One\n\ntext\n")
        except OSError as error:
            self.skipTest(f"the file system refuses a name that is not UTF-8: {error}")
        run = self.start(make_review=lambda _: rp.Review(os.fsdecode(name)))
        run.load()
        status, _, raw = run.submit({"decision": "approve"})
        self.assertEqual(status, 400)
        self.assertIn("UTF-8", json.loads(raw)["error"])
        self.assertFalse(run.review.finished.is_set())

    def test_bad_anchors_are_refused(self):
        run = self.start()
        run.load()
        long_text = "x" * (rp.MAX_ANCHOR_TEXT + 1)
        for anchor in ("quote", ["quote", "x"], 5,
                       {"kind": "word", "text": "x"}, {"kind": None, "text": "x"}, {"text": "x"},
                       {"kind": "quote"}, {"kind": "quote", "text": 5}, {"kind": "quote", "text": " \n "},
                       {"kind": "quote", "text": long_text},
                       {"kind": "quote", "text": "x", "line": 0},
                       {"kind": "list", "text": "x", "line": 3}, {"kind": "pre", "text": "x", "line": 3},
                       {"kind": "Paragraph", "text": "x", "line": 3},
                       {"kind": "paragraph", "text": " ", "line": 3}, {"kind": "code", "text": long_text, "line": 3},
                       {"kind": "heading", "text": "x", "line": -1}, {"kind": "code", "text": "x", "line": "4"},
                       {"kind": "blockquote", "text": "x", "line": 1.5}, {"kind": "paragraph", "text": "x", "line": False},
                       {"kind": "item", "text": "x", "line": 0}, {"kind": "item", "text": "x", "line": -2},
                       {"kind": "item", "text": "x", "line": "3"}, {"kind": "item", "text": "x", "line": 2.5},
                       {"kind": "row", "text": "x", "line": True},
                       {"kind": "row", "text": "x", "line": rp.MAX_LINE + 1}):
            with self.subTest(anchor=anchor):
                sections = [{"heading": "One", "comment": "c", "anchor": anchor}]
                status, _, raw = run.submit({"decision": "changes", "sections": sections})
                self.assertEqual(status, 400)
                self.assertIn("anchor", json.loads(raw)["error"])
        self.assertFalse(run.review.finished.is_set())

    def test_longest_anchor_text_is_accepted(self):
        run = self.start()
        run.load()
        text = "y" * (rp.MAX_ANCHOR_TEXT - 1) + "…"
        sections = [{"heading": "One", "comment": "c", "anchor": {"kind": "item", "text": text, "line": rp.MAX_LINE}}]
        status, _, _ = run.submit({"decision": "changes", "sections": sections})
        self.assertEqual(status, 200)
        self.assertIn(f'item "{text}" (line {rp.MAX_LINE})', run.review.reply)

    def test_submit_before_the_page_loaded_the_file_is_refused(self):
        run = self.start()
        self.assertEqual(run.submit({"decision": "approve"})[0], 409)

    def test_oversize_reply_is_refused(self):
        run = self.start()
        run.load()
        status, _, _ = run.submit({"decision": "changes", "general": "x" * 150_000})
        self.assertEqual(status, 413)


class ComposeTest(ServerCase):
    """A host changes the reply policy with `compose`, and keeps the one-reply guard."""

    class Short(rp.Review):
        def compose(self, payload):
            decision, comments, version = rp.parse_submission(payload)
            text = "short: " + " / ".join(comment for _, _, comment in comments)
            return text, {"decision": "NOTED", "version": "v1", "warning": False, "preview": text}

    def test_a_subclass_that_overrides_only_compose_sends_its_own_text(self):
        run = self.start(make_review=self.Short)
        run.load()
        status, _, body = run.submit({"decision": "approve", "general": "one",
                                      "sections": [{"heading": "One", "comment": "two"}]})
        self.assertEqual(status, 200)
        self.assertEqual(run.review.reply, "short: two / one")
        self.assertEqual(json.loads(body), {
            "ok": True, "decision": "NOTED", "version": "v1", "warning": False, "preview": "short: two / one",
            "target": "the agent that waits for this page",
        })
        self.assertTrue(run.review.finished.is_set())

    def test_a_second_submit_to_the_subclass_gets_409(self):
        run = self.start(make_review=self.Short)
        run.load()
        self.assertEqual(run.submit({"decision": "approve", "general": "one"})[0], 200)
        with self.assertRaises(rp.ReplyError) as caught:
            run.review.submit({"decision": "approve", "general": "again"})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(run.review.reply, "short: one")

    def test_the_subclass_reply_keeps_the_size_limit(self):
        class Long(rp.Review):
            def compose(self, payload):
                return "x" * (rp.MAX_REPLY_BYTES + 1), {"decision": "NOTED", "version": "", "warning": False}

        run = self.start(make_review=Long)
        run.load()
        self.assertEqual(run.submit({"decision": "approve"})[0], 413)
        self.assertFalse(run.review.finished.is_set())

    def test_compose_refuses_a_body_with_a_reply_error(self):
        class Strict(rp.Review):
            def compose(self, payload):
                raise rp.ReplyError(422, "Write the comment in English.")

        run = self.start(make_review=Strict)
        run.load()
        status, _, body = run.submit({"decision": "approve"})
        self.assertEqual((status, json.loads(body)), (422, {"ok": False, "error": "Write the comment in English."}))
        self.assertFalse(run.review.finished.is_set())

    def test_a_reply_that_is_not_utf8_is_refused_and_the_review_stays_open(self):
        class Copy(rp.Review):
            def compose(self, payload):
                return "copied: " + payload["general"], {"decision": "NOTED", "version": "", "warning": False}

        run = self.start(make_review=Copy)
        run.load()
        status, _, raw = run.submit(b'{"decision": "approve", "general": "\\ud800"}')
        self.assertEqual(status, 400)
        self.assertIn("UTF-8", json.loads(raw)["error"])
        self.assertFalse(run.review.finished.is_set())
        self.assertEqual(run.submit({"decision": "approve", "general": "ok"})[0], 200)
        self.assertEqual(run.review.reply, "copied: ok")

    def test_another_error_in_compose_is_not_reported_as_bad_json(self):
        class Broken(rp.Review):
            def compose(self, payload):
                raise ValueError("a bug in the host")

        run = self.start(make_review=Broken)
        run.load()
        # The server drops the request; the error is the host's, not the body's.
        with unittest.mock.patch.object(rp.Server, "handle_error"), self.assertRaises(OSError):
            run.submit({"decision": "approve"})
        self.assertFalse(run.review.finished.is_set())


class VersionTest(ServerCase):
    def test_changed_file_adds_a_warning_and_keeps_the_shown_version(self):
        run = self.start()
        doc = run.load()
        run.file.write_text(HOSTILE + "\nMore text.\n", encoding="utf-8")
        status, _, body = run.submit({"decision": "approve"})
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["warning"])
        self.assertIn("Warning: the file changed after the page opened.", run.review.reply)
        self.assertIn(f"Version: {doc['version']}", run.review.reply)

    def test_second_tab_does_not_hide_the_change_from_the_first_page(self):
        run = self.start()
        first = run.load()
        run.file.write_text(HOSTILE + "\nChanged after the first tab loaded.\n", encoding="utf-8")
        second = run.load()  # a second tab or a reload
        self.assertNotEqual(first["version"], second["version"])
        status, _, body = run.submit({"decision": "approve", "version": first["version"]})
        self.assertEqual(status, 200)
        answer = json.loads(body)
        self.assertEqual(answer["version"], first["version"])
        self.assertTrue(answer["warning"])
        self.assertIn(f"Version: {first['version']}", run.review.reply)
        self.assertIn("Warning: the file changed after the page opened.", run.review.reply)

    def test_submit_without_a_valid_version_gets_a_warning(self):
        for version in (None, 5, "not-a-version", "ABCDEF123456"):
            with self.subTest(version=version):
                run = self.start()
                run.load()
                body = {"decision": "approve"}
                if version is not None:
                    body["version"] = version
                run.doc = None  # send the body as it is
                status, _, raw = run.submit(body)
                self.assertEqual(status, 200)
                self.assertTrue(json.loads(raw)["warning"])

    def test_reload_after_a_change_clears_the_warning(self):
        run = self.start()
        old = run.load()
        run.file.write_text(HOSTILE + "\nMore.\n", encoding="utf-8")
        new = run.load()
        self.assertNotEqual(old["version"], new["version"])
        run.submit({"decision": "approve"})
        self.assertNotIn("Warning", run.review.reply)

    def test_version_is_12_hex_digits_of_sha256(self):
        run = self.start()
        import hashlib
        self.assertEqual(run.load()["version"], hashlib.sha256(run.file.read_bytes()).hexdigest()[:12])


class StopTest(ServerCase):
    def test_server_stops_after_one_submit(self):
        run = self.start()
        run.load()
        self.assertEqual(run.submit({"decision": "approve"})[0], 200)
        run.thread.join(10)
        self.assertFalse(run.thread.is_alive())
        self.assertEqual(run.result, [True])
        with self.assertRaises(urllib.error.URLError):
            urllib.request.urlopen(run.base + "doc", timeout=2)

    def test_server_stops_when_the_response_write_fails(self):
        run = self.start()
        run.load()
        # The client resets the connection after the submit: the response write raises.
        with unittest.mock.patch.object(rp.Handler, "send_json", side_effect=ConnectionResetError):
            with self.assertRaises(OSError):  # the server closes the connection with no response
                run.submit({"decision": "approve"})
            run.thread.join(10)
        self.assertTrue(run.review.finished.is_set())
        self.assertFalse(run.thread.is_alive())
        self.assertEqual(run.result, [True])

    def test_second_submit_gets_409_while_the_server_is_still_up(self):
        run = self.start()
        run.load()
        run.review.finished.set()
        self.assertEqual(run.submit({"decision": "approve"})[0], 409)

    def test_an_invalid_body_after_the_reply_gets_409(self):
        # The one-reply check runs before compose, so it comes before the payload checks.
        for body in ({"decision": "maybe"}, {"decision": "changes"}, []):
            run = self.start()  # the server stops after any answer to a finished review
            run.load()
            run.review.finished.set()
            self.assertEqual(run.submit(body)[0], 409, body)

    def test_an_invalid_body_before_the_page_loaded_the_file_gets_409(self):
        run = self.start()
        for body in ({"decision": "maybe"}, {"decision": "changes"}, []):
            self.assertEqual(run.submit(body)[0], 409, body)

    def test_timeout_without_a_reply_returns_false(self):
        directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, directory, True)
        path = Path(directory) / "a.md"
        path.write_text("# A\n")
        server = rp.start(path)
        self.assertFalse(server.run(timeout=0.3))


class CommandTest(unittest.TestCase):
    def run_command(self, *args, env=None, **kwargs):
        full = dict(os.environ, BROWSER="true", PYTHONDONTWRITEBYTECODE="1")
        full.pop("HC_TERMINAL_ID", None)
        full.update(env or {})
        return subprocess.Popen([sys.executable, str(SCRIPT), *args], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, env=full, **kwargs)

    def test_deliver_stdout_prints_the_reply_and_exits_0(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plan.md"
            path.write_text(HOSTILE)
            process = self.run_command("open", str(path))
            self.addCleanup(process.kill)
            first = process.stdout.readline().strip()
            self.assertTrue(first.startswith("Review page: http://127.0.0.1:"), first)
            base = first.split(": ", 1)[1]
            self.assertEqual(request(base + "doc")[0], 200)
            status, _, _ = request(base + "submit", "POST",
                                   {"decision": "changes", "sections": [{"heading": "Two", "comment": "Fix it"}]})
            self.assertEqual(status, 200)
            out, err = process.communicate(timeout=15)
            self.assertEqual(process.returncode, 0, err)
            self.assertIn("Decision: CHANGES REQUESTED", out)
            self.assertIn('1. Section "Two": Fix it', out)

    def test_missing_file_exits_3(self):
        process = self.run_command("open", "/nonexistent/file.md")
        process.communicate(timeout=15)
        self.assertEqual(process.returncode, 3)

    def test_bad_root_exits_7(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plan.md"
            path.write_text("# A\n")
            process = self.run_command("open", str(path), "--root", directory)
            out, err = process.communicate(timeout=15)
            self.assertEqual(process.returncode, 7)
            self.assertEqual(out, "")
            self.assertIn("cannot use --root", err)

    def test_deliver_hc_without_a_terminal_exits_4(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plan.md"
            path.write_text("# A\n")
            process = self.run_command("open", str(path), "--deliver", "hc")
            process.communicate(timeout=15)
            self.assertEqual(process.returncode, 4)

    def test_deliver_hc_returns_at_once_and_runs_hc_send_on_submit(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "bin"
            fake.mkdir()
            log = Path(directory) / "hc.log"
            script = fake / "hc"
            script.write_text(f'#!/bin/sh\nprintf "%s\\n" "$1" "$2" "$3" > "{log}"\n')
            script.chmod(script.stat().st_mode | stat.S_IEXEC)
            path = Path(directory) / "plan.md"
            path.write_text(HOSTILE)
            env = {"HC_TERMINAL_ID": "t99", "PATH": f"{fake}:{os.environ['PATH']}"}
            process = self.run_command("open", str(path), "--deliver", "hc", env=env)
            out, err = process.communicate(timeout=15)  # returns at once
            self.assertEqual(process.returncode, 0, err)
            base = out.strip().split(": ", 1)[1]
            self.assertEqual(request(base + "doc")[0], 200)
            status, _, body = request(base + "submit", "POST", {"decision": "approve"})
            self.assertEqual(status, 200, body)
            self.assertIn("t99", json.loads(body)["target"])
            lines = log.read_text().splitlines()
            self.assertEqual(lines[:2], ["send", "t99"])
            self.assertEqual(lines[2], f"[review-page] {path.resolve()}")  # first line of the reply argument

    def test_browser_output_does_not_hold_the_command_open(self):
        with tempfile.TemporaryDirectory() as directory:
            pid_file = Path(directory) / "child.pid"
            browser = Path(directory) / "browser"
            browser.write_text("#!/bin/sh\necho browser-noise-out\necho browser-noise-err >&2\n"
                               f'sleep 30 &\necho $! > "{pid_file}"\nexit 0\n')
            browser.chmod(browser.stat().st_mode | stat.S_IEXEC)
            path = Path(directory) / "plan.md"
            path.write_text(HOSTILE)
            process = self.run_command("open", str(path), env={"BROWSER": str(browser)})
            self.addCleanup(process.kill)
            try:
                first = process.stdout.readline().strip()
                self.assertTrue(first.startswith("Review page: http://127.0.0.1:"), first)
                base = first.split(": ", 1)[1]
                status, _, body = request(base + "doc")
                self.assertEqual(status, 200)
                version = json.loads(body)["version"]
                status, _, _ = request(base + "submit", "POST", {"decision": "approve", "version": version})
                self.assertEqual(status, 200)
                out, err = process.communicate(timeout=15)  # a pipe held by the browser never ends
            finally:
                self.kill_pid_in(pid_file)  # the browser's child outlives the command
            self.assertEqual(process.returncode, 0, err)
            reply = rp.format_reply(str(path.resolve()), version, "approve", False, [])
            self.assertEqual(out, reply + "\n")
            self.assertEqual(err, "")

    @staticmethod
    def kill_pid_in(pid_file):
        try:
            os.kill(int(pid_file.read_text()), 9)
        except (OSError, ValueError):
            pass

    def test_hc_send_failure_keeps_the_server_for_a_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "bin"
            fake.mkdir()
            script = fake / "hc"
            script.write_text("#!/bin/sh\necho blocked >&2\nexit 1\n")
            script.chmod(script.stat().st_mode | stat.S_IEXEC)
            path = Path(directory) / "plan.md"
            path.write_text("# A\n\n## B\n\ntext\n")
            old_path = os.environ["PATH"]
            os.environ["PATH"] = f"{fake}:{old_path}"
            self.addCleanup(os.environ.__setitem__, "PATH", old_path)
            run = Running(deliver="hc", terminal="t1")
            self.addCleanup(run.close)
            run.load()
            status, _, body = run.submit({"decision": "approve"})
            self.assertEqual(status, 502)
            self.assertIn("blocked", json.loads(body)["error"])
            self.assertFalse(run.review.finished.is_set())


if __name__ == "__main__":
    unittest.main()
