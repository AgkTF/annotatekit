# annotatekit — design

## Purpose

This note records where the logic of the page ends and the presentation starts, and where the
engine ends and a host starts. Read it before a change to `annotatekit/web/` or
`annotatekit/server.py`.

## The engine and a host

The engine holds what every host uses: the server, the renderer, the anchors, the comment model,
the base page, and the plugins `highlight` and `file-viewer`. A host holds its own rules: its reply
policy (`compose`), its `host.js` (plugins, layout hooks, buttons, text), and its own plugins. A
rule that only one host needs is that host's file, so a fix to it needs no engine release.

## Layers

| Layer | File | Holds | Needs a DOM | Tested by |
| --- | --- | --- | --- | --- |
| Transport | `server.py` | Loopback server, token, Host and Origin checks, CSP, static files of each `Session`, `GET doc`, tracked files for the file viewer | No | `tests/test_server.py` |
| Reply guard | `server.py` | Body checks (`parse_comments`), one reply, the order of `submit`, delivery (`deliver_hc`) | No | `tests/test_server.py` |
| Renderer | `web/core/render.js` | Safe Markdown renderer, sections, source lines of blocks, intro fields, reading time | No | `tests/render-check.mjs` |
| Anchors | `web/core/anchors.js` | Anchor kinds, their labels, and the text of an anchor | No | `tests/render-check.mjs` |
| Comment model | `web/core/comments.js` | Comments for each section, their order and text, counts, button rules of the actions, submit state, submit body | No | `tests/comments-check.mjs` |
| View | `web/view/page.js` | Page building, the plain header card, note cards, anchors from the DOM, selection, outline, theme, buttons, receipt, fetch; calls the host and its plugins | Yes | `tests/layout-check.mjs` |
| Host | `web/host.js` | The default host: no plugin, no layout hook, one **Send** button | Yes | `tests/layout-check.mjs` |
| Plugin `highlight` | `web/plugins/highlight/index.js` | highlight.js with a set of languages; colors code blocks | Yes | `tests/layout-check.mjs` |
| File rules | `web/plugins/file-viewer/rules.js` | File references and short names, card lines, tabs, reference stepper, languages, lines of highlighted code | No | `tests/files-check.mjs` |
| File view | `web/plugins/file-viewer/index.js` | File links, hover card, panel, notes, ruler, page slide | Yes | By hand: scenario 12 of review-page |

The rule: a layer uses only the layers above it in the table. The core modules never read the DOM.
`page.js` never decides a rule of the reply: the host's `compose` does. The plugins import the core
modules and other plugins, never the view; the view gives them what they need in `ctx` and `api`.

## ES modules

`page.html` loads `page.css`, `layout.css`, and one script, `view/page.js`, as a module. Each file
imports what it uses, by a relative URL from the page root. No `window.*` name is set. `marked`
comes from its ESM build, imported as a module namespace, the same object that its UMD build put
on `window.marked`. `web/package.json` sets `{"type": "module"}`, so `node` runs the core modules in
the checks.

A host's `host.js` replaces the default one, from the host's assets folder. Its imports name engine
files by their path from the page root, for example `./plugins/highlight/index.js`, so a host
plugin can import the core modules (`../core/render.js` from `plan/index.js`).

## Plugins

A plugin is a plain object with optional members, listed in `host.js`. The view calls them in list
order. For a builder, the first value other than `undefined` or `null` wins; for the others, the
view calls each one. A member that throws is logged with `console.error`, and the page goes on with
its own step. The members and their arguments are in the README.

The view builds the default for each builder: the plain header card for `masthead`, the rendered
tokens for `sectionBody`, and a receipt that names the target for `receipt`. The view waits for the
plugin styles before it builds the page, so the page never shows without them.

## Markup that plugins read

The view and the plugins share the DOM. These names are the contract:

- `#doc`, `#sections`, `.layout`, `#intro`: the document, the sections, the page that the file
  viewer slides, and the intro;
- `.section`, `.section-head`, `.section-title`, `.section-body`: one `##` section;
- `data-chrome`: an element whose text is not in the file, such as a code head, a comment button,
  a group label, or a result label. A quote and the text of an item leave it out;
- `data-group`, `data-group-rank`, `data-group-tone`: a group of items in a section, with its name,
  its rank, and its tone. The file viewer names a reference by its group, and colors its ruler mark
  with the tone. `data-group-body` marks the body of a group: a paragraph, a heading, or a
  blockquote at its top level gets a comment button, as one at the top level of a section;
- `data-tag`: a short label at the start of an item, such as a status chip. The file viewer leaves
  it out of the item text of a note; a quote keeps it.

A change to one of these names in `page.js` or `page.css` also changes the plugins.

## Host seams

- `compose(session, payload)` holds the reply policy: the host's fields, the comments, the version
  check, and the reply format. `Session.submit` keeps the transport rules: the lock, the one-reply
  checks, the UTF-8 and NUL checks of the reply, the size limit, the delivery, and the finish step.
  The one-reply checks run before `compose`, so an invalid body after the reply, or before the page
  loaded the file, gets 409, not 400.
- `Session.static` maps each page path of one `Session` to its file: a file of a host's folder wins
  over the file of `web/` with the same path. `Session.__init__` builds the map once, so two
  servers in one process can serve two hosts.
- `page.js` calls the layout hooks of `host.js` at seven points: `place` in `addComment`, `remove`
  in `removeComment`, `open` in `openNote`, `close` in `closeNote`, `refresh` in `refresh`, after
  the comment counts and the buttons and before the read counts, `sent` after the receipt, and
  `ready` at the end of `boot`, after the plugins' `ready`. The hooks get the comment of the model,
  so a layout reads the same `view` that the page builds. A hook that throws is logged, and the page
  goes on with its own step, so a host's error never turns a sent reply into a failed submit.
- Each block anchor has a target element and a range, so a layout places the card of a block as it
  places the card of an item. The range of a code block is the code below its head. The comment
  order does not change: the range still starts before any quote inside the code.

## The comment model

`create({ sections, compare, version, actions })` returns one model for one page.

- `sections`: the `##` headings, in document order.
- `compare(a, b)`: the document order of two anchored comments in one section, by where each
  anchor starts on the page. The view passes the DOM range order. A test passes a plain function.
  The section comment always comes first.
- `version`: the file version that the page showed. The submit body carries it.
- `actions`: the host's buttons, `{ id, fields, enabled }`.

A comment is `{ section, anchor, text, view }`. `section` is the index of its heading in
`sections`, so two sections with the same heading stay apart. `anchor` is `null` for a section
comment, or `{ kind, text, line }`. `view` holds the view's own data (card, range, target) and the
model does not read it, except through `compare`.

Operations:

- `add(section, anchor, view)`: a new empty comment at its place in document order.
- `setText(comment, text)` and `setGeneral(text)`. Each textarea calls one of them on input.
- `remove(comment)`. The view calls it when a comment closes with no text, or on **Remove**.
- `list(section)`: the comments of one section in document order. `list()` gives all of them.
- `filled(comment)`: whether the comment counts, that is, has text other than space.
- `state()`: `count`, `sectionCounts` (`count` and `sectionComment` for each section), `sending`,
  `sent`, `unsent` (comments that were not sent, for the warning when the tab closes), and
  `actions`: for each action id, whether its button is enabled. A button is enabled when no submit
  is in flight or done, and its `enabled(state)` is true.
- `begin(fields)`: the submit body, `{ ...fields, sections, general, version }`, or `null` when a
  submit is in flight or done.
- `fail()`: the submit failed, and a new one can start. `finish()`: the reply was sent.

## Follow-ups

- A committed browser test of the file viewer. Today it has the hand scenario of review-page only.
- A Node host (for example a Pi extension) would need the JS as an npm package.
