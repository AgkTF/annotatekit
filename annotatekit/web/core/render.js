/* annotatekit core: the Markdown renderer, the sections, the source lines of blocks, and the
   intro fields. It needs no DOM, so tests/render-check.mjs runs it headless. The renderer never
   passes raw HTML from the file to the page. */

// The text with &, <, >, ", and ' escaped for HTML.
export function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Allowed link targets: http(s), mailto, an anchor, or a relative path. Nothing else.
export function safeHref(href) {
  return /^(?:https?:|mailto:|#|[^:]*$)/i.test(String(href).trim());
}

// The start tag of a block with its source line, from sourceLines(). No line, no change.
function withLine(html, tag, line) {
  return line ? html.replace(new RegExp('^<' + tag + '>'), '<' + tag + ' data-line="' + line + '">') : html;
}

// Configure marked, the module namespace of vendor/marked.esm.js, and return it. Raw HTML in the
// file shows as text, an unsafe link as its text, and an image as its alt text.
export function configure(marked) {
  marked.use({
    gfm: true,
    renderer: {
      html(token) {
        return token.block ? '<p class="raw-html">' + esc(token.text.trim()) + '</p>\n' : esc(token.text);
      },
      link(token) {
        const inner = this.parser.parseInline(token.tokens);
        if (!safeHref(token.href)) return inner;
        return '<a href="' + esc(token.href) + '" rel="noreferrer noopener" target="_blank">' + inner + '</a>';
      },
      image(token) {
        return '<span class="img-alt">[image: ' + esc(token.text || token.href) + ']</span>';
      },
      // sourceLines() gives a table its line. The page then finds the line of each body row.
      table(token) {
        const line = token.line ? ' data-line="' + token.line + '"' : '';
        return '<div class="table-wrap"' + line + '>' + marked.Renderer.prototype.table.call(this, token) + '</div>';
      },
      listitem(item) {
        return withLine(marked.Renderer.prototype.listitem.call(this, item), 'li', item.line);
      },
      paragraph(token) {
        return withLine(marked.Renderer.prototype.paragraph.call(this, token), 'p', token.line);
      },
      heading(token) {
        return withLine(marked.Renderer.prototype.heading.call(this, token), 'h' + token.depth, token.line);
      },
      blockquote(token) {
        return withLine(marked.Renderer.prototype.blockquote.call(this, token), 'blockquote', token.line);
      },
      // A code block also gets the line of its first code line, for a quote of selected code.
      code(token) {
        const html = marked.Renderer.prototype.code.call(this, token);
        if (!token.line) return html;
        const first = token.line + (token.codeBlockStyle === 'indented' ? 0 : 1);
        return html.replace(/^<pre>/, '<pre data-line="' + token.line + '" data-code-line="' + first + '">');
      },
    },
  });
  return marked;
}

// Split a document at its top-level "## " headings. Fenced code and nested blocks never split.
export function splitDocument(marked, markdown) {
  const all = marked.lexer(markdown);
  const intro = [];
  const sections = [];
  let current = null;
  for (const token of all) {
    if (token.type === 'heading' && token.depth === 2) {
      current = { heading: token.text.trim(), tokens: [] };
      sections.push(current);
    } else {
      (current ? current.tokens : intro).push(token);
    }
  }
  return { intro, sections, tokens: all, links: all.links || {} };
}

// The 1-based source line of each list item, table row, paragraph, code block, sub-heading
// (`###` to `######`), and blockquote, in document order. It finds the
// `raw` text of each token in the source, line by line, from the end of the token before it.
// A nested token has less indentation in its `raw` text than in the source, so each line is
// found without its leading and trailing space. Only blank space and quote marks (`>`) can come
// between two found lines, and a list marker before the first token of an item. When a line is
// not found, that token, its children, and the tokens after it at the same level get no line:
// no line is better than a wrong line. Each list item token gets `line`, and each table token
// gets the line of its header row: body row k is on line + 2 + k, because a GFM table row is
// one line. Each paragraph, code, heading, and blockquote token gets `line`, the line where it
// starts: for fenced code, the line of the opening fence. Returns [{ kind, line, token }], where
// kind is 'item', 'row', 'paragraph', 'code', 'heading', or 'blockquote', and token is the list
// item, the row of cells, or the block token.
const BLOCKS = new Set(['paragraph', 'code', 'heading', 'blockquote']);
const GAP = /^[\s>]*$/;
const MARKER_GAP = /^[\s>]*(?:[-*+]|\d{1,9}[.)])\s*$/;
const MARKER = /^(?:[-*+]|\d{1,9}[.)])/;

export function sourceLines(marked, markdown, tokens) {
  const source = String(markdown).replace(/\r\n|\r/g, '\n');
  const starts = [0];
  for (let at = source.indexOf('\n'); at >= 0; at = source.indexOf('\n', at + 1)) starts.push(at + 1);
  const lineOf = (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle; else high = middle - 1;
    }
    return low + 1;
  };
  // The place of `raw` from `from`: { at, end }, or null when a line is missing or the text
  // between two lines is more than blank space and quote marks.
  const find = (raw, from, firstGap) => {
    let at = -1;
    let end = from;
    for (const line of String(raw || '').split('\n')) {
      const text = line.trim();
      if (!text) continue;
      const found = source.indexOf(text, end);
      if (found < 0) return null;
      const gap = source.slice(end, found);
      if (!(GAP.test(gap) || (at < 0 && firstGap && firstGap.test(gap)))) return null;
      if (at < 0) at = found;
      end = found + text.length;
    }
    return { at: at < 0 ? from : at, end };
  };
  const entries = [];
  const walk = (list, from, firstGap) => {
    let cursor = from;
    for (const token of list) {
      const found = find(token.raw, cursor, cursor === from ? firstGap : null);
      if (!found) return;
      if (token.type === 'list') {
        let next = found.at;
        for (const item of token.items) {
          const place = find(item.raw, next, null);
          if (!place) break;
          item.line = lineOf(place.at);
          entries.push({ kind: 'item', line: item.line, token: item });
          // The children start after the marker of this item, so that the search for an
          // empty nested item does not find this marker.
          const marker = String(item.raw).trimStart().match(MARKER);
          walk(item.tokens || [], place.at + (marker ? marker[0].length : 0), MARKER_GAP);
          next = place.end;
        }
      } else if (token.type === 'table') {
        token.line = lineOf(found.at);
        token.rows.forEach((row, k) => entries.push({ kind: 'row', line: token.line + 2 + k, token: row }));
      } else if (BLOCKS.has(token.type) && !(token.type === 'heading' && token.depth < 3)) {
        token.line = lineOf(found.at);
        entries.push({ kind: token.type, line: token.line, token });
        if (token.type === 'blockquote') walk(token.tokens || [], found.at, null);
      }
      cursor = found.end;
    }
  };
  walk(tokens || marked.lexer(source), 0, null);
  return entries;
}

// The HTML of a list of tokens, with the link definitions of the whole file.
export function renderTokens(marked, tokens, links) {
  const list = tokens.slice();
  list.links = links || Object.create(null);
  return marked.parser(list);
}

// The text of the first "# " heading, or null.
export function firstH1(marked, markdown) {
  const token = marked.lexer(markdown).find((t) => t.type === 'heading' && t.depth === 1);
  return token ? token.text.trim() : null;
}

const META_ITEM = /^([A-Za-z][\w ()/'.-]{0,38}?):\s+([^]+)$/;

// The intro fields: the "# " heading as `h1`, the metadata, and the rest of the intro. When the
// first block after the heading is a list of "Key: value" items, it becomes the metadata. Unknown
// keys stay, in their order.
export function readIntro(intro) {
  const rest = [];
  let h1 = null;
  let meta = null;
  for (const token of intro) {
    if (!h1 && token.type === 'heading' && token.depth === 1 && rest.every((t) => t.type === 'space')) {
      h1 = token.text.trim();
      continue;
    }
    const first = rest.every((t) => t.type === 'space');
    if (!meta && first && token.type === 'list' && !token.ordered && token.items.length
        && token.items.every((item) => META_ITEM.test(item.text.trim()))) {
      meta = token.items.map((item) => {
        const match = item.text.trim().match(META_ITEM);
        return { key: match[1].trim(), value: match[2].replace(/\s*\n\s*/g, ' ').trim() };
      });
      continue;
    }
    rest.push(token);
  }
  return { h1, meta: meta || [], rest: rest.some((t) => t.type !== 'space') ? rest : [] };
}

// The reading time of the file in minutes, at 230 words a minute, at least 1.
export function readingMinutes(markdown) {
  const words = String(markdown).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}
