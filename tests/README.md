# annotatekit tests

All checks run from the repository root. The unit tests run the JS checks too.

```text
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover tests
```

Requirements: Python 3. `node` for the JS checks; without it, they are skipped. The layout check
also needs Playwright, installed with `npm install -g playwright`, and its Chromium; without
`npm` or the global Playwright (`<npm root -g>/playwright/index.js`), it is skipped with a reason.
Playwright without its Chromium fails it.

## Unit tests

`test_server.py` starts the real server on a free port, with a small `compose` of its own. It
covers:

- the public names of the package, and `compose` as a required argument;
- the page: one module script, no inline script, the CSP header on each kind of answer, and raw
  HTML in the file, which travels only as JSON data;
- the ES modules: no assignment to `window` or `globalThis` outside `vendor/`, and each relative
  import names a file;
- the static files: each script, style, font, and plugin style that the page loads, with its type;
  other paths get 404; a percent-encoded name is served (Nit R3);
- the assets folders: a host file replaces a default file or adds one, the first folder wins, a
  relative folder is resolved once, and an empty path or a path that is not a directory raises
  `ValueError`;
- the token (403), the `Host` and `Origin` checks, and the loopback address;
- each route and status of `protocol.md`: the page root, the bare token (301), `GET doc` (200, and
  500 for a file that cannot be read), `POST submit` (200, 400, 403, 404, 405, 409, 411, 413, 415,
  502), `GET files`, and `GET file` (200, and the same 404 for each refusal);
- `parse_comments`: the body shape, each anchor kind, bad anchors, empty comments, and the version;
- the order of `submit`: the two 409 checks before `compose`, then the UTF-8 (400), NUL (400), and
  size (413) checks before the delivery;
- `compose`: its own reply and answer, the session it reads, a refusal with `ReplyError`, another
  error that drops the request, and a `target` in its answer that wins (Nit P-2);
- a reply with a NUL byte, refused before delivery (Nit X3), and `deliver_hc` with a fake `hc`;
- `display_path`: a file name that is not valid UTF-8 shows with U+FFFD in `GET doc` and in a reply
  (Nit X1);
- the file viewer on a temporary Git repository: the list, a tracked file, a symlink inside the
  root, and the same 404 for an ignored `.env`, `../x`, an absolute path, a tracked symlink out of
  the root or to `.env` or `.git/config`, a binary file, a file over 1 MB, a directory, and a FIFO;
  `git_files` outside a work tree raises `OSError`;
- the stop after one reply, also when the response write fails, and the timeout;
- `open_browser`: the browser's output goes to `/dev/null`.

## Render check

`render-check.mjs` imports `marked`, `core/render.js`, and `core/anchors.js`, with no DOM. It
checks that raw HTML in the file and in the metadata shows as text, the intro fields, the anchor
text, and `sourceLines`: each list item, table row, paragraph, code block, `###` to `######`
heading, and blockquote gets a line, and that line in the file holds the item, the row, or the first
text line of the block. Built-in samples cover nested lists, a list in a quote, a table in a list
item, a code fence, CRLF line ends, task items, fenced and indented code, blocks in a list item and
in a blockquote, and a block whose line is not found, which gets no line. For each file given, it
also checks that every `##` section outside a code fence appears once, and that the number of
tables and code blocks is the same in the file and in the HTML.

```text
node tests/render-check.mjs [<file.md>...]
```

## Check of the comment model

`comments-check.mjs` imports `core/comments.js`, with no DOM. It checks the document order of the
comments, two sections with the same heading, the counts, the button rules of the actions, and the
sending and sent states. It prints each submit body as a line `BODY <name> <json>`; the unit tests
give each body to `parse_comments`.

```text
node tests/comments-check.mjs
```

## Check of the file rules

`files-check.mjs` imports `plugins/file-viewer/rules.js`, with no DOM. It checks the references
(`path`, `path:N`, `path:N-M`), the short names, the lines of the hover card, the tabs, the
reference stepper, the language of each extension (only languages that the highlight plugin
registers), and the split of highlighted HTML into lines.

```text
node tests/files-check.mjs
```

## Layout check

`layout-check.mjs` serves `layout-probe/plan.md` with `layout-probe/serve.py`, which passes the
`layout-probe` folder as the assets folder. The probe `host.js` lists the highlight plugin and a
probe plugin, logs each layout hook and plugin call, and throws on demand. The script opens the page
at 1440 px in Chromium, comments on each block kind, on a quote in code, on a group, and on a
section, and selects the probe's **Approve**. Then it serves the same file with the default
`host.js` and a delivery that is slow and fails once. Pass when each line is `PASS` (86 checks):

1. `ready` is called once, after a `refresh`, with
   `{ boxes, doc, model, openNote, closeNote, refresh, submit, isSent }`;
2. each plugin member is called in its place: `kind` names the app bar, `masthead` with no value
   leaves the plain header card, `sectionBody` for each section, `code` after the highlight plugin,
   `decorate` after the anchors, `ready` before the layout `ready`, and `styles` after `layout.css`;
3. the host's `text` and `actions` set the reply lead and the buttons;
4. a paragraph at the top level of a group body (`data-group-body`) gets a button, and a quote
   leaves out the text of `data-chrome` elements;
5. for a paragraph, an item, a row, a code block, a heading, and a blockquote, `place` and `open`
   get the comment, with a target element and a range that starts inside it; a code block's target
   is the whole block, and its range starts below the head;
6. `close` gets the comment and its text, `refresh` follows each input, and `remove` follows the
   close of an empty comment;
7. the comments keep document order, with the code block before a quote inside it;
8. a `place` or `open` hook that returns `true` replaces the page's step;
9. a hook that throws is logged with `console.error`, and the page goes on: a `ready` that throws
   leaves the page built, and a `refresh` or `sent` that throws during the submit leaves the page at
   "Reply sent";
10. `sent` gets the page answer, the plugin `receipt` sets the receipt, the reply has the action's
    fields and the comments in page order, and the browser shows no other error;
11. the default host: a plain header card, one **Send** button that a comment enables, no plugin
    style and no syntax colors, and the default receipt;
12. during a send, the comment field and the general comment are read-only and **Remove** is
    disabled; after a failed send they are editable again, and the next reply has the text typed
    then; after the reply they stay locked; the browser shows no error but the refused send.

```text
node tests/layout-check.mjs
```
