// Headless check of the page logic under gjs, node, deno, or bun (no DOM).
// Usage: <runtime> review-page/tests/render-check.js <assets dir> <markdown file>...
// (gjs: `gjs render-check.js ...`; node: `node render-check.js ...`; deno: `deno run -A render-check.js ...`)
// It loads marked and logic.js, splits each file, renders each part, and checks the result. It also
// checks the semantic components: the kind, the metadata, the risk tier, and the focus lanes.
// It cannot check CSS, layout, or the DOM code of page.js.
const decoder = new TextDecoder('utf-8');
let ARGS, read, print, exit;
if (typeof imports !== 'undefined' && imports.gi) { // gjs
  imports.gi.versions.GLib = '2.0';
  const { GLib } = imports.gi;
  ARGS = ARGV;
  read = (path) => decoder.decode(GLib.file_get_contents(path)[1]);
  print = globalThis.print;
  exit = (code) => imports.system.exit(code);
} else if (typeof Deno !== 'undefined') {
  ARGS = Deno.args;
  read = (path) => Deno.readTextFileSync(path);
  print = (text) => console.log(text);
  exit = (code) => Deno.exit(code);
} else { // node, bun
  const fs = require('fs');
  ARGS = process.argv.slice(2);
  read = (path) => fs.readFileSync(path, 'utf-8');
  print = (text) => console.log(text);
  exit = (code) => process.exit(code);
}
const assets = ARGS[0];
const files = ARGS.slice(1);

globalThis.window = globalThis;
(0, eval)(read(assets + '/marked.umd.js'));
(0, eval)(read(assets + '/logic.js'));
const logic = globalThis.ReviewLogic;
const marked = logic.configure(globalThis.marked);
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
if (logic.docKind(metaIntro.h1).kind !== 'plan') fail('plan not detected');

// Semantic helpers.
const expectEqual = (label, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) fail(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); };
expectEqual('kind packet', logic.docKind('Review packet: X').kind, 'packet');
expectEqual('kind generic', logic.docKind('Notes').kind, 'generic');
expectEqual('status', logic.statusTone('approved 2026-11-13 at bd88183'), { tone: 'success', label: 'Approved', rest: '2026-11-13 at bd88183' });
expectEqual('status unknown', logic.statusTone('parked until May').tone, 'neutral');
expectEqual('result passed', logic.resultTone('passed: 32 tests'), { tone: 'success', label: 'Passed', length: 6 });
expectEqual('result not run', logic.resultTone('not run: exit 3').tone, 'neutral');
expectEqual('result after merge', logic.resultTone('after merge').tone, 'warning');
expectEqual('result failed', logic.resultTone('Failed (exit 1)').tone, 'danger');
expectEqual('result free text', logic.resultTone('see the log'), null);
expectEqual('chip', ['planned', 'not in plan', 'in branch', 'proposed', 'main'].map(logic.chipTone), ['success', 'warning', 'info', 'accent', null]);
expectEqual('tier', logic.riskTier(marked.lexer('B: no contract.')).tier, 'B');
expectEqual('no tier', logic.riskTier(marked.lexer('Because of the contract.')), null);
expectEqual('tier forms', ['A by the rule: x', 'B (no contract): x', 'Tier C. x', '**B**: x'].map((t) => logic.riskTier(marked.lexer(t)).tier), ['A', 'B', 'C', 'B']);
expectEqual('tier text', logic.riskTier(marked.lexer('B: no contract.')).text, 'no contract.');
expectEqual('warning', ['None. The worktree is clean.', 'none.', 'No warnings.', 'n/a', 'installed on 2026-11-13.', 'The review reviewed 5478831.', 'Nonexistent file'].map(logic.isRealWarning), [false, false, false, false, true, true, true]);
const lanes = logic.splitLanes(marked.lexer('### Read every line\n- None.\n\n### Tests\n- a\n- b\n'));
expectEqual('lanes', lanes.lanes.map((l) => [l.heading, l.count, l.tone]), [['Read every line', 0, 'danger'], ['Tests', 2, 'success']]);

// The revisions fact counts "###" headings and "R<n>" items. Other list items do not count.
const revisionCount = (markdown) => {
  const fact = logic.documentFacts(logic.splitDocument(marked, markdown).sections).find((f) => /^revisions?$/.test(f.label));
  return fact ? fact.value : null;
};
expectEqual('revisions items', revisionCount('## Revisions\n\n- R1 2026-11-14: a\n- R2 2026-11-15: b\n'), '2');
expectEqual('revisions headings', revisionCount('## Revisions\n\n### R1\ntext\n\n### R2\ntext\n'), '2');
expectEqual('revisions plain items', revisionCount('## Revisions\n\n### R1\n- a\n- b\n'), '1');
expectEqual('revisions none', revisionCount('## Revisions\n\n- None.\n'), null);

// Anchor text: one line, at most 200 characters and "…".
expectEqual('anchor text', logic.anchorText('  a\n\tb   c '), 'a b c');
expectEqual('anchor clip', logic.anchorText('x'.repeat(250)), 'x'.repeat(200) + '…');
expectEqual('anchor 200', logic.anchorText('x'.repeat(200)), 'x'.repeat(200));
expectEqual('anchor code points', Array.from(logic.anchorText('😀'.repeat(201))).length, 201);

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
    // Semantic components: the kind, the metadata, the risk tier, the focus lanes, the results.
    const intro = logic.readIntro(parts.intro);
    const kind = logic.docKind(intro.h1);
    const prefix = /^# Plan:/m.test(source) ? 'plan' : /^# Review packet:/m.test(source) ? 'packet' : 'generic';
    if (kind.kind !== prefix) { ok = false; fail(path + ': kind ' + kind.kind + ', expected ' + prefix); }
    if (kind.kind !== 'generic' && intro.meta.length < 3) { ok = false; fail(path + ': only ' + intro.meta.length + ' metadata fields'); }
    let tier = '-';
    let laneText = '-';
    for (const section of parts.sections) {
      const role = logic.sectionRole(section.heading);
      if (role === 'risk') {
        const found = logic.riskTier(section.tokens);
        if (!found) { ok = false; fail(path + ': no risk tier letter in "' + section.heading + '"'); } else tier = found.tier;
      }
      if (role === 'focus') {
        const split = logic.splitLanes(section.tokens);
        const h3 = section.tokens.filter((t) => t.type === 'heading' && t.depth === 3).length;
        if (split.lanes.length !== h3 || !h3) { ok = false; fail(path + ': ' + split.lanes.length + ' lanes for ' + h3 + ' groups'); }
        laneText = split.lanes.map((l) => l.count).join('/');
      }
    }
    const warning = intro.meta.find((f) => /^warning/i.test(f.key));
    const warnText = warning ? (logic.isRealWarning(warning.value) ? ' warning=real' : ' warning=none') : '';
    const facts = logic.documentFacts(parts.sections).map((f) => f.value + ' ' + f.label).join(', ');
    print((ok ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  kind=' + kind.kind + ' meta=' + intro.meta.length + ' tier=' + tier + ' lanes=' + laneText + warnText + (facts ? '  [' + facts + ']' : ''));
    print((ok ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  sections=' + got.length + ' tables=' + rendered + ' code=' + pres);
    const before = failures;
    const anchors = checkSourceLines(path, source, parts.tokens);
    print((failures === before ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  source lines: ' + anchors);
  } catch (error) {
    fail(path + ': ' + error + '\n' + error.stack);
  }
}
print(failures ? failures + ' failure(s)' : 'all checks passed');
exit(failures ? 1 : 0);
