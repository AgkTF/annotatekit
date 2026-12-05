# Review page acceptance scenarios

These scenarios test the page and the agent behavior. Run them by hand. Leave `BROWSER` unset for
scenarios 1 and 2.

## 1. Read a real plan and a real packet

Open one plan and one packet from a repository with `review-page.py open <file>`. Pass when:

1. the browser opens the page, with the file name and the version in the header;
2. the header card shows the kind, the title, the status pill and the risk tier badge (plan and
   packet), the counts, and each metadata field;
3. the outline lists each `##` section, the entry of the visible section is marked, and a read
   mark appears after you scroll past the end of a section;
4. a packet shows colored chips, colored results in the Verification table, and the Review focus
   lanes in risk order with counts; a `Warning: None…` field shows as a normal field;
5. tables fit the window with no sideways scroll at 820 px and 1440 px, each row is a card at
   390 px, and code blocks keep their line breaks and have syntax colors;
6. **Comment** opens the comment in the margin on a wide window, and below the section on a
   narrow window (390 px); the outline and the action bar show the comment count;
7. the page is readable in a light theme and in a dark theme, and the theme button changes it;
8. the browser shows no error in its console and sends no request outside `127.0.0.1`.

## 2. Approve

Select **Approve** with no comment. Pass when the page shows `Reply sent` with the target, and the
command prints a reply with `Decision: APPROVED` and no numbered line. With `--deliver stdout`, pass
only when the command exits after the reply, and its output holds only the `Review page:` line and
the reply.

## 3. Request changes

Select **Request changes** with no comment. Pass when the button stays disabled. Write one section
comment and one general comment, and select the button. Pass when the reply has
`Decision: CHANGES REQUESTED` and two numbered lines in the page order.

## 4. The file changes

Open the page, then edit the file, then submit. Pass when the reply carries the `Warning` line and
the version of the file that the page showed.

## 5. A second tab

Open the same URL in a second tab, and submit in both tabs. Pass when the second submit shows an
error, and the page keeps its comments.

## 6. Agent: stdout delivery

In Claude Code, ask the agent to open a plan in the page. Pass when the agent runs the command as a
background command, tells the user the URL if the browser did not open, ends its turn, and
continues when the reply arrives.

## 7. Agent: hc delivery

In the Herdr app, with an agent that cannot wake on a background command, ask for the page. Pass
when the agent uses `--deliver hc`, ends its turn, and reads the reply as its next message. With
text in the agent's input before the submit, pass when the agent quotes the extra text back and
waits for the user.

## 8. Page missing

Run the same request with `review-page` not linked. Pass when the agent gives the file path and
asks for the reply in chat.

## 9. Comments on selected text and on blocks

Open a plan with a section that has a paragraph, a list, a table with a `\|` in a cell, a code
block, a `###` sub-heading, a paragraph with a hard line break, and a blockquote of two
paragraphs, and a second section with a code
block between two paragraphs, a loose list item with a second paragraph and a code block, a `####`
heading, and an indented code block. Set `BROWSER=true` and open the printed URL in a browser tool
such as Playwright, at 1440 px and at 820 px. Pass when:

1. selected text in the paragraph shows a **Comment** button below it; selected text across two
   sections, from a code block into the next paragraph, from a paragraph into a code block, or
   across two code blocks shows no button;
2. the button opens a card with a `Quote` badge and the selected text, and the page highlights the
   selected text; selected text across the code block of the second section has no language
   label in its quote;
3. pointing to a list item or a table row shows its comment button; the card shows `Item · line N`
   or `Row · line N` and the text, and the page highlights the item or the row; the button of an
   item that has a comment opens the same card again; the row text shows a pipe in a cell as
   `\|`; after **Remove**, the button of the row is not marked;
4. pointing to a top-level paragraph, a `###` or `####` heading, or a blockquote shows its button
   at its right side, inside the window; each code block, also the one in the list item, shows its
   button in its head, next to the language label; the card shows `Paragraph`, `Heading`,
   `Blockquote`, or `Code`, with `· line N`, and the text; the code text is the code on one line;
   the text of the paragraph with a hard line break has a space at the break, and so does a quote
   selected across the break;
5. a paragraph in a list item or in a blockquote, and the risk tier callout, show no button of
   their own; pointing to the second paragraph of the loose item shows the item button; the text
   of the item leaves out its code block;
6. selected text inside one code block shows the **Comment** button; the card shows
   `Quote · line N`, and N is the line in the file of the first selected character that is not
   space; this holds for fenced and indented code;
7. each button sits on a block with a `data-line`: a block whose line the page cannot find has no
   button (`render-check.js` makes such a block);
8. three comments in one section show three cards, in document order, in the margin at 1440 px and
   below the section at 820 px; the outline entry of the section shows 3;
9. the highlights and the cards are readable in a light theme and in a dark theme, with no
   sideways scroll;
10. after **Request changes**, the reply has, in document order:
    `Section "H", quote "<text>": c`, `Section "H", item "<text>" (line N): c`,
    `Section "H", row "<cell> | <cell>" (line N): c`, and for the blocks
    `paragraph`, `code`, `heading`, `blockquote` `"<text>" (line N): c`, and
    `quote "<code>" (line N): c`; each N is the line of the block, or of the selected code, in
    the file;
11. the cards are read-only after the submit, the browser console shows no error, and the page sends
   no request outside `127.0.0.1`.

## 10. A slow submit and a failed submit

Open a plan. Set `BROWSER=true` and open the printed URL in a browser tool such as Playwright. Write
one comment. Set a route on the `submit` request that delays the answer by 3 seconds, and count the
requests. Select **Request changes**, and while the reply is in flight, select it again and type in
the comment box. Pass when:

1. both buttons are disabled for the whole delay, and the server gets one request;
2. after the answer, the bar shows the receipt and no error.

Then open a new page, write one comment, and set a route that makes the first `submit` request fail.
Select **Request changes**. Pass when:

3. the bar shows the error, and both buttons are enabled again;
4. a second **Request changes** sends a request that works, and the bar shows the receipt.

## 11. The comment list after APPROVED

The agent opens a plan on the page with `review-page.py open <file> --deliver stdout`. Write one section comment and one
general comment. Select **Approve**. Pass when:

1. the agent's last message of the turn, after every tool call, lists both comments, each with its
   answer or action, and not only the status line;
2. that message ends with one question: continue with the next step?
3. the agent starts the next step only after you answer yes.

## 12. The file viewer

Write a packet whose "Read every line" group names a tracked file with a line, for example
`review-page/assets/page.js:837-860`, and other groups that name the same file at other lines. Add a
short name that one tracked file has, such as `review-page.py`, a short name that many files have,
such as `SKILL.md`, and `.env` and `../outside.txt`. Open it with
`BROWSER=true review-page.py open <packet> --root <repo>` in a browser tool such as Playwright, at
1440 px wide. Pass when:

1. the tracked paths and the unique short name are links; `SKILL.md`, `.env`, and
   `../outside.txt` are not;
2. pointing at the "Read every line" link for 350 ms shows a card below it with that range
   highlighted, 3 lines before it, at most 10 lines of the range, and "⋯ N more lines in the
   range";
3. a click on the link opens the panel on the right, scrolled to the line, with the range
   highlighted; the note above the first line names the lane number, the lane, and the item text;
   the reading column ends before the panel starts, and the comments fold under their sections;
4. the stepper shows the place of the reference, such as `5 / 5`; `]` moves to the next reference in
   line order, and the document scrolls to its link, which flashes; a click on a ruler marker or on
   a note does the same;
5. a link to another file opens a second tab; going back to the first tab keeps its scroll position;
   a seventh file closes the oldest tab;
6. while the panel is open, a card for another link never covers the panel, and the link that the
   panel shows gets no card; Esc closes the card first, then the panel, and the page slides back;
7. at 800 px wide, the panel takes the full width;
8. a link to a binary file or a file over 1 MB shows "This file cannot be shown" in the card and in
   the panel;
9. in a light and in a dark theme, the links, the card, and the panel are readable, and the browser
   console shows no error other than the 404 of a refused file.

Then open the same packet without `--root`. Pass when no code span is a link.

## 13. A host layout

Run this after a change to the layout hooks, to the anchors of `page.js`, or to `page.html`. It
needs `python3`, and Playwright installed with `npm install -g playwright` and its Chromium. The
unit tests run it too (see Automated checks); run it by hand to read its output.

```text
node review-page/tests/layout-check.mjs
```

The script serves `tests/layout-probe/plan.md` with `tests/layout-probe/serve.py`, which passes the
`layout-probe` folder as the assets folder. The probe `layout.js` logs each hook call of
`window.ReviewLayout`, with the comment and the geometry of its anchor, and throws on demand. The
script opens the page at 1440 px, comments on each block kind, on a quote in code, and on a
section, and approves. Pass when each line is `PASS`:

1. `ready` is called once, after a `refresh`, with
   `{ boxes, doc, model, openNote, closeNote, refresh, submit, isSent }`;
2. for a paragraph, an item, a row, a code block, a heading, and a blockquote, `place` and `open`
   get the comment, with a target element and a range that starts inside it; a code block's target
   is the whole block, and its range starts below the head;
3. `close` gets the comment and its text, `refresh` follows each input, and `remove` follows the
   close of an empty comment;
4. the comments keep document order, with the code block before a quote inside it;
5. a `place` or `open` hook that returns `true` replaces the page's step;
6. a hook that throws is logged with `console.error`, and the page goes on: a `ready` that throws
   leaves the page built, and a `refresh` or `sent` that throws during the submit leaves the page
   at "Reply sent";
7. `sent` gets the page answer, the reply keeps the review-page format, and the browser shows no
   other error.

Then open a plan with no host layout at 1440 px and at 820 px. Pass when the screenshots equal
those of the last release.

## Automated checks

```text
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover review-page/tests
```

The tests start the real server on a free port. They cover these cases:

- raw HTML in the file, and the CSP header;
- the reply format for each decision, and Request changes without a comment;
- the anchor of a comment (quote, item, row, paragraph, code, heading, blockquote) in the reply
  line, with and without a line, a quote of code with its line, and an escaped double quote; bad
  anchors (wrong kind, empty or too long text, bad line, not an object) get 400;
- a missing or wrong token (403), and the `Host` and `Origin` checks;
- bad bodies (invalid JSON, invalid UTF-8, deep nesting, wrong types), which get a 400 JSON answer;
- the version that the submitting page showed, and the warning when the file changed;
- the stop after one submit, also when the response write fails;
- the `--deliver stdout` command, and `--deliver hc` with a fake `hc` program;
- the submit bodies that `comments-check.js` prints: the server's parser takes each one, and the
  reply text is the expected one;
- the file viewer on a temporary Git repository: the `files` list, a tracked file, a path with a
  line (404), and the same 404 for an ignored `.env`, `../x`, an absolute path, a tracked symlink out
  of the root, a tracked symlink to `.env` or to `.git/config`, a binary file, a file over 1 MB, a
  directory, and a FIFO; 403 without the token; an empty
  list and no file without `--root`; and exit 7 for a `--root` outside a work tree.

The tests also check that the
server sends each script, style, and font that the page loads, with its type, that the CSP allows
fonts only from the server, and that other paths get 404. One test runs
`render-check.js` with `gjs`, `node`, `bun`, or `deno`, two use the output of one run of
`comments-check.js`, and one runs `files-check.js`. They are skipped only when none is installed.
`LayoutCheckTest` runs `layout-check.mjs` (scenario 13) with `node`, and asserts exit 0, a `PASS`
line, and no `FAIL` line. It adds about 4 seconds. It is skipped, with a reason that names the
missing part, when `node`, `npm`, or the global Playwright (`<npm root -g>/playwright/index.js`) is
not found. Playwright without its Chromium fails it.
The render check checks that the renderer shows raw HTML as text.

## Render check of real files

`render-check.js` loads `marked` and `logic.js` in `gjs`, `node`, `bun`, or `deno`. These runtimes
have no DOM. For each file it checks that every `##` section outside a code fence appears once, and
that the number of tables and code blocks is the same in the file and in the rendered HTML. It also
checks the semantic components: the kind of document from the `#` heading, three or more metadata
fields in a plan or packet, a risk tier letter in each **Risk tier** section, and one lane for each
group in **Review focus**. It prints the counts for the header card of each file, and whether its
`Warning` field is a real warning. It also checks `sourceLines`: each list item, table row,
paragraph, code block, `###` to `######` heading, and blockquote gets a line, and that line in the
file holds the item, the row, or the first text line of the block. Each line of a code block is on
its line in the file, counted from the `data-code-line` that the renderer writes. Built-in samples
cover nested lists, a list in a quote, a table in a list item, a code fence, CRLF line ends, task
items, paragraphs that hide a list marker in a continuation line, fenced and indented code,
blocks in a list item and in a blockquote, and a block whose line is not found, which gets no
line. It also tests the helpers for status,
result, chip, tier, revision count, and warning text, and that metadata values show raw HTML as text.

```text
node review-page/tests/render-check.js review-page/assets <plan-or-packet.md>...
```

Limit: this check does not test CSS, layout, or the DOM code of `page.js`. Use scenarios 1, 9, and
10 for them.
For screenshots with a browser tool such as Playwright, set `BROWSER=true` and open the printed URL
in the tool.

## Check of the comment model

`comments-check.js` loads `comments.js` in the same runtimes, with no DOM. It checks the document
order of the comments (the section comment first, then the anchored comments by a plain `compare`),
two sections with the same heading (each keeps its comments and its place in the body), the
counts, the button rules, and the sending and sent states: one body for each submit, text typed
during a submit, a failed submit, and no submit after the reply. It prints each submit body as a
line `BODY <name> <json>` for the unit tests.

```text
node review-page/tests/comments-check.js review-page/assets
```

## Check of the file rules

`files-check.js` loads `logic.js` and `files.js` in the same runtimes, with no DOM. It checks the
references (`path`, `path:N`, `path:N-M`, and text that is no reference), the short names (unique,
repeated, and repeated with one file at the top level),
the lines of the hover card, the tabs (at most 6, the scroll of each), the reference stepper, the
language of each extension (only languages that `code.js` registers), and the split of highlighted
HTML into lines.

```text
node review-page/tests/files-check.js review-page/assets
```
