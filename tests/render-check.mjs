// Headless check of the renderer with node (no DOM).
// Usage: node tests/render-check.mjs [<markdown file>...]
// It imports marked, core/render.js, and core/anchors.js, splits each file, renders each part, and
// checks the result: no raw HTML, the sections, the tables, the code blocks, and the source line
// of each block. It cannot check CSS, layout, or the DOM code of view/page.js.
import { readFileSync } from 'node:fs';
import * as markedModule from '../annotatekit/web/vendor/marked.esm.js';
import * as logic from '../annotatekit/web/core/render.js';
import { anchorText } from '../annotatekit/web/core/anchors.js';

const read = (path) => readFileSync(path, 'utf-8');
const print = (text) => console.log(text);
const files = process.argv.slice(2);
const marked = logic.configure(markedModule);
let failures = 0;
const fail = (message) => { failures += 1; print('FAIL ' + message); };

// 1. Raw HTML never reaches the output as markup.
const hostile = [
  '# T\n\n<script>alert(1)</script>\n\n## S\n\nText <img src=x onerror=alert(1)> and <b onclick="x()">b</b>.\n\n<div onmouseover="x()">block</div>\n',
  '## S\n\n[bad](javascript:alert(1)) [ok](https://example.com) [rel](docs/a.md)\n\n![pic](http://evil.example/x.png)\n',
];
for (const source of hostile) {
  const parts = logic.splitDocument(marked, source);
  const html = [parts.intro, ...parts.sections.map((s) => s.tokens)].map((t) => logic.renderTokens(marked, t)).join('\n');
  if (/<script|<img|<div|<b[ >]|onerror=|onclick=|onmouseover=/i.test(html.replace(/&lt;[^]*?&gt;/g, ''))) fail('raw HTML in output: ' + html);
  if (/javascript:/i.test(html) && /href="javascript:/i.test(html)) fail('javascript: link kept');
  if (/<img/i.test(html)) fail('img tag kept');
}
// Metadata values and headings go through the same escaping renderer.
const metaDoc = '# Plan: <b onclick="x()">T</b>\n\n- Status: <img src=x onerror=alert(1)> approved\n- Branch: `b`\n\n## Risk tier\n\nB: text <script>x()</script>\n';
const metaParts = logic.splitDocument(marked, metaDoc);
const metaIntro = logic.readIntro(metaParts.intro);
if (metaIntro.meta.length !== 2) fail('metadata list not read: ' + JSON.stringify(metaIntro.meta));
const metaHtml = metaIntro.meta.map((f) => marked.parseInline(f.value)).join(' ') + marked.parseInline(metaIntro.h1);
if (/<img|<b |onerror=|onclick=/i.test(metaHtml.replace(/&lt;[^]*?&gt;/g, ''))) fail('raw HTML in metadata: ' + metaHtml);
if (metaIntro.h1 !== 'Plan: <b onclick="x()">T</b>') fail('h1 not read: ' + metaIntro.h1);

const expectEqual = (label, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) fail(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); };
expectEqual('reading minutes', [logic.readingMinutes(''), logic.readingMinutes('word '.repeat(460))], [1, 2]);
expectEqual('first h1', logic.firstH1(marked, 'Text\n\n# Title *x*\n\n# Second\n'), 'Title *x*');
expectEqual('intro fields', logic.readIntro(marked.lexer('# T\n\n- Status: draft\n- Branch: `b`\n\nText.\n')).meta,
  [{ key: 'Status', value: 'draft' }, { key: 'Branch', value: '`b`' }]);

// Anchor text: one line, at most 200 characters and "…".
expectEqual('anchor text', anchorText('  a\n\tb   c '), 'a b c');
expectEqual('anchor clip', anchorText('x'.repeat(250)), 'x'.repeat(200) + '…');
expectEqual('anchor 200', anchorText('x'.repeat(200)), 'x'.repeat(200));
expectEqual('anchor code points', Array.from(anchorText('😀'.repeat(201))).length, 201);

// Source lines of list items, table rows, paragraphs, code blocks, sub-headings, and blockquotes.
const linesOf = (source) => {
  const parts = logic.splitDocument(marked, source);
  return logic.sourceLines(marked, source, parts.tokens).map((e) => e.kind + ' ' + e.line);
};
const sample = [
  '# T', '', '## A', '', '- one', '- two', '  - two.a', '  - two.b', '    more text', '- three', '', // 1-11
  '1. first', '', '2. second', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '| 3 \\| x | 4 |', '', // 12-20
  '> - quoted', '> - again', '', '- item with a table:', '', '  | h | i |', '  | - | - |', '  | r | s |', '', // 21-29
  '```', '- not an item', '| not | a row |', '```', '- last', '', // 30-35
].join('\n');
expectEqual('source lines', linesOf(sample), [
  'item 5', 'item 6', 'item 7', 'item 8', 'item 10', 'item 12', 'paragraph 12', 'item 14', 'paragraph 14',
  'row 18', 'row 19', 'blockquote 21', 'item 21', 'item 22', 'item 24', 'paragraph 24', 'row 28', 'code 30', 'item 34',
]);
// A wrong line is worse than no line: a dedented paragraph must not move the search back.
expectEqual('source lines probe 1', linesOf('- Step one\n  Use the `- x` flag.\n  - x\n'), ['item 1', 'item 3']);
expectEqual('source lines probe 2', linesOf('- p\n  text line one\n  run a - q here\n  - q\n    - r\n'), ['item 1', 'item 4', 'item 5']);
expectEqual('source lines task and wide items', linesOf('- [ ] task\n- [x] done\n  more\n\n1.  wide\n    next\n\n    para\n'), ['item 1', 'item 2', 'item 5', 'paragraph 5', 'paragraph 8']);
expectEqual('source lines text later in the file', linesOf('- a\n  b\n  - c\n\na\nb\n\n- c\n'), ['item 1', 'item 3', 'paragraph 5', 'item 8']);
// An empty nested item: the search for its marker must not find the marker of the outer item.
expectEqual('source lines empty nested item', linesOf('* *\n| h | i |\n|---|---|\n| a | r |\n| s | t |\n'), ['item 1', 'item 1', 'row 4', 'row 5']);
expectEqual('source lines empty nested item, later items', linesOf('- -\n- b\n  - c\n'), ['item 1', 'item 1', 'item 2', 'item 3']);
expectEqual('source lines CRLF', linesOf('## A\r\n\r\n- a\r\n- b\r\n\r\n| x |\r\n| - |\r\n| y |\r\n'), ['item 3', 'item 4', 'row 8']);
// Blocks: a paragraph, fenced and indented code, sub-headings, and blockquotes, also nested.
const blocks = [
  '# T', '', 'Intro text.', '', '## A', '', 'First paragraph', 'on two lines.', '', // 1-9
  '### Sub', '', '#### Deeper ####', '', '```js', 'const x = 1;', '', 'run(x);', '```', '', // 10-19
  '    indented code', '    more', '', '> Quoted text', '> more', '>', '> > Inner quote', '', // 20-27
  '> ```', '> code in a quote', '> ```', '', '- loose item', '', '  Item paragraph.', '', // 28-35
  '  ```sh', '  make test', '  ```', '', '  > Quote in an item', '', '~~~', 'tilde fence', '~~~', '', // 36-45
  '> ### Heading in a quote', '', '###### Six', '', 'Last paragraph.', '', // 46-51
].join('\n');
expectEqual('source lines of blocks', linesOf(blocks), [
  'paragraph 3', 'paragraph 7', 'heading 10', 'heading 12', 'code 14', 'code 20', 'blockquote 23', 'paragraph 23',
  'blockquote 26', 'paragraph 26', 'blockquote 28', 'code 28', 'item 32', 'paragraph 32', 'paragraph 34', 'code 36',
  'blockquote 40', 'paragraph 40', 'code 42', 'blockquote 46', 'heading 46', 'heading 48', 'paragraph 50',
]);
const blockParts = logic.splitDocument(marked, blocks);
logic.sourceLines(marked, blocks, blockParts.tokens);
const blockHtml = logic.renderTokens(marked, blockParts.sections[0].tokens);
for (const tag of ['<p data-line="7">First', '<h3 data-line="10">Sub', '<h4 data-line="12">Deeper', '<h6 data-line="48">Six',
  '<pre data-line="14" data-code-line="15"><code class="language-js">', '<pre data-line="20" data-code-line="20"><code>indented',
  '<blockquote data-line="23">', '<pre data-line="28" data-code-line="29">', '<pre data-line="36" data-code-line="37">',
  '<pre data-line="42" data-code-line="43">', '<blockquote data-line="40">']) {
  if (!blockHtml.includes(tag)) fail('block without its data-line: ' + tag + '\n' + blockHtml);
}
// A "## " or "# " heading gets no line: it is a section heading or the title.
if (/<h[12] data-line/.test(logic.renderTokens(marked, blockParts.tokens))) fail('a # or ## heading has a data-line');
// A block whose line is not found gets no line, and the blocks after it at the same level get
// none either. Here the tokens come from text that is not in the source.
const lost = 'Same start.\n\nChanged text.\n\n### After\n\n```\ncode\n```\n';
const lostTokens = marked.lexer('Same start.\n\nOther text.\n\n### After\n\n```\ncode\n```\n');
expectEqual('source lines of a block not found', logic.sourceLines(marked, lost, lostTokens).map((e) => e.kind + ' ' + e.line), ['paragraph 1']);
const lostHtml = marked.parser(lostTokens);
if ((lostHtml.match(/data-line/g) || []).length !== 1) fail('a block whose line is not found has a data-line: ' + lostHtml);
const itemSource = '## A\n\n- a\n  - b\n';
const itemParts = logic.splitDocument(marked, itemSource);
logic.sourceLines(marked, itemSource, itemParts.tokens);
const itemHtml = logic.renderTokens(marked, itemParts.sections[0].tokens);
if (!/<li data-line="3">a/.test(itemHtml) || !/<li data-line="4">b/.test(itemHtml)) fail('list items have no data-line: ' + itemHtml);
const tableHtml = logic.renderTokens(marked, logic.splitDocument(marked, '| x |\n| - |\n| y |\n').intro);
if (!/<div class="table-wrap">/.test(tableHtml)) fail('table without source lines changed: ' + tableHtml);

// Each entry of sourceLines points at the source line of its item, row, or block. The line of a
// block holds its first text line. Each line of code is on its line in the file, counted from the
// data-code-line that the renderer writes.
const BLOCK_KINDS = ['paragraph', 'code', 'heading', 'blockquote'];
function checkSourceLines(path, source, tokens) {
  const lines = source.replace(/\r\n|\r/g, '\n').split('\n');
  const entries = logic.sourceLines(marked, source, tokens);
  const want = { item: 0, row: 0, paragraph: 0, code: 0, heading: 0, blockquote: 0 };
  const walk = (list) => {
    for (const token of list) {
      if (token.type === 'list') token.items.forEach((item) => { want.item += 1; walk(item.tokens); });
      else if (token.type === 'table') want.row += token.rows.length;
      else if (BLOCK_KINDS.includes(token.type) && !(token.type === 'heading' && token.depth < 3)) want[token.type] += 1;
      if (token.type === 'blockquote') walk(token.tokens);
    }
  };
  walk(tokens);
  const got = { item: 0, row: 0, paragraph: 0, code: 0, heading: 0, blockquote: 0 };
  let bad = 0;
  const wrong = (entry, line) => { bad += 1; if (bad <= 3) fail(path + ': ' + entry.kind + ' at line ' + entry.line + ' does not match: ' + JSON.stringify(line)); };
  for (const entry of entries) {
    got[entry.kind] += 1;
    const line = lines[entry.line - 1] || '';
    let ok;
    if (entry.kind === 'item') {
      ok = /^[ \t>]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line) && line.includes(entry.token.text.split('\n')[0].trim().slice(0, 30));
    } else if (entry.kind === 'row') {
      ok = /\|/.test(line) && entry.token.every((cell) => line.replace(/\\\|/g, '|').includes(cell.text.trim().slice(0, 30)));
    } else {
      const first = String(entry.token.raw).split('\n').map((text) => text.trim()).find(Boolean) || '';
      ok = line.includes(first.slice(0, 30));
    }
    if (ok && entry.kind === 'code') {
      const match = marked.parser([entry.token]).match(/data-code-line="(\d+)"/);
      const start = match ? Number(match[1]) : 0;
      ok = start > 0 && entry.token.text.split('\n').every((text, k) => (lines[start - 1 + k] || '').includes(text.trim()));
    }
    if (!ok) wrong(entry, line);
  }
  const counts = Object.keys(want).map((kind) => got[kind] + '/' + want[kind] + ' ' + kind);
  if (Object.keys(want).some((kind) => got[kind] !== want[kind])) fail(path + ': ' + counts.join(', ') + ' have a line');
  return Object.keys(want).map((kind) => got[kind] + ' ' + kind).join(', ') + (bad ? ', ' + bad + ' wrong' : '');
}
checkSourceLines('sample', sample, logic.splitDocument(marked, sample).tokens);
checkSourceLines('blocks', blocks, logic.splitDocument(marked, blocks).tokens);

const demo = logic.renderTokens(marked, logic.splitDocument(marked, '## S\n\n<script>alert(1)</script>\n\nx <img src=x onerror=alert(1)>\n').sections[0].tokens);
if (!demo.includes('&lt;script&gt;alert(1)&lt;/script&gt;') || !demo.includes('&lt;img src=x onerror=alert(1)&gt;')) fail('raw HTML is not shown as text: ' + demo);

// 2. Each real file: every "## " heading outside code fences becomes one section.
for (const path of files) {
  const source = read(path);
  const expected = [];
  let fenced = null;
  for (const line of source.split('\n')) {
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (!fenced) fenced = fence[1][0];
      else if (fence[1][0] === fenced) fenced = null;
      continue;
    }
    if (!fenced && /^## /.test(line)) expected.push(line.slice(3).trim());
  }
  let ok = true;
  try {
    const parts = logic.splitDocument(marked, source);
    const got = parts.sections.map((s) => s.heading);
    if (JSON.stringify(got) !== JSON.stringify(expected)) { ok = false; fail(path + ': sections differ\n  expected ' + JSON.stringify(expected) + '\n  got      ' + JSON.stringify(got)); }
    const html = [parts.intro, ...parts.sections.map((s) => s.tokens)].map((t) => logic.renderTokens(marked, t)).join('\n');
    if (/<script/i.test(html)) { ok = false; fail(path + ': <script> in output'); }
    const tables = (source.match(/^\|.*\|\s*$\n^\|[ :|-]+\|\s*$/gm) || []).length;
    const rendered = (html.match(/<table>/g) || []).length;
    if (tables !== rendered) { ok = false; fail(path + ': ' + tables + ' tables in the file, ' + rendered + ' rendered'); }
    // Fenced blocks from the file text, and indented blocks from the tokens.
    let indented = 0;
    marked.walkTokens(parts.tokens, (token) => { if (token.type === 'code' && token.codeBlockStyle === 'indented') indented += 1; });
    const fences = Math.floor((source.match(/^ {0,3}(```|~~~)/gm) || []).length / 2) + indented;
    const pres = (html.match(/<pre[ >]/g) || []).length;
    if (fences !== pres) { ok = false; fail(path + ': ' + fences + ' code blocks in the file, ' + pres + ' rendered'); }
    print((ok ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  sections=' + got.length + ' tables=' + rendered + ' code=' + pres);
    const before = failures;
    const anchors = checkSourceLines(path, source, parts.tokens);
    print((failures === before ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  source lines: ' + anchors);
  } catch (error) {
    fail(path + ': ' + error + '\n' + error.stack);
  }
}
print(failures ? failures + ' failure(s)' : 'all checks passed');
process.exit(failures ? 1 : 0);
