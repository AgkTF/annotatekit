// Headless check of the page logic under gjs, node, deno, or bun (no DOM).
// Usage: <runtime> review-page/tests/render-check.js <assets dir> <markdown file>...
// (gjs: `gjs render-check.js ...`; node: `node render-check.js ...`; deno: `deno run -A render-check.js ...`)
// It loads marked and page.js, splits each file, renders each part, and checks the result. It also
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
(0, eval)(read(assets + '/page.js'));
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
    const fences = (source.match(/^ {0,3}(```|~~~)/gm) || []).length / 2;
    const pres = (html.match(/<pre>/g) || []).length;
    if (Math.floor(fences) !== pres) { ok = false; fail(path + ': ' + Math.floor(fences) + ' code blocks in the file, ' + pres + ' rendered'); }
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
  } catch (error) {
    fail(path + ': ' + error + '\n' + error.stack);
  }
}
print(failures ? failures + ' failure(s)' : 'all checks passed');
exit(failures ? 1 : 0);
