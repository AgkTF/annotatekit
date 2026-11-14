// Headless check of the page logic under gjs (SpiderMonkey, no DOM).
// Usage: gjs review-page/tests/render-check.js <assets dir> <markdown file>...
// It loads marked and page.js, splits each file, renders each part, and checks the result.
// It cannot check CSS, layout, or the DOM code of page.js.
imports.gi.versions.GLib = '2.0';
const { GLib } = imports.gi;
const ARGS = ARGV;
const assets = ARGS[0];
const files = ARGS.slice(1);
const decoder = new TextDecoder('utf-8');
const read = (path) => decoder.decode(GLib.file_get_contents(path)[1]);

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
    print((ok ? 'ok   ' : 'BAD  ') + path.split('/').slice(-3).join('/') + '  sections=' + got.length + ' tables=' + rendered + ' code=' + pres);
  } catch (error) {
    fail(path + ': ' + error + '\n' + error.stack);
  }
}
print(failures ? failures + ' failure(s)' : 'all checks passed');
imports.system.exit(failures ? 1 : 0);
