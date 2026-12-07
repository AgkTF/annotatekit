# annotatekit

A comment engine for Markdown files. A program, the host, shows a Markdown file as a page in the
browser. The user reads it by sections and writes comments: on a `##` section, on selected text, or
on a list item, a table row, a paragraph, a code block, a sub-heading, or a blockquote, and one
general comment. A button sends them. The host turns them into one reply text and hands it on, and
the server stops.

The engine is a Python package with its page inside: the server, the renderer, the anchors, the
comment model, the base page, and two plugins (`highlight` and `file-viewer`). A host adds its
reply policy and its own page rules. It needs only the Python standard library, and the page makes
no network request outside `127.0.0.1`.

The page is the same in any host: a header card, a sticky outline of the sections with read marks,
comments in the margin of a wide screen and below the section on a narrow one, tables that fit the
window, a light and a dark theme, and a sticky action bar with the buttons. [DESIGN.md](DESIGN.md)
has the layers. [protocol.md](protocol.md) is what the page needs from a host in any language.

## Install

annotatekit `0.1.1` is on GitHub only, not on PyPI. Pin the tag:

```text
pip install "annotatekit @ git+https://github.com/AgkTF/annotatekit@v0.1.1"
uv add "annotatekit @ git+https://github.com/AgkTF/annotatekit@v0.1.1"
```

Or copy the folder `annotatekit/` of the tag into your program, and put its parent on `sys.path`.
Requirements: Python 3.9 or later, and a browser on the same machine. The version follows semver; a
`0.x` minor release may break callers.

## Use

```python
from annotatekit import Server, Session, page_url, parse_comments, open_browser

def compose(session, payload):
    comments, version = parse_comments(payload)
    lines = [f"{session.path} at {version or session.shown_version}"]
    lines += [f"{heading or 'General'}: {text}" for heading, anchor, text in comments]
    return "\n".join(lines), {}

session = Session("plan.md", compose=compose)
server = Server(session)
url = page_url(session)
print(url)
open_browser(url)
if server.run():
    print(session.reply)
```

The page has one **Send** button. A host changes the page with its own `host.js` in a folder that it
passes as `assets`:

```python
session = Session("plan.md", compose=compose, assets=["my-host/"])
```

```js
// my-host/host.js
import highlight from './plugins/highlight/index.js';
import fileViewer from './plugins/file-viewer/index.js';

export default {
  plugins: [highlight, fileViewer],
  layout: {},
  actions: [
    { id: 'reject', label: 'Reject', fields: { decision: 'reject' }, enabled: (state) => state.count > 0 },
    { id: 'accept', label: 'Accept', fields: { decision: 'accept' } },
  ],
  text: { replyLead: 'Your comments go to the author with your decision.' },
};
```

## Public API

These names are the public API. Under semver, a change that breaks one of them in `1.x` is a major
release; in `0.x`, a minor release.

### Python

`from annotatekit import ...`:

- `Session(path, *, compose, assets=(), deliver=None, title=None, target="the agent that waits for
  this page", root=None, tracked=())`: the state of one page: one file, one token, one reply.
  - `compose(session, payload)`: the reply policy, required. It returns `(reply, answer)`: the reply
    text, and a dict that the page answer adds. It reads `session.path`, `session.shown_version`
    (the version of the last `GET doc`), and `session.read_file()` (the bytes and the version now).
    It refuses a body only by raising `ReplyError`; any other exception drops the request. An
    output other than a str and a mapping raises `TypeError` before the delivery.
  - `assets`: folders whose files the server sends before the files of `web/`. The first folder with
    a path wins: a file with the same path replaces the engine's file, and a new path adds a file.
    Only `.html`, `.css`, `.js`, and `.woff2` files are sent. Each folder is resolved when the
    `Session` is made. An empty path (`""`, `"."`, `Path("")`) or a path that is not a directory
    raises `ValueError`.
  - `deliver`: `None` keeps the reply in `session.reply` for the host. Otherwise a callable
    `deliver(reply)` that raises `ReplyError(502, ...)` when it fails; the page then stays open.
  - `title`: the text of the header, or `None` for the first `#` heading.
  - `target`: who gets the reply, on the page and in the answer.
  - `root`, `tracked`: the Git top level and its tracked files, for the file viewer. See `git_files`.
  - `submit(payload)` runs, under a lock: the one-reply checks (409), `compose`, the checks of the
    reply (400 when it is not valid UTF-8 or has a NUL byte, 413 when it is over 100,000 bytes),
    `deliver`, and the finish step. The page answer is `{"ok": True, "target": target, **answer}`,
    so a `target` in `answer` wins.
- `Server(session)`: the loopback server of one `Session`. `run(timeout=86400)` serves until one
  reply is sent, or until the timeout, and returns `True` when a reply was sent.
- `ReplyError(status, message)`: a refused submit, with its HTTP status.
- `parse_comments(payload)`: the checks of the page's submit body. It returns `(comments, version)`.
  `comments` is a list of `(heading, anchor, text)` in page order: `heading` is `None` for the
  general comment, and `anchor` is `None` or `{"kind", "text", "line"}`. A comment with no text
  other than space is left out. `version` is `None` when the body has no valid one. A host reads its
  own fields from the payload.
- `deliver_hc(terminal)`: a `deliver` callable that runs `hc send <terminal> <reply>`.
- `display_path(path)`: the path as text that encodes as UTF-8; a byte that is not valid UTF-8
  shows as U+FFFD. `GET doc` uses it; use it to name the file in a reply.
- `page_url(session)`: `http://127.0.0.1:<port>/<token>/`.
- `open_browser(url)`: opens the URL with the browser's output sent to `/dev/null`, and returns
  `True` when a browser opened. Call it before `run()`. Set `BROWSER=true` to open no browser.
- `git_files(root)`: `(top, tracked)` of the Git work tree at `root`, or `OSError`.
- `__version__`: `"0.1.1"`.

### Page

The page root is `annotatekit/web/`. A host's `host.js` default-exports:

- `plugins`: a list of plugins, in order.
- `layout`: optional hooks. A hook gets the comment of the comment model: `comment.anchor`,
  `comment.text`, and `comment.view` (`box`, `card`, `area`, `target`, `range`, `opener`). `place`
  and `open` can return `true` to replace the page's own step. The page ignores the return value of
  the others. A hook that throws is logged with `console.error`, and the page goes on.
  - `place(comment)`: a new comment. `true`: the layout put the card in the page.
  - `open(comment)`: the editor opens. `true`: the layout moves the focus and the scroll.
  - `close(comment, text)`: the editor closes, with the trimmed text.
  - `remove(comment)`: the comment is removed, and its card is out of the page.
  - `refresh()`: the counts or the buttons changed.
  - `sent(answer)`: the reply was sent. `answer` is the JSON answer of the server.
  - `ready(api)`: the page is built. `api` is
    `{ boxes, doc, model, openNote, closeNote, refresh, submit, isSent }`; `submit(fields)` sends
    the comments with these fields.
- `actions`: the buttons, in order: `{ id, label, fields, enabled, title }`. A button has the id of
  its action and the classes `btn btn-<id>`. It is enabled when no submit is in flight or done, and
  `enabled(state)` is true (no `enabled`: always). `fields` go into the submit body. `title` is an
  optional tooltip. Default: one **Send** button that needs a comment.
- `text`: `replyLead`, the line above the general comment.

A plugin is an object with optional members. The view calls them in list order. For a member
marked "first", the first value other than `undefined` or `null` wins.

| Member | When | Returns |
| --- | --- | --- |
| `styles` | Before the page builds: a `<link>` for each path, after `layout.css` | A list of paths from the page root |
| `kind(intro, doc)` | Before the header | First: `{ label, tone, title }` for the app bar and the header card |
| `masthead(ctx)` | The header card | First: an element |
| `sectionBody(data, ctx)` | The body of one `##` section, `data` is `{ heading, tokens }` | First: a node to put in the body |
| `code(codeElement, language)` | Each code block, after its head, before the anchors | All |
| `decorate(scope, ctx)` | After the anchors: changes to the text of items and rows | All |
| `receipt(answer)` | After the submit | First: `{ tone, lines, bar }`; a line is a text or `{ text, warn: true }` |
| `ready(api)` | After the page builds, before the layout's `ready` | All |

`ctx` is `{ doc, kind, intro, parts, links, marked, el, icon, chrome, inline, plain, render }`:
the `GET doc` answer, the kind, the intro fields (`h1`, `meta`, `rest`), the split document
(`intro`, `sections`, `tokens`), the link definitions, the configured `marked`, and helpers:
`el(tag, className, text)`, `icon(name)`, `chrome(node)` (marks `data-chrome`), `inline(markdown)`
and `plain(markdown)` for inline Markdown as HTML or text, and `render(tokens)` for tokens as HTML.
The markup that plugins read and write (`data-chrome`, `data-group*`, `data-tag`) is in
[DESIGN.md](DESIGN.md).

The core modules are public too: `core/render.js` (`esc`, `safeHref`, `configure`,
`splitDocument`, `sourceLines`, `renderTokens`, `firstH1`, `readIntro`, `readingMinutes`),
`core/anchors.js` (`KINDS`, `LABELS`, `NAMES`, `anchorText`), and `core/comments.js` (`create`).
Plugins: `plugins/highlight/index.js` (default: the plugin; `hljs`) and
`plugins/file-viewer/index.js` (default: the plugin).

## Security

- The server binds to `127.0.0.1` on a random free port. Each URL holds a random token. A request
  without the token gets 403. The server also checks the `Host` and `Origin` headers.
- The page never runs HTML from the file. The renderer shows raw HTML as text. A
  Content-Security-Policy header allows scripts, styles, fonts, and fetches only from the server.
- The server sends only the files of `web/` and of the host's folders with the suffixes `.html`,
  `.css`, `.js`, and `.woff2`. Any other path gets 404.
- The file viewer works only with a `root`. The server sends a repository file only when the exact
  path is on the `tracked` list, the file that it resolves to is inside the root and on the list
  too, and it is a regular file of at most 1 MB with no NUL byte. Each refusal is the same 404.
- One page serves one reply. The server stops after the reply, or after the timeout.

## Vendored dependencies

Each package comes from its npm registry tarball. The sha512 of each tarball is the same as the
registry `integrity` value. Each license file is next to the files, in `annotatekit/web/vendor/`.

| Package | Version, published, license | Files in `annotatekit/web/vendor/` |
| --- | --- | --- |
| `marked` | 18.1.2, 2026-10-26, MIT | `marked.esm.js` (the file `lib/marked.esm.js`, unchanged), `LICENSE-marked` |
| `@fontsource/ibm-plex-sans` | 5.3.0, 2026-07-19, OFL-1.1 | `fonts/ibm-plex-sans-latin-{400-normal,400-italic,500-normal,600-normal}.woff2`, `fonts/LICENSE-ibm-plex-sans` |
| `@fontsource/ibm-plex-mono` | 5.3.0, 2026-07-19, OFL-1.1 | `fonts/ibm-plex-mono-latin-{400,500}-normal.woff2`, `fonts/LICENSE-ibm-plex-mono` |
| `@highlightjs/cdn-assets` (the browser build of `highlight.js`) | 11.12.0, 2026-08-12, BSD-3-Clause | `highlight/core.min.js` (`es/core.min.js`), `highlight/languages/*.min.js` (`es/languages/`), `highlight/LICENSE` |

Fonts: only the latin subset, and only the weights that `page.css` uses. Languages: bash, csharp,
css, diff, ini, javascript, json, markdown, plaintext, python, shell, sql, typescript, xml, yaml.
`plugins/highlight/index.js` loads them. All files are unchanged copies.

| Tarball | Integrity |
| --- | --- |
| `https://registry.npmjs.org/marked/-/marked-18.1.2.tgz` | `sha512-DfOnvLAQ6WYeWxWO1u4RyFOeqyHup6dks5PPqnoFiooU7ipRvidO/2j8plhAHIiZg574E9ZlzSjUiPMLAzFkgg==` |
| `https://registry.npmjs.org/@fontsource/ibm-plex-sans/-/ibm-plex-sans-5.3.0.tgz` | `sha512-CbE4CbbEEZJX860XyUiRpsksXIQR8Rp2XDva2VO53NJox9tVNtusrysd2x5YkUEY3ErQ66W1IiiQL8/wihhw5w==` |
| `https://registry.npmjs.org/@fontsource/ibm-plex-mono/-/ibm-plex-mono-5.3.0.tgz` | `sha512-eTgnZjZEGk1QtD3ZstF+Vclo2HLAni8YMy34/DxllwZvyz1lR/1RF/xTiAquOBO7MvqBx8D2Ig2WCPMVfdZu7Q==` |
| `https://registry.npmjs.org/@highlightjs/cdn-assets/-/cdn-assets-11.12.0.tgz` | `sha512-KvOKXODaiFmId9xaq3xc5xCL66wVLUuOngDbO9B/kewbFTqdGbn2nJxNhN3H5R1cgDTVj6R8vH0zgiNDEGjpDw==` |

To update one, download a newer tarball, compare its sha512 with the registry value, copy the same
files, and run the tests. To add a language, copy its file from `es/languages/` and add it to
`plugins/highlight/index.js`.

## Development

- [Design](DESIGN.md): the layers, the plugins, the markup contract, and the comment model.
- [Protocol](protocol.md): the routes and statuses that a host serves.
- [Tests](tests/README.md): `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover tests`. The JS
  checks need `node`; the layout check also needs Playwright.
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE). The vendored packages keep their own licenses.
