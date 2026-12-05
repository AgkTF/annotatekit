# Review page — design

## Purpose

This note records where the logic of the review page ends and the presentation starts. Read it
before a change to `assets/*.js` or `scripts/review-page.py`.

## Layers

| Layer | File | Holds | Needs a DOM | Tested by |
| --- | --- | --- | --- | --- |
| Reply protocol | `scripts/review-page.py` | Payload checks, reply format, version check (`Review.compose`), one reply (`Review.submit`) | No | `tests/test_review_page.py` |
| Transport | `scripts/review-page.py` | Loopback server, token, Host and Origin checks, static files of each `Review`, delivery, tracked files for the file viewer | No | `tests/test_review_page.py` |
| Document logic | `assets/logic.js` | Safe Markdown renderer, sections, source lines, document kinds, tones, facts | No | `tests/render-check.js` |
| Comment model | `assets/comments.js` | Comments for each section, their order and text, counts, button rules, submit state, submit body | No | `tests/comments-check.js` |
| File rules | `assets/files.js` | File references and short names, card lines, tabs, reference stepper, languages, lines of highlighted code | No | `tests/files-check.js` |
| File view | `assets/viewer.js` | File links, hover card, panel, notes, ruler, page slide | Yes | Scenario 12 in `tests/README.md` |
| View | `assets/page.js` | Page building, decoration, note cards, anchors from the DOM, selection, outline, theme, fetch | Yes | Scenarios in `tests/README.md` |
| Host layout | `assets/layout.js`, `assets/layout.css` | Empty; a host replaces them to place the cards | Yes | Scenario 13 in `tests/README.md` |

The rule: a layer uses only the layers above it in the table. `comments.js` never reads the DOM,
and `page.js` never decides a rule of the reply. `files.js` never reads the DOM; it uses
`ReviewLogic.esc` to escape text. `viewer.js` reads the markup that `page.html` and `page.js` build,
and `page.js` calls `ReviewViewer.attach` after it builds the sections. The markup that `viewer.js`
reads:

- `#doc`, `#sections`, and `.layout`: the links, the reading column, and the page slide;
- `.section`, `.section-head`, and `.section-title`: the reading column edge and the note of a
  reference outside a lane;
- `.lane`, `.lane-name`, `.lane-rank`, and its `tone-*` class: the note and the ruler color of a
  reference in a lane;
- `.abtn` and `.chip`: left out of the item text of a note.

A change to these names in `page.js` or `page.css` also changes `viewer.js`.

## Host seams

A host uses the server and the page as a library. The README's
[Library API](README.md#library-api) names each seam; this section says where each one sits.

- `Review.compose(payload)` holds the reply policy: the payload checks, the version check, and the
  reply format. `Review.submit` keeps the transport rules: the lock, the one-reply check, the
  UTF-8 check of the reply, the size limit, the delivery, and the finish step. The one-reply check runs before `compose`, so an
  invalid body after the reply, or before the page loaded the file, gets 409, not 400.
- `Review.static` maps each page path of one `Review` to its file: a file of the host's assets
  folder wins over the file of `assets/` with the same path. `Review.__init__` builds the map once,
  so two servers in one process can serve two layouts.
- `page.js` calls the hooks of `window.ReviewLayout` at seven points: `place` in `addComment`,
  `remove` in `removeComment`, `open` in `openNote`, `close` in `closeNote`, `refresh` in `refresh`
  after the comment counts and the buttons, `sent` after the receipt, and `ready` at the end of
  `boot`. The hooks get the comment of the model, so a layout reads the same `view` that the page
  builds. A hook that throws is logged with `console.error`, and the page goes on with its own
  step, so a host's error never turns a sent reply into a failed submit.
- Each block anchor has a target element and a range, so a layout places the card of a block as it
  places the card of an item. The range of a code block is the code below its head. The comment
  order does not change: the range still starts before any quote inside the code.

## What was mixed, and why it moves

Before this split, `page.js` had the document logic in part 1 and everything else in part 2. In
part 2, the textareas held the comment text, so the count, the button rules, and the submit body
read the DOM. Nothing could test them without a browser.

A host is the evidence for the split: the layout hooks in `page.js` all sit between the comment
model and the view. So a host layout keeps `logic.js` and `comments.js`, and changes only the
view.

## The comment model

`window.ReviewComments.create({ sections, compare, version })` returns one model for one page.

- `sections`: the `##` headings, in document order.
- `compare(a, b)`: the document order of two anchored comments in one section, by where each
  anchor starts on the page. The view passes the DOM range order. A test passes a plain function.
  The section comment always comes first.
- `version`: the file version that the page showed. The submit body carries it.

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
- `state()`: `count`, `sectionCounts` (`count` and `sectionComment` for each section), `approve` and
  `changes` (whether each button is enabled), `sending`, `sent`, and `unsent` (comments that were
  not sent, for the warning when the tab closes).
- `begin(decision)`: the submit body, or `null` when a submit is in flight or done.
- `fail()`: the submit failed, and a new one can start. `finish()`: the reply was sent.

## Follow-ups

- A committed browser test of the view. Today the view has the hand scenarios only.
