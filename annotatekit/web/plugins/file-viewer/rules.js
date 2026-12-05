/* Review page: the rules of the file viewer. It needs no DOM, so tests/files-check.js runs it
   headless. It uses ReviewLogic (logic.js) to escape text. viewer.js is the view. The layers are
   in review-page/DESIGN.md. */
(function (root) {
  'use strict';

  const AROUND = 3; // lines shown around the target in the hover card
  const MAX_SHOWN = 10; // most lines of a range, or of a file without a line, in the hover card
  const MAX_TABS = 6;

  // File extensions and the highlight.js languages that code.js registers.
  const LANGUAGES = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
    py: 'python', css: 'css', md: 'markdown', markdown: 'markdown',
    sh: 'bash', bash: 'bash', zsh: 'bash', json: 'json',
    html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml',
    yml: 'yaml', yaml: 'yaml', sql: 'sql', ini: 'ini', cfg: 'ini', toml: 'ini',
    cs: 'csharp', diff: 'diff', patch: 'diff',
  };

  // A reference: a path, then an optional `:N` or `:N-M`. A path has no space, colon, or backtick.
  const REFERENCE = /^([^\s:`]+)(?::([1-9]\d{0,6})(?:-([1-9]\d{0,6}))?)?$/;

  // A path in its directory part, with the final slash, and its file name.
  function splitPath(path) {
    const slash = path.lastIndexOf('/');
    return { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
  }

  // The tracked files of one review. `parse(text)` turns the text of a code span into
  // { path, start, end }, or null when it names no tracked file. `start` and `end` are null for a
  // reference without a line. A name with a slash must be a tracked path. A name without a slash
  // is a short name: it matches only when exactly one tracked file has that name, also when one
  // of them is at the top level.
  function create(tracked) {
    const paths = new Set(tracked);
    const byName = new Map();
    tracked.forEach((path) => {
      const { name } = splitPath(path);
      byName.set(name, byName.has(name) ? null : path);
    });

    function resolve(name) {
      if (name.includes('/')) return paths.has(name) ? name : null;
      return byName.get(name) || null;
    }

    function parse(text) {
      const match = String(text).trim().match(REFERENCE);
      if (!match) return null;
      const path = resolve(match[1]);
      if (!path) return null;
      const start = match[2] ? Number(match[2]) : null;
      const end = match[3] ? Number(match[3]) : start;
      if (start !== null && end < start) return null;
      return { path, start, end };
    }

    return { has: (path) => paths.has(path), parse };
  }

  // The lines of the hover card for a file of `total` lines. A target line shows with AROUND lines
  // on each side. A range shows at most MAX_SHOWN lines, then a gap names the rest. A reference
  // without a line shows the first MAX_SHOWN lines. `hit` is the highlighted part, or null.
  function cardLines(total, ref) {
    if (total < 1) return { from: 1, to: 0, hit: null, gap: null };
    if (!ref.start) {
      const to = Math.min(total, MAX_SHOWN);
      return { from: 1, to, hit: null, gap: to < total ? '⋯ ' + (total - to) + ' more lines' : null };
    }
    const start = Math.min(ref.start, total);
    const end = Math.min(ref.end, total);
    const shownEnd = Math.min(end, start + MAX_SHOWN - 1);
    const from = Math.max(1, start - AROUND);
    if (shownEnd < end) {
      return { from, to: shownEnd, hit: { start, end: shownEnd }, gap: '⋯ ' + (end - shownEnd) + ' more lines in the range' };
    }
    return { from, to: Math.min(total, end + AROUND), hit: { start, end }, gap: null };
  }

  // The open files of the panel, at most MAX_TABS. A tab is { path, scroll }: `scroll` is its
  // scroll position, or null before the first save. The view may add its own fields to a tab
  // (viewer.js adds `refs`, `cur`, and `data`); this model reads only `path` and `scroll`.
  // Opening one more tab drops the oldest tab other than the current one.
  function createTabs() {
    const tabs = [];
    let current = null;

    function open(path) {
      let tab = tabs.find((t) => t.path === path);
      if (!tab) {
        tab = { path, scroll: null };
        tabs.push(tab);
        if (tabs.length > MAX_TABS) tabs.splice(tabs.findIndex((t) => t !== tab), 1);
      }
      current = tab;
      return tab;
    }

    // Close a tab. Return the tab that is current after it, or null when none is left.
    function close(path) {
      const index = tabs.findIndex((t) => t.path === path);
      if (index < 0) return current;
      const [gone] = tabs.splice(index, 1);
      if (gone === current) current = tabs[Math.min(index, tabs.length - 1)] || null;
      return current;
    }

    function save(scroll) {
      if (current) current.scroll = scroll;
    }

    return {
      open, close, save,
      current: () => current,
      list: () => tabs.slice(),
      clear() { tabs.length = 0; current = null; },
    };
  }

  // The reference stepper over the references to one file that have a line, in line order.
  // `refs` are { start, end } in document order; `index` is the current one in `refs`, or -1.
  // `stepOrder(refs)` gives the indexes of the stepper; `step` gives the next index in `refs`.
  function stepOrder(refs) {
    return refs.map((ref, index) => index).filter((index) => refs[index].start)
      .sort((a, b) => refs[a].start - refs[b].start || refs[a].end - refs[b].end || a - b);
  }

  function step(refs, index, delta) {
    const order = stepOrder(refs);
    if (!order.length) return index;
    const at = order.indexOf(index);
    if (at < 0) return delta > 0 ? order[0] : order[order.length - 1];
    return order[(at + delta + order.length) % order.length];
  }

  // The stepper label: "2 / 3", or "3" when the current reference has no line.
  function stepLabel(refs, index) {
    const order = stepOrder(refs);
    if (!order.length) return '';
    const at = order.indexOf(index);
    return (at >= 0 ? (at + 1) + ' / ' : '') + order.length;
  }

  function language(path) {
    const { name } = splitPath(path);
    const dot = name.lastIndexOf('.');
    return (dot > 0 && LANGUAGES[name.slice(dot + 1).toLowerCase()]) || 'plaintext';
  }

  // Split highlighted HTML into lines. A span that is open at a line end closes there and opens
  // again on the next line, so each line is whole HTML.
  function splitHtml(html) {
    const out = [];
    const stack = [];
    let line = '';
    const parts = /(<span[^>]*>)|(<\/span>)|([^<]+)/g;
    let match;
    while ((match = parts.exec(html))) {
      if (match[1]) {
        stack.push(match[1]);
        line += match[1];
      } else if (match[2]) {
        stack.pop();
        line += match[2];
      } else {
        match[3].split('\n').forEach((piece, i) => {
          if (i > 0) {
            out.push(line + '</span>'.repeat(stack.length));
            line = stack.join('');
          }
          line += piece;
        });
      }
    }
    out.push(line);
    return out;
  }

  // The lines of a file as HTML, with syntax colors when `hljs` has the language. The view puts
  // each line into the page with innerHTML: the text is escaped here or by highlight.js.
  function highlightLines(text, lang, hljs) {
    const source = String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '');
    if (hljs && lang !== 'plaintext' && hljs.getLanguage(lang)) {
      return splitHtml(hljs.highlight(source, { language: lang, ignoreIllegals: true }).value);
    }
    return root.ReviewLogic.esc(source).split('\n');
  }

  root.ReviewFiles = {
    create, splitPath, cardLines, createTabs, step, stepOrder, stepLabel, language, splitHtml,
    highlightLines, MAX_TABS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
