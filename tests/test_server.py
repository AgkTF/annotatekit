"""Unit and integration tests of the annotatekit server and the headless checks of the page. Run:

    PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover tests
"""
import io
import json
import os
import re
import shutil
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

ROOT = Path(__file__).resolve().parent.parent
TESTS = ROOT / "tests"
WEB = ROOT / "annotatekit" / "web"
sys.path.insert(0, str(ROOT))
import annotatekit  # noqa: E402
from annotatekit import server as ak  # noqa: E402

HOSTILE = '# Plan\n\n## One\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n## Two\n\ntext\n'


def plain_compose(session, payload):
    """A small reply policy for the tests: the file and the version, then one line per comment."""
    comments, version = annotatekit.parse_comments(payload)
    lines = [f"{annotatekit.display_path(session.path)} {version}"]
    for heading, anchor, text in comments:
        where = "General" if heading is None else heading
        if anchor:
            where += f" [{anchor['kind']} {anchor['text']!r} {anchor['line']}]"
        lines.append(f"{where}: {text}")
    return "\n".join(lines), {"count": len(comments)}


def run_node(script, *args, timeout=60):
    """Run a check in tests/ with node. None when node is not installed."""
    if not shutil.which("node"):
        return None
    return subprocess.run([shutil.which("node"), str(TESTS / script), *map(str, args)],
                          capture_output=True, text=True, timeout=timeout)


def check_node_run(case, done):
    """Skip when node did not run the check. Else assert that it passed, and return its output."""
    if done is None:
        case.skipTest("node is not installed")
    case.assertEqual(done.returncode, 0, done.stdout + done.stderr)
    return done.stdout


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
    """A server of one Session on a temporary file, served in a thread."""

    def __init__(self, text=HOSTILE, name="plan.md", **options):
        self.dir = tempfile.mkdtemp(prefix="annotatekit-test-")
        self.file = Path(self.dir) / name
        self.file.write_text(text, encoding="utf-8")
        options.setdefault("compose", plain_compose)
        self.session = annotatekit.Session(self.file, **options)
        self.server = annotatekit.Server(self.session)
        self.base = annotatekit.page_url(self.session)
        self.result = []
        self.thread = threading.Thread(target=lambda: self.result.append(self.server.run(timeout=30)))
        self.thread.start()

    def load(self):
        status, _, body = request(self.base + "doc")
        assert status == 200, status
        self.doc = json.loads(body)
        return self.doc

    def submit(self, body, **kwargs):
        """Submit like the page: the body carries the version of the last load."""
        if isinstance(body, dict) and "version" not in body and getattr(self, "doc", None):
            body = {**body, "version": self.doc["version"]}
        return request(self.base + "submit", "POST", body, **kwargs)

    def close(self):
        self.server.stop = True
        self.thread.join(10)
        shutil.rmtree(self.dir, ignore_errors=True)


class ServerCase(unittest.TestCase):
    def start(self, **options):
        running = Running(**options)
        self.addCleanup(running.close)
        return running

    def folder(self, files):
        directory = Path(tempfile.mkdtemp(prefix="annotatekit-assets-"))
        self.addCleanup(shutil.rmtree, directory, True)
        for name, text in files.items():
            (directory / name).parent.mkdir(parents=True, exist_ok=True)
            (directory / name).write_text(text)
        return directory


class PublicApiTest(unittest.TestCase):
    def test_the_package_exports_the_public_names(self):
        self.assertEqual(sorted(annotatekit.__all__), sorted([
            "ReplyError", "Server", "Session", "deliver_hc", "display_path", "git_files", "open_browser",
            "page_url", "parse_comments", "__version__"]))
        self.assertEqual(annotatekit.__version__, "0.1.0")

    def test_compose_is_required(self):
        with self.assertRaises(TypeError):
            annotatekit.Session(__file__)
        with self.assertRaises(TypeError):
            annotatekit.Session(__file__, compose="not callable")

    def test_the_version_in_pyproject_is_the_package_version(self):
        text = (ROOT / "pyproject.toml").read_text()
        self.assertIn(f'version = "{annotatekit.__version__}"', text)


class RawHtmlTest(ServerCase):
    def test_page_has_one_module_script_and_the_file_text_stays_data(self):
        run = self.start()
        status, headers, page = request(run.base)
        self.assertEqual(status, 200)
        html = page.decode()
        self.assertNotIn("<script>alert", html)
        self.assertNotIn("onerror", html)
        self.assertEqual(re.findall(r"<script[^>]*>", html), ['<script type="module" src="view/page.js">'])
        self.assertNotIn("style=", html)
        # The hostile text travels only as JSON data, for the renderer to escape.
        doc = run.load()
        self.assertIn("<script>alert(1)</script>", doc["markdown"])

    def test_csp_header_on_every_kind_of_response(self):
        run = self.start()
        for url in (run.base, run.base + "doc", run.base + "view/page.js", run.base + "nothing",
                    run.base.replace(run.session.token, "bad")):
            _, headers, _ = request(url)
            csp = headers["Content-Security-Policy"]
            self.assertIn("script-src 'self'", csp, url)
            self.assertNotIn("unsafe-inline", csp)
            self.assertNotIn("unsafe-eval", csp)
            self.assertIn("default-src 'none'", csp)
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    def test_renderer_escapes_html(self):
        check_node_run(self, run_node("render-check.mjs"))


class ModulesTest(unittest.TestCase):
    """The page is ES modules: no global names, one module script, imports that resolve."""

    def scripts(self):
        return [path for path in WEB.rglob("*.js") if "vendor" not in path.relative_to(WEB).parts]

    def test_no_global_assignment_outside_vendor(self):
        for path in self.scripts():
            text = path.read_text()
            self.assertNotRegex(text, r"\b(?:window|globalThis)\.[\w$]+\s*=(?!=)", path)
            self.assertNotRegex(text, r"\b(?:window|globalThis)\[", path)

    def test_every_relative_import_names_a_file(self):
        for path in self.scripts():
            for name in re.findall(r"^\s*(?:import|export)\b[^'\"]*?from\s+'(\.[^']+)'", path.read_text(), re.M):
                self.assertTrue((path.parent / name).is_file(), f"{path}: {name}")

    def test_the_web_folder_is_a_module_package_for_node(self):
        self.assertEqual(json.loads((WEB / "package.json").read_text()), {"type": "module"})


class StaticAssetTest(ServerCase):
    def referenced_assets(self):
        """Each local file that page.html, page.css, and the modules load, and the plugin styles."""
        html = (WEB / "page.html").read_text()
        css = (WEB / "page.css").read_text()
        names = re.findall(r'(?:src|href)="([^"]+)"', html)
        names += re.findall(r"url\((vendor/fonts/[^)]+)\)", css)
        for path in WEB.rglob("*.js"):
            if "vendor" in path.relative_to(WEB).parts:
                continue
            text = path.read_text()
            for name in re.findall(r"from\s+'(\.[^']+)'", text):
                names.append((path.parent / name).resolve().relative_to(WEB).as_posix())
            names += re.findall(r"styles: \['([^']+)'\]", text)
        return sorted(set(names))

    def test_every_referenced_asset_is_served_with_its_type(self):
        run = self.start()
        names = self.referenced_assets()
        for name in ("view/page.js", "core/render.js", "core/anchors.js", "core/comments.js", "host.js",
                     "vendor/marked.esm.js", "plugins/file-viewer/viewer.css"):
            self.assertIn(name, names)
        self.assertTrue(any(name.endswith(".woff2") for name in names))
        self.assertTrue(any(name.startswith("vendor/highlight/languages/") for name in names))
        types = {".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2"}
        for name in names:
            status, headers, body = request(run.base + name)
            self.assertEqual(status, 200, name)
            self.assertTrue(body, name)
            self.assertTrue(headers["Content-Type"].startswith(types[Path(name).suffix]), name)

    def test_csp_allows_fonts_only_from_the_server(self):
        run = self.start()
        _, headers, _ = request(run.base + "vendor/fonts/ibm-plex-sans-latin-400-normal.woff2")
        csp = headers["Content-Security-Policy"]
        self.assertIn("font-src 'self'", csp)
        self.assertNotIn("http", csp)

    def test_page_and_styles_load_nothing_from_outside(self):
        for path in WEB.rglob("*"):
            if path.suffix not in (".html", ".css", ".js") or "vendor" in path.relative_to(WEB).parts:
                continue
            text = path.read_text()
            self.assertNotRegex(text, r"(?:src|href|url\(|from )\s*=?\s*[\"']?https?://", path)
            self.assertNotIn("@import", text, path)

    def test_other_paths_get_404(self):
        run = self.start()
        for path in ("../server.py", "%2e%2e/server.py", "vendor/fonts/../../page.js", "vendor/highlight/LICENSE",
                     "vendor/LICENSE-marked", "vendor/fonts/", "page.css/", "package.json", "../__init__.py"):
            self.assertEqual(request(run.base + path)[0], 404, path)

    def test_a_percent_encoded_name_is_served(self):
        # R3: the server percent-decodes the path after the token before the static lookup.
        assets = self.folder({"my styles.css": ".a {}\n", "café.js": "// cafe\n"})
        run = self.start(assets=[assets])
        self.assertEqual(request(run.base + "my%20styles.css")[:3:2], (200, b".a {}\n"))
        self.assertEqual(request(run.base + urllib.parse.quote("café.js"))[:3:2], (200, b"// cafe\n"))
        self.assertEqual(request(run.base + "page%2Ecss")[0], 200)
        self.assertEqual(request(run.base + "%64oc")[0], 200)


class AssetsFolderTest(ServerCase):
    """A host passes folders whose files are served before the files of web/."""

    def test_a_folder_file_replaces_a_default_and_adds_a_file(self):
        assets = self.folder({"host.js": "export default {};\n", "extra/pins.css": ".pin {}\n",
                              "notes.txt": "not served\n"})
        run = self.start(assets=[assets])
        self.assertEqual(request(run.base + "host.js")[2], b"export default {};\n")
        status, headers, body = request(run.base + "extra/pins.css")
        self.assertEqual((status, body), (200, b".pin {}\n"))
        self.assertTrue(headers["Content-Type"].startswith("text/css"))
        self.assertEqual(request(run.base + "notes.txt")[0], 404)
        # The default files that the folder does not replace are still served.
        for name in ("", "view/page.js", "page.css", "layout.css", "vendor/fonts/ibm-plex-sans-latin-400-normal.woff2"):
            status, _, body = request(run.base + name)
            self.assertEqual(status, 200, name)
            self.assertEqual(body, (WEB / (name or "page.html")).read_bytes(), name)

    def test_the_first_folder_with_a_path_wins(self):
        first = self.folder({"host.js": "// first\n", "a.css": "/* a */\n"})
        second = self.folder({"host.js": "// second\n", "b.css": "/* b */\n"})
        run = self.start(assets=[first, second])
        self.assertEqual(request(run.base + "host.js")[2], b"// first\n")
        self.assertEqual(request(run.base + "a.css")[2], b"/* a */\n")
        self.assertEqual(request(run.base + "b.css")[2], b"/* b */\n")

    def test_a_folder_page_replaces_the_page(self):
        run = self.start(assets=[self.folder({"page.html": "<!doctype html><title>host</title>\n"})])
        self.assertEqual(request(run.base)[2], b"<!doctype html><title>host</title>\n")

    def test_two_servers_with_different_folders_serve_different_files(self):
        first = self.start(assets=[self.folder({"host.js": "// first\n"})])
        second = self.start(assets=[self.folder({"host.js": "// second\n"})])
        plain = self.start()
        self.assertEqual(request(first.base + "host.js")[2], b"// first\n")
        self.assertEqual(request(second.base + "host.js")[2], b"// second\n")
        self.assertEqual(request(plain.base + "host.js")[2], (WEB / "host.js").read_bytes())

    def test_a_relative_folder_is_resolved_when_the_session_is_made(self):
        assets = self.folder({"host.js": "// relative\n"})
        here = os.getcwd()
        self.addCleanup(os.chdir, here)
        os.chdir(assets.parent)
        run = self.start(assets=[Path(assets.name)])
        os.chdir(here)  # a later change of directory does not move the folder
        self.assertEqual(request(run.base + "host.js")[2], b"// relative\n")

    def test_a_folder_that_is_not_a_directory_is_refused(self):
        page = self.folder({"plan.md": "# Plan\n", "host.js": "// a file\n"})
        for assets, message in ((page / "missing", "not a directory"), (page / "host.js", "not a directory"),
                                ("", "empty"), (Path(""), "empty"), (Path("."), "empty"), (".", "empty")):
            with self.assertRaisesRegex(ValueError, message, msg=repr(assets)):
                annotatekit.Session(page / "plan.md", compose=plain_compose, assets=[assets])


class TokenTest(ServerCase):
    def test_missing_and_wrong_token_get_403(self):
        run = self.start()
        port = run.session.port
        for path in ("/", "/doc", "/submit", "/wrong/", "/wrong/doc", "/" + "x" * len(run.session.token) + "/doc"):
            self.assertEqual(request(f"http://127.0.0.1:{port}{path}")[0], 403, path)
        status, _, _ = request(f"http://127.0.0.1:{port}/wrong/submit", "POST", {})
        self.assertEqual(status, 403)
        self.assertFalse(run.session.finished.is_set())

    def test_token_in_a_query_string_does_not_work(self):
        run = self.start()
        self.assertEqual(request(f"http://127.0.0.1:{run.session.port}/doc?t={run.session.token}")[0], 403)

    def test_good_token_works_and_a_bare_token_path_redirects(self):
        run = self.start()
        self.assertEqual(request(run.base)[0], 200)
        status, headers, _ = request(run.base.rstrip("/"))
        self.assertEqual(status, 301)
        self.assertEqual(headers["Location"], f"/{run.session.token}/")

    def test_wrong_host_gets_403(self):
        run = self.start()
        status, _, _ = request(run.base + "doc", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

    def test_cross_origin_post_gets_403(self):
        run = self.start()
        run.load()
        status, _, _ = run.submit({}, headers={"Origin": "http://evil.example"})
        self.assertEqual(status, 403)
        self.assertFalse(run.session.finished.is_set())

    def test_post_origin_accepts_the_same_names_as_the_host(self):
        run = self.start()
        run.load()
        port = run.session.port
        status, _, _ = run.submit({}, headers={"Host": f"localhost:{port}", "Origin": f"http://localhost:{port}"})
        self.assertEqual(status, 200)

    def test_server_listens_only_on_loopback(self):
        run = self.start()
        self.assertEqual(run.server.server_address[0], "127.0.0.1")


class ProtocolTest(ServerCase):
    """Each route and status of protocol.md."""

    def test_get_doc(self):
        run = self.start(title="A title")
        status, headers, body = request(run.base + "doc")
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        doc = json.loads(body)
        self.assertEqual(sorted(doc), ["file_name", "markdown", "path", "target", "title", "version"])
        self.assertEqual(doc["file_name"], "plan.md")
        self.assertEqual(doc["path"], str(run.file.resolve()))
        self.assertEqual(doc["title"], "A title")
        self.assertEqual(doc["markdown"], HOSTILE)
        self.assertEqual(doc["target"], "the agent that waits for this page")
        self.assertRegex(doc["version"], r"^[0-9a-f]{12}$")

    def test_version_is_12_hex_digits_of_sha256(self):
        import hashlib
        run = self.start()
        self.assertEqual(run.load()["version"], hashlib.sha256(run.file.read_bytes()).hexdigest()[:12])

    def test_get_doc_of_a_file_that_cannot_be_read_gets_500(self):
        run = self.start()
        run.file.unlink()
        self.assertEqual(request(run.base + "doc")[0], 500)

    def test_submit_answers_200_with_ok_and_target(self):
        run = self.start()
        run.load()
        status, headers, body = run.submit({"sections": [{"heading": "One", "comment": "ok"}], "general": "g"})
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertEqual(json.loads(body), {"ok": True, "target": "the agent that waits for this page", "count": 2})
        self.assertEqual(run.session.reply.splitlines()[1:], ["One: ok", "General: g"])

    def test_the_submit_body_shape(self):
        run = self.start()
        doc = run.load()
        body = {"sections": [
            {"heading": "One", "comment": "a"},
            {"heading": "One", "comment": "b", "anchor": {"kind": "quote", "text": "alert(1)"}},
            {"heading": "Two", "comment": "c", "anchor": {"kind": "row", "text": "x | y", "line": 9}},
        ], "general": "", "version": doc["version"], "decision": "host field"}
        self.assertEqual(run.submit(body)[0], 200)
        self.assertEqual(run.session.reply.splitlines(), [
            f"{run.file.resolve()} {doc['version']}", "One: a", "One [quote 'alert(1)' None]: b",
            "Two [row 'x | y' 9]: c"])

    def test_refused_bodies_get_400(self):
        run = self.start()
        run.load()
        for body in ([], "x", {"sections": "x"}, {"sections": [{"heading": 1, "comment": "x"}]},
                     {"sections": [["x"]]}, {"general": 5}, {"sections": [{}] * 501},
                     b"not json", b"\xff\xfe{}", b"[" * 100_000 + b"]" * 100_000):
            status, headers, raw = run.submit(body)
            self.assertEqual(status, 400, body if len(str(body)) < 80 else "long body")
            self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
            self.assertFalse(json.loads(raw)["ok"])
            self.assertTrue(json.loads(raw)["error"])
        self.assertFalse(run.session.finished.is_set())

    def test_bad_anchors_get_400(self):
        run = self.start()
        run.load()
        long_text = "x" * (ak.MAX_ANCHOR_TEXT + 1)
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
                       {"kind": "row", "text": "x", "line": ak.MAX_LINE + 1}):
            with self.subTest(anchor=anchor):
                sections = [{"heading": "One", "comment": "c", "anchor": anchor}]
                status, _, raw = run.submit({"sections": sections})
                self.assertEqual(status, 400)
                self.assertIn("anchor", json.loads(raw)["error"])
        self.assertFalse(run.session.finished.is_set())

    def test_each_anchor_kind_and_the_longest_text_are_accepted(self):
        for kind in ("quote", "item", "row", "paragraph", "code", "heading", "blockquote"):
            comments, _ = annotatekit.parse_comments(
                {"sections": [{"heading": "H", "comment": "c", "anchor": {"kind": kind, "text": "t", "line": 3}}]})
            self.assertEqual(comments, [("H", {"kind": kind, "text": "t", "line": 3}, "c")])
        text = "y" * (ak.MAX_ANCHOR_TEXT - 1) + "…"
        comments, _ = annotatekit.parse_comments(
            {"sections": [{"heading": "H", "comment": "c", "anchor": {"kind": "item", "text": text, "line": ak.MAX_LINE}}]})
        self.assertEqual(comments[0][1]["text"], text)

    def test_parse_comments_drops_empty_comments_and_reads_the_version(self):
        comments, version = annotatekit.parse_comments({
            "sections": [{"heading": "A", "comment": " \n", "anchor": {"kind": "quote", "text": "x"}},
                         {"heading": "A", "comment": "kept"}],
            "general": "  ", "version": "abcdef012345"})
        self.assertEqual((comments, version), ([("A", None, "kept")], "abcdef012345"))
        for bad in (None, 5, "not-a-version", "ABCDEF123456", "abcdef01234"):
            self.assertIsNone(annotatekit.parse_comments({"version": bad})[1], bad)

    def test_wrong_content_type_gets_415(self):
        run = self.start()
        run.load()
        self.assertEqual(run.submit(b"{}", headers={"Content-Type": "text/plain"})[0], 415)

    def test_no_content_length_gets_411(self):
        run = self.start()
        run.load()
        import http.client
        connection = http.client.HTTPConnection("127.0.0.1", run.session.port, timeout=10)
        self.addCleanup(connection.close)
        connection.putrequest("POST", f"/{run.session.token}/submit")
        connection.putheader("Content-Type", "application/json")
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 411)

    def test_a_body_too_large_gets_413(self):
        run = self.start()
        run.load()
        self.assertEqual(run.submit(b" " * (ak.MAX_BODY_BYTES + 1))[0], 413)

    def test_a_reply_too_long_gets_413(self):
        run = self.start()
        run.load()
        self.assertEqual(run.submit({"general": "x" * 150_000})[0], 413)
        self.assertFalse(run.session.finished.is_set())

    def test_a_failed_delivery_gets_502_and_the_page_stays_open(self):
        def refuse(reply):
            raise annotatekit.ReplyError(502, "hc send failed (exit 1): blocked")

        run = self.start(deliver=refuse)
        run.load()
        status, _, body = run.submit({})
        self.assertEqual((status, json.loads(body)["error"]), (502, "hc send failed (exit 1): blocked"))
        self.assertFalse(run.session.finished.is_set())

    def test_a_delivery_gets_the_reply_once(self):
        got = []
        run = self.start(deliver=got.append, target="terminal t9 (through hc)")
        run.load()
        status, _, body = run.submit({"general": "g"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["target"], "terminal t9 (through hc)")
        self.assertEqual(got, [run.session.reply])

    def test_other_methods_get_405_and_other_posts_404(self):
        run = self.start()
        for method in ("PUT", "DELETE", "PATCH", "OPTIONS"):
            self.assertEqual(request(run.base + "doc", method)[0], 405, method)
        self.assertEqual(request(run.base + "doc", "POST", {})[0], 404)
        self.assertEqual(request(run.base + "nothing")[0], 404)

    def test_a_second_submit_gets_409(self):
        run = self.start()
        run.load()
        run.session.finished.set()
        self.assertEqual(run.submit({})[0], 409)

    def test_a_submit_before_the_page_loaded_the_file_gets_409(self):
        run = self.start()
        self.assertEqual(run.submit({})[0], 409)


class SubmitOrderTest(ServerCase):
    """`submit` keeps the order: lock, the two 409 checks, compose, UTF-8, NUL, size, delivery, finish."""

    def test_an_invalid_body_after_the_reply_gets_409(self):
        for body in ({"sections": "x"}, []):
            run = self.start()  # the server stops after any answer to a finished session
            run.load()
            run.session.finished.set()
            self.assertEqual(run.submit(body)[0], 409, body)

    def test_an_invalid_body_before_the_page_loaded_the_file_gets_409(self):
        run = self.start()
        for body in ({"sections": "x"}, []):
            self.assertEqual(run.submit(body)[0], 409, body)

    def test_compose_runs_after_the_409_checks_and_before_the_reply_checks(self):
        calls = []

        def compose(session, payload):
            calls.append(payload)
            return payload["reply"], {}

        delivered = []
        run = self.start(compose=compose, deliver=delivered.append)
        self.assertEqual(run.submit({"reply": "early"})[0], 409)
        self.assertEqual(calls, [])
        run.load()
        for reply, status in (("\ud800", 400), ("a\0b", 400), ("x" * (ak.MAX_REPLY_BYTES + 1), 413)):
            self.assertEqual(run.submit(json.dumps({"reply": reply}).encode())[0], status, reply[:5])
        self.assertEqual(delivered, [])
        self.assertEqual(run.submit({"reply": "ok"})[0], 200)
        self.assertEqual(delivered, ["ok"])
        self.assertEqual(len(calls), 4)


class ComposeTest(ServerCase):
    """A host sets the reply policy with `compose`, and keeps the one-reply guard."""

    @staticmethod
    def short(session, payload):
        comments, _ = annotatekit.parse_comments(payload)
        text = "short: " + " / ".join(comment for _, _, comment in comments)
        return text, {"decision": "NOTED", "preview": text}

    def test_compose_sends_its_own_text_and_answer(self):
        run = self.start(compose=self.short)
        run.load()
        status, _, body = run.submit({"general": "one", "sections": [{"heading": "One", "comment": "two"}]})
        self.assertEqual(status, 200)
        self.assertEqual(run.session.reply, "short: two / one")
        self.assertEqual(json.loads(body), {
            "ok": True, "decision": "NOTED", "preview": "short: two / one",
            "target": "the agent that waits for this page",
        })
        self.assertTrue(run.session.finished.is_set())

    def test_compose_reads_the_session(self):
        seen = {}

        def compose(session, payload):
            data, version = session.read_file()
            seen.update(path=session.path, shown=session.shown_version, version=version, data=data)
            return "ok", {}

        run = self.start(compose=compose)
        doc = run.load()
        self.assertEqual(run.submit({})[0], 200)
        self.assertEqual(seen, {"path": run.file.resolve(), "shown": doc["version"], "version": doc["version"],
                                "data": HOSTILE.encode()})

    def test_a_target_in_the_answer_wins(self):
        # P-2: the answer is {"ok": true, "target": <label>, **answer}.
        run = self.start(compose=lambda session, payload: ("ok", {"target": "the host's own target"}))
        run.load()
        status, _, body = run.submit({})
        self.assertEqual((status, json.loads(body)), (200, {"ok": True, "target": "the host's own target"}))

    def test_a_second_submit_gets_409(self):
        run = self.start(compose=self.short)
        run.load()
        self.assertEqual(run.submit({"general": "one"})[0], 200)
        with self.assertRaises(annotatekit.ReplyError) as caught:
            run.session.submit({"general": "again"})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(run.session.reply, "short: one")

    def test_compose_refuses_a_body_with_a_reply_error(self):
        def strict(session, payload):
            raise annotatekit.ReplyError(422, "Write the comment in English.")

        run = self.start(compose=strict)
        run.load()
        status, _, body = run.submit({})
        self.assertEqual((status, json.loads(body)), (422, {"ok": False, "error": "Write the comment in English."}))
        self.assertFalse(run.session.finished.is_set())

    def test_a_reply_that_is_not_utf8_is_refused_and_the_page_stays_open(self):
        run = self.start(compose=lambda session, payload: ("copied: " + payload["general"], {}))
        run.load()
        status, _, raw = run.submit(b'{"general": "\\ud800"}')
        self.assertEqual(status, 400)
        self.assertIn("UTF-8", json.loads(raw)["error"])
        self.assertFalse(run.session.finished.is_set())
        self.assertEqual(run.submit({"general": "ok"})[0], 200)
        self.assertEqual(run.session.reply, "copied: ok")

    def test_a_reply_with_a_nul_is_refused_before_delivery(self):
        # X3: a NUL in the reply would make `hc send` raise; submit refuses it first.
        delivered = []
        run = self.start(compose=lambda session, payload: ("copied: " + payload["general"], {}),
                         deliver=delivered.append)
        run.load()
        status, _, raw = run.submit({"general": "a\u0000b"})
        self.assertEqual(status, 400)
        self.assertIn("NUL", json.loads(raw)["error"])
        self.assertEqual(delivered, [])
        self.assertFalse(run.session.finished.is_set())

    def test_a_bad_output_of_compose_is_raised_before_anything_is_sent(self):
        # C1: a host bug; nothing is delivered or recorded, and the page stays open.
        delivered = []
        outputs = [(None, {}), (b"bytes", {}), ("ok", None), ("ok", ["not", "a", "mapping"]), ("ok", "text")]
        run = self.start(compose=lambda session, payload: outputs.pop(0), deliver=delivered.append)
        run.load()
        for _ in range(5):
            with self.assertRaises(TypeError):
                run.session.submit({})
        self.assertEqual((delivered, run.session.reply, run.session.finished.is_set()), ([], None, False))
        with unittest.mock.patch.object(annotatekit.Server, "handle_error"), self.assertRaises(OSError):
            outputs.append(("ok", 5))
            run.submit({})
        self.assertFalse(run.session.finished.is_set())

    def test_a_mapping_answer_that_is_not_a_dict_is_accepted(self):
        import types
        run = self.start(compose=lambda session, payload: ("ok", types.MappingProxyType({"n": 1})))
        run.load()
        status, _, body = run.submit({})
        self.assertEqual((status, json.loads(body)["n"]), (200, 1))

    def test_another_error_in_compose_drops_the_request(self):
        def broken(session, payload):
            raise ValueError("a bug in the host")

        run = self.start(compose=broken)
        run.load()
        with unittest.mock.patch.object(annotatekit.Server, "handle_error"), self.assertRaises(OSError):
            run.submit({})
        self.assertFalse(run.session.finished.is_set())


class DisplayPathTest(ServerCase):
    """X1: a file name that is not valid UTF-8 shows with U+FFFD, in GET doc and in a reply."""

    def test_display_path(self):
        self.assertEqual(annotatekit.display_path("/tmp/plan.md"), "/tmp/plan.md")
        self.assertEqual(annotatekit.display_path(os.fsdecode(b"/tmp/d\xff.md")), "/tmp/d�.md")
        self.assertEqual(annotatekit.display_path(Path(os.fsdecode(b"d\xff.md"))), "d�.md")

    def test_a_file_name_that_is_not_utf8_gets_a_reply(self):
        directory = tempfile.mkdtemp(prefix="annotatekit-test-")
        self.addCleanup(shutil.rmtree, directory, True)
        name = os.path.join(os.fsencode(directory), b"d\xff.md")
        try:
            with open(name, "wb") as handle:
                handle.write(b"# Plan\n\n## One\n\ntext\n")
        except OSError as error:
            self.skipTest(f"the file system refuses a name that is not UTF-8: {error}")
        session = annotatekit.Session(os.fsdecode(name), compose=plain_compose)
        server = annotatekit.Server(session)
        thread = threading.Thread(target=server.run, kwargs={"timeout": 30})
        thread.start()
        self.addCleanup(thread.join, 10)
        self.addCleanup(setattr, server, "stop", True)
        base = annotatekit.page_url(session)
        status, _, body = request(base + "doc")
        self.assertEqual(status, 200)
        doc = json.loads(body)
        self.assertEqual(doc["file_name"], "d�.md")
        self.assertTrue(doc["path"].endswith("/d�.md"))
        status, _, _ = request(base + "submit", "POST", {"general": "ok", "version": doc["version"]})
        self.assertEqual(status, 200)
        self.assertIn("d�.md", session.reply)


class CommentModelTest(unittest.TestCase):
    """comments.js builds the submit body in JS, and parse_comments reads it in Python."""

    IN_ORDER = [
        ["Approach", {"kind": "item", "text": "First step", "line": 5}, "ok"],
        ["Steps", None, "Too vague."],
        ["Steps", {"kind": "quote", "text": "one comment box", "line": None}, "Why one box?"],
        ["Steps", {"kind": "item", "text": 'Check the "token"', "line": 20}, "Add a test.\nAnd a note."],
        ["Steps", {"kind": "row", "text": "a \\| b | c", "line": 30}, "Say why."],
        ["Approach", None, "Second Approach."],
        [None, None, "Add a risk row."],
    ]
    COMMENTS = {
        "empty": [],
        "in-order": IN_ORDER,
        "after-fail": [IN_ORDER[0], ["Steps", None, "Typed during the submit."], *IN_ORDER[2:]],
        "general-only": [[None, None, "Only this."]],
        "with-fields": [["One", None, "ok"], [None, None, "Thanks."]],
        "blocks": [
            ["Steps", {"kind": "paragraph", "text": "Before the code block.", "line": 3}, "Fix paragraph."],
            ["Steps", {"kind": "code", "text": "const first = 1; run(first);", "line": 5}, "Fix code."],
            ["Steps", {"kind": "quote", "text": "run(first);", "line": 7}, "Fix quote."],
            ["Steps", {"kind": "heading", "text": "Fourth-level heading", "line": 10}, "Fix heading."],
            ["Steps", {"kind": "blockquote", "text": 'Note: keep the "token".', "line": 12}, "Fix blockquote."],
        ],
        "no-sections": [[None, None, "All comments here."]],
    }

    @classmethod
    def setUpClass(cls):
        cls.done = run_node("comments-check.mjs")  # one run serves both tests

    def test_comment_model_runs_headless(self):
        self.assertIn("all checks passed", check_node_run(self, self.done))

    def test_page_bodies_give_the_expected_comments(self):
        output = check_node_run(self, self.done)
        bodies = {}
        for line in output.splitlines():
            if line.startswith("BODY "):
                name, body = line[5:].split(" ", 1)
                bodies[name] = json.loads(body)
        self.assertEqual(sorted(bodies), sorted(self.COMMENTS))
        for name, body in bodies.items():
            comments, version = annotatekit.parse_comments(body)
            self.assertEqual(version, body["version"], name)
            self.assertEqual([list(comment) for comment in comments], self.COMMENTS[name], name)


class FileRulesTest(unittest.TestCase):
    def test_file_viewer_rules_run_headless(self):
        self.assertIn("files-check: all passed", check_node_run(self, run_node("files-check.mjs")))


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
    def test_layout_hooks_and_plugins_run_in_a_browser(self):
        missing = missing_for_layout_check()
        if missing:
            self.skipTest(missing)
        done = run_node("layout-check.mjs", timeout=180)
        output = done.stdout + done.stderr
        self.assertEqual(done.returncode, 0, output)
        lines = output.splitlines()
        passed = [line for line in lines if line.startswith("PASS ")]
        self.assertGreaterEqual(len(passed), 61, output)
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
    base = Path(tempfile.mkdtemp(prefix="annotatekit-repo-"))
    repo = base / "repo"
    (repo / "src").mkdir(parents=True)
    (repo / "docs").mkdir()
    (repo / "src" / "app.py").write_text("".join(f"line {n}\n" for n in range(1, 21)))
    (repo / "docs" / "note.md").write_text("# Note\n")
    (repo / "blob.bin").write_bytes(b"text\0more")
    (repo / "big.txt").write_text("x" * (ak.MAX_SOURCE_BYTES + 1))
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
        cls.top, cls.tracked = annotatekit.git_files(cls.repo)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.base, ignore_errors=True)

    def start_root(self, repo=None):
        if repo is None:
            return self.start(root=self.top, tracked=self.tracked)
        top, tracked = annotatekit.git_files(repo)
        return self.start(root=top, tracked=tracked)

    def file(self, run, path):
        return request(run.base + "file?path=" + urllib.parse.quote(path, safe=""))

    def test_files_lists_the_tracked_files(self):
        run = self.start_root()
        status, headers, body = request(run.base + "files")
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(json.loads(body)["files"], [".gitignore", "big.txt", "blob.bin", "config-link",
                                                     "docs/note.md", "env-link", "in-link", "out-link",
                                                     "src/app.py"])

    def test_a_tracked_text_file_is_sent(self):
        run = self.start_root()
        status, _, body = self.file(run, "src/app.py")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data, {"path": "src/app.py", "text": (self.repo / "src" / "app.py").read_text()})
        # A symlink to a tracked file inside the root is sent too.
        self.assertEqual(json.loads(self.file(run, "in-link")[2])["text"], data["text"])

    def test_a_line_is_not_part_of_the_path(self):
        run = self.start_root()
        self.assertEqual(self.file(run, "src/app.py:3")[0], 404)
        self.assertEqual(self.file(run, "src/app.py:3-5")[0], 404)

    def test_refused_paths_get_the_same_404(self):
        run = self.start_root()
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
        run = self.start_root()
        for query in ("file", "file?", "file?name=src/app.py", "file?path=src/app.py&path=docs/note.md",
                      "file/src/app.py", "files/src/app.py"):
            self.assertEqual(request(run.base + query)[0], 404, query)

    def test_a_file_removed_after_start_is_refused(self):
        base, repo = make_repository()
        self.addCleanup(shutil.rmtree, base, True)
        run = self.start_root(repo)
        (repo / "docs" / "note.md").unlink()
        self.assertEqual(self.file(run, "docs/note.md")[0], 404)
        # A FIFO in place of a tracked file gets 404 at once, and does not hang the request.
        (repo / "src" / "app.py").unlink()
        os.mkfifo(repo / "src" / "app.py")
        self.assertEqual(self.file(run, "src/app.py")[0], 404)

    def test_the_token_and_host_checks_stay(self):
        run = self.start_root()
        port = run.session.port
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

    def test_git_files_resolves_the_root_to_the_top_level(self):
        top, tracked = annotatekit.git_files(self.repo / "src")
        self.assertEqual(top, self.repo.resolve())
        self.assertIn("src/app.py", tracked)
        self.assertNotIn(".env", tracked)

    def test_git_files_outside_a_work_tree_raises_oserror(self):
        for root in (self.base, self.repo / ".git", self.base / "missing"):
            with self.assertRaises(OSError, msg=str(root)):
                annotatekit.git_files(root)


class DeliverHcTest(unittest.TestCase):
    def fake_hc(self, script):
        directory = Path(tempfile.mkdtemp(prefix="annotatekit-hc-"))
        self.addCleanup(shutil.rmtree, directory, True)
        hc = directory / "hc"
        hc.write_text(script)
        hc.chmod(0o755)
        old = os.environ["PATH"]
        os.environ["PATH"] = f"{directory}:{old}"
        self.addCleanup(os.environ.__setitem__, "PATH", old)
        return directory

    def test_deliver_hc_runs_hc_send(self):
        directory = self.fake_hc('#!/bin/sh\nprintf "%s\\n" "$1" "$2" "$3" > "$(dirname "$0")/log"\n')
        annotatekit.deliver_hc("t7")("line one\nline two")
        self.assertEqual((directory / "log").read_text().splitlines(), ["send", "t7", "line one", "line two"])

    def test_a_failed_hc_send_raises_502(self):
        self.fake_hc("#!/bin/sh\necho blocked >&2\nexit 1\n")
        with self.assertRaises(annotatekit.ReplyError) as caught:
            annotatekit.deliver_hc("t7")("text")
        self.assertEqual(caught.exception.status, 502)
        self.assertIn("blocked", caught.exception.message)

    def test_a_nul_in_the_reply_raises_502_not_valueerror(self):
        self.fake_hc("#!/bin/sh\nexit 0\n")
        with self.assertRaises(annotatekit.ReplyError) as caught:
            annotatekit.deliver_hc("t7")("a\0b")
        self.assertEqual(caught.exception.status, 502)


class StopTest(ServerCase):
    def test_server_stops_after_one_submit(self):
        run = self.start()
        run.load()
        self.assertEqual(run.submit({})[0], 200)
        run.thread.join(10)
        self.assertFalse(run.thread.is_alive())
        self.assertEqual(run.result, [True])
        with self.assertRaises(urllib.error.URLError):
            urllib.request.urlopen(run.base + "doc", timeout=2)

    def test_server_stops_when_the_response_write_fails(self):
        run = self.start()
        run.load()
        # The client resets the connection after the submit: the response write raises.
        with unittest.mock.patch.object(ak.Handler, "send_json", side_effect=ConnectionResetError):
            with self.assertRaises(OSError):  # the server closes the connection with no response
                run.submit({})
            run.thread.join(10)
        self.assertTrue(run.session.finished.is_set())
        self.assertFalse(run.thread.is_alive())
        self.assertEqual(run.result, [True])

    def test_timeout_without_a_reply_returns_false(self):
        directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, directory, True)
        path = Path(directory) / "a.md"
        path.write_text("# A\n")
        server = annotatekit.Server(annotatekit.Session(path, compose=plain_compose))
        self.assertFalse(server.run(timeout=0.3))


class OpenBrowserTest(unittest.TestCase):
    def test_the_browser_output_goes_to_devnull(self):
        directory = Path(tempfile.mkdtemp(prefix="annotatekit-browser-"))
        self.addCleanup(shutil.rmtree, directory, True)
        browser = directory / "browser"
        browser.write_text("#!/bin/sh\necho browser-noise-out\necho browser-noise-err >&2\nexit 0\n")
        browser.chmod(0o755)
        code = ("import sys; sys.path.insert(0, sys.argv[1]); import annotatekit; "
                "print(annotatekit.open_browser('http://127.0.0.1:9/x/'))")
        done = subprocess.run([sys.executable, "-c", code, str(ROOT)], capture_output=True, text=True, timeout=30,
                              env=dict(os.environ, BROWSER=str(browser), PYTHONDONTWRITEBYTECODE="1"))
        self.assertEqual((done.stdout, done.stderr), ("True\n", ""))


if __name__ == "__main__":
    unittest.main()
