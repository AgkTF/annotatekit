// Headless check of the file viewer rules under gjs, node, deno, or bun (no DOM).
// Usage: <runtime> review-page/tests/files-check.js <assets dir>
// (gjs: `gjs files-check.js ...`; node: `node files-check.js ...`; deno: `deno run -A files-check.js ...`)
// It loads logic.js and files.js, and checks the reference parsing, the short names, the card lines, the tabs,
// the reference stepper, the languages, and the split of highlighted HTML into lines.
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

globalThis.window = globalThis;
(0, eval)(read(assets + '/logic.js'));
(0, eval)(read(assets + '/files.js'));
const F = globalThis.ReviewFiles;
let failures = 0;
const fail = (message) => { failures += 1; print('FAIL ' + message); };
const expectEqual = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
};

const TRACKED = [
  'review-page/assets/page.js',
  'review-page/scripts/review-page.py',
  'review-page/README.md',
  'work-plan/README.md',
  'README.md',
  'Makefile',
];
const tracked = F.create(TRACKED);

// 1. A code span with a tracked path, with `:N`, or with `:N-M`, is a reference.
expectEqual('path', tracked.parse('review-page/assets/page.js'), { path: 'review-page/assets/page.js', start: null, end: null });
expectEqual('path:N', tracked.parse('review-page/assets/page.js:286'), { path: 'review-page/assets/page.js', start: 286, end: 286 });
expectEqual('path:N-M', tracked.parse('review-page/assets/page.js:280-296'), { path: 'review-page/assets/page.js', start: 280, end: 296 });
expectEqual('space around', tracked.parse('  Makefile:3 '), { path: 'Makefile', start: 3, end: 3 });
expectEqual('no extension', tracked.parse('Makefile'), { path: 'Makefile', start: null, end: null });

// 2. Not a reference: an untracked path, a path outside, a bad line, or other code.
for (const text of ['review-page/assets/nothing.js', '../review-page/assets/page.js', '/etc/passwd',
  'review-page/assets/page.js:0', 'review-page/assets/page.js:9-3', 'review-page/assets/page.js:', 'review-page/assets/page.js:a',
  'review-page/assets/page.js:1-2-3', 'page.js extra', 'npm test', '', 'review-page/assets/page.js:12345678',
  './review-page/assets/page.js', 'review-page/assets']) {
  expectEqual('not a reference: ' + JSON.stringify(text), tracked.parse(text), null);
}

// 3. A short name is a reference only when exactly one tracked file has it.
expectEqual('unique short name', tracked.parse('review-page.py'), { path: 'review-page/scripts/review-page.py', start: null, end: null });
expectEqual('unique short name with a line', tracked.parse('page.js:12'), { path: 'review-page/assets/page.js', start: 12, end: 12 });
// README.md is a short name: a top-level README.md does not make it a link, since three tracked
// files have that name.
expectEqual('repeated short name', tracked.parse('README.md'), null);
expectEqual('repeated short name with a line', tracked.parse('README.md:4'), null);
expectEqual('the full path of a repeated name', tracked.parse('work-plan/README.md:2'), { path: 'work-plan/README.md', start: 2, end: 2 });
expectEqual('a unique top-level name', F.create(['README.md', 'a/b.md']).parse('README.md'), { path: 'README.md', start: null, end: null });
expectEqual('a partial path is not a short name', tracked.parse('assets/page.js'), null);
expectEqual('has', [tracked.has('Makefile'), tracked.has('page.js')], [true, false]);
expectEqual('empty list', F.create([]).parse('Makefile'), null);
expectEqual('split path', [F.splitPath('a/b/c.js'), F.splitPath('Makefile')],
  [{ dir: 'a/b/', name: 'c.js' }, { dir: '', name: 'Makefile' }]);

// 4. The card: the target with 3 lines around, a range of at most 10 lines then the rest named,
// and the first 10 lines without a line.
expectEqual('card line', F.cardLines(100, { start: 50, end: 50 }), { from: 47, to: 53, hit: { start: 50, end: 50 }, gap: null });
expectEqual('card line at the top', F.cardLines(100, { start: 2, end: 2 }), { from: 1, to: 5, hit: { start: 2, end: 2 }, gap: null });
expectEqual('card line at the end', F.cardLines(100, { start: 99, end: 99 }), { from: 96, to: 100, hit: { start: 99, end: 99 }, gap: null });
expectEqual('card short range', F.cardLines(100, { start: 20, end: 25 }), { from: 17, to: 28, hit: { start: 20, end: 25 }, gap: null });
expectEqual('card range of 10', F.cardLines(100, { start: 20, end: 29 }), { from: 17, to: 32, hit: { start: 20, end: 29 }, gap: null });
expectEqual('card long range', F.cardLines(100, { start: 20, end: 45 }),
  { from: 17, to: 29, hit: { start: 20, end: 29 }, gap: '⋯ 16 more lines in the range' });
expectEqual('card no line', F.cardLines(100, { start: null, end: null }), { from: 1, to: 10, hit: null, gap: '⋯ 90 more lines' });
expectEqual('card no line, short file', F.cardLines(4, { start: null, end: null }), { from: 1, to: 4, hit: null, gap: null });
expectEqual('card line past the end', F.cardLines(10, { start: 40, end: 40 }), { from: 7, to: 10, hit: { start: 10, end: 10 }, gap: null });
expectEqual('card empty file', F.cardLines(0, { start: 3, end: 3 }), { from: 1, to: 0, hit: null, gap: null });

// 5. Tabs: one tab for each file, at most 6, the oldest goes, and each keeps its scroll.
{
  const tabs = F.createTabs();
  const a = tabs.open('a.js');
  tabs.save(120);
  const b = tabs.open('b.js');
  expectEqual('tab scroll kept', [a.scroll, b.scroll], [120, null]);
  expectEqual('reopen is the same tab', tabs.open('a.js') === a, true);
  expectEqual('reopen keeps the scroll', tabs.current().scroll, 120);
  expectEqual('reopen keeps the order', tabs.list().map((t) => t.path), ['a.js', 'b.js']);
  ['c', 'd', 'e', 'f'].forEach((name) => tabs.open(name + '.js'));
  expectEqual('six tabs', tabs.list().length, 6);
  tabs.open('g.js');
  expectEqual('at most six, the oldest goes', tabs.list().map((t) => t.path), ['b.js', 'c.js', 'd.js', 'e.js', 'f.js', 'g.js']);
  expectEqual('the new tab is current', tabs.current().path, 'g.js');
  tabs.open('d.js');
  expectEqual('close the current: the next one', tabs.close('d.js').path, 'e.js');
  expectEqual('close another: the current stays', tabs.close('b.js').path, 'e.js');
  expectEqual('close the last in the row: the one before', (tabs.open('g.js'), tabs.close('g.js').path), 'f.js');
  expectEqual('close a closed tab', tabs.close('zzz.js').path, 'f.js');
  ['c.js', 'e.js', 'f.js'].forEach((path) => tabs.close(path));
  expectEqual('no tab left', [tabs.current(), tabs.list().length], [null, 0]);
  expectEqual('max 6', F.MAX_TABS, 6);
}

// 6. The stepper: references with a line, in line order; it wraps; a reference without a line
// is not a stop.
{
  const refs = [{ start: 40, end: 40 }, { start: null, end: null }, { start: 10, end: 12 }, { start: 25, end: 25 }];
  expectEqual('step order', F.stepOrder(refs), [2, 3, 0]);
  expectEqual('next', F.step(refs, 2, 1), 3);
  expectEqual('next wraps', F.step(refs, 0, 1), 2);
  expectEqual('previous wraps', F.step(refs, 2, -1), 0);
  expectEqual('next from no line', F.step(refs, 1, 1), 2);
  expectEqual('previous from no line', F.step(refs, 1, -1), 0);
  expectEqual('label', F.stepLabel(refs, 3), '2 / 3');
  expectEqual('label without a line', F.stepLabel(refs, 1), '3');
  expectEqual('no line at all', [F.step([{ start: null }], 0, 1), F.stepLabel([{ start: null }], 0)], [0, '']);
  expectEqual('same line: document order', F.stepOrder([{ start: 5, end: 5 }, { start: 5, end: 5 }]), [0, 1]);
}

// 7. Languages: from the extension, only the languages that code.js registers.
const registered = (read(assets + '/code.js').match(/^const languages = \{([^}]+)\}/m) || [])[1].split(',')
  .map((name) => name.trim()).filter(Boolean);
for (const [path, want] of [['a/b.py', 'python'], ['x.JS', 'javascript'], ['x.mjs', 'javascript'], ['x.ts', 'typescript'],
  ['x.md', 'markdown'], ['x.sh', 'bash'], ['x.json', 'json'], ['x.html', 'xml'], ['x.yml', 'yaml'], ['x.toml', 'ini'],
  ['x.css', 'css'], ['x.sql', 'sql'], ['x.cs', 'csharp'], ['x.diff', 'diff'], ['Makefile', 'plaintext'], ['.env', 'plaintext'],
  ['x.rs', 'plaintext'], ['dir.py/file', 'plaintext']]) {
  expectEqual('language ' + path, F.language(path), want);
}
for (const ext of ['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'py', 'css', 'md', 'markdown', 'sh', 'bash', 'zsh',
  'json', 'html', 'htm', 'xml', 'svg', 'yml', 'yaml', 'sql', 'ini', 'cfg', 'toml', 'cs', 'diff', 'patch']) {
  const name = F.language('f.' + ext);
  if (!registered.includes(name)) fail('language ' + name + ' for .' + ext + ' is not registered in code.js');
}

// 8. Highlighted HTML splits into whole lines: a span open at a line end closes and opens again.
expectEqual('split', F.splitHtml('<span class="a">x\ny</span>\nz'), ['<span class="a">x</span>', '<span class="a">y</span>', 'z']);
expectEqual('split nested', F.splitHtml('<span class="a">1<span class="b">2\n3</span>4</span>'),
  ['<span class="a">1<span class="b">2</span></span>', '<span class="a"><span class="b">3</span>4</span>']);
expectEqual('split empty lines', F.splitHtml('a\n\nb'), ['a', '', 'b']);

// Without a highlighter, or for plain text, the text is escaped; one final newline ends the file.
expectEqual('plain lines', F.highlightLines('<b>&\r\nx\n', 'plaintext', null), ['&lt;b&gt;&amp;', 'x']);
expectEqual('no highlighter', F.highlightLines('a<b\n', 'python', null), ['a&lt;b']);
const fakeHljs = {
  getLanguage: (name) => (name === 'python' ? {} : undefined),
  highlight: (text) => ({ value: '<span class="hljs-string">' + text.replace(/</g, '&lt;') + '</span>' }),
};
expectEqual('highlighted lines', F.highlightLines('"a\nb<"\n', 'python', fakeHljs),
  ['<span class="hljs-string">"a</span>', '<span class="hljs-string">b&lt;"</span>']);
expectEqual('unknown language is escaped', F.highlightLines('<x>', 'rust', fakeHljs), ['&lt;x&gt;']);
expectEqual('empty file', F.highlightLines('', 'plaintext', null), ['']);

if (failures) {
  print(failures + ' failure(s)');
  exit(1);
}
print('files-check: all passed');
