/* Review page: the document logic. It needs no DOM, so tests/render-check.js runs it headless. */
(function (root) {
  'use strict';

  function esc(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Allowed link targets: http(s), mailto, an anchor, or a relative path. Nothing else.
  function safeHref(href) {
    return /^(?:https?:|mailto:|#|[^:]*$)/i.test(String(href).trim());
  }

  // The start tag of a block with its source line, from sourceLines(). No line, no change.
  function withLine(html, tag, line) {
    return line ? html.replace(new RegExp('^<' + tag + '>'), '<' + tag + ' data-line="' + line + '">') : html;
  }

  // The renderer never passes raw HTML from the file to the page.
  function configure(marked) {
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
  function splitDocument(marked, markdown) {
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

  function sourceLines(marked, markdown, tokens) {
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

  // The text of an anchor in the reply: one line, at most 200 characters and "…".
  function anchorText(text) {
    const chars = Array.from(String(text).replace(/\s+/g, ' ').trim());
    return chars.length > 200 ? chars.slice(0, 200).join('') + '\u2026' : chars.join('');
  }

  function renderTokens(marked, tokens, links) {
    const list = tokens.slice();
    list.links = links || Object.create(null);
    return marked.parser(list);
  }

  function firstH1(marked, markdown) {
    const token = marked.lexer(markdown).find((t) => t.type === 'heading' && t.depth === 1);
    return token ? token.text.trim() : null;
  }

  /* ----- Document semantics: plans, review packets, and any other Markdown ----- */

  const KINDS = [
    { kind: 'plan', label: 'Plan', tone: 'accent', pattern: /^plan\s*:\s*/i },
    { kind: 'packet', label: 'Review packet', tone: 'info', pattern: /^review packet\s*:\s*/i },
  ];

  // The kind of document, from its first "# " heading.
  function docKind(h1) {
    for (const entry of KINDS) {
      if (h1 && entry.pattern.test(h1)) {
        return { kind: entry.kind, label: entry.label, tone: entry.tone, title: h1.replace(entry.pattern, '').trim() || h1 };
      }
    }
    return { kind: 'generic', label: 'Document', tone: 'neutral', title: h1 || null };
  }

  const META_ITEM = /^([A-Za-z][\w ()/'.-]{0,38}?):\s+([^]+)$/;

  // The intro without its "# " heading. When the first block after the heading is a list of
  // "Key: value" items, it becomes the metadata. Unknown keys stay, in their order.
  function readIntro(intro) {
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

  function capital(text) {
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }

  const STATUS_TONES = [
    [/^(approved|accepted|done|merged|complete|completed|shipped|passed)\b/i, 'success'],
    [/^(draft|proposed|pending|waiting|open|in review|planned)\b/i, 'warning'],
    [/^(rejected|blocked|failed|abandoned|cancelled|canceled)\b/i, 'danger'],
    [/^(implemented|reviewed|in progress)\b/i, 'info'],
  ];

  // A status value such as "approved 2026-11-13 at bd88183": a pill and the rest of the text.
  function statusTone(text) {
    const value = String(text).trim();
    for (const [pattern, tone] of STATUS_TONES) {
      const match = value.match(pattern);
      if (match) return { tone, label: capital(match[1]), rest: value.slice(match[0].length).trim() };
    }
    const word = value.split(/[\s,;:]/)[0];
    return { tone: 'neutral', label: capital(word), rest: value.slice(word.length).trim() };
  }

  const RESULT_TONES = [
    [/^(passed|pass|ok|done|succeeded|yes)\b/i, 'success', 'Passed'],
    [/^(failed|fail|failing|error|broken)\b/i, 'danger', 'Failed'],
    [/^(not run|not tested|skipped|skip|n\/a)(?=$|[\s:;,.(])/i, 'neutral', null],
    [/^(pending|after merge|to do|todo|waiting|blocked|partial|partly|manual)\b/i, 'warning', null],
  ];

  // A cell of a Result column: its tone, a short label, and the length of the matched words.
  function resultTone(text) {
    const value = String(text).trim();
    for (const [pattern, tone, label] of RESULT_TONES) {
      const match = value.match(pattern);
      if (match) return { tone, label: label || capital(match[1]), length: match[0].length };
    }
    return null;
  }

  function resultColumn(headers) {
    return headers.findIndex((text) => /^(result|results|outcome)$/i.test(String(text).trim()));
  }

  const CHIP_TONES = {
    planned: 'success',
    'not in plan': 'warning',
    'in branch': 'info',
    proposed: 'accent',
    approved: 'success',
    accepted: 'success',
    rejected: 'danger',
  };

  // The tone of a code span that opens a list item, such as `planned`, or null.
  function chipTone(text) {
    return Object.prototype.hasOwnProperty.call(CHIP_TONES, text) ? CHIP_TONES[text] : null;
  }

  const TIER_TONES = { A: 'danger', B: 'warning', C: 'success' };
  const TIER_LEAD = /^\s*(?:tier\s+)?\**([ABC])\**(?=$|[\s:.,(\u2013\u2014-])/i;
  const TIER_LABEL = /^\s*(?:tier\s+)?\**[ABC]\**\s*[:.\u2013\u2014-]\s*/i;

  // The risk tier from the first paragraph of a "Risk tier" section, for example "B: no contract"
  // or "A by the rule: ...". The text drops a bare "B:" label and keeps any other wording.
  function riskTier(tokens) {
    const paragraph = tokens.find((t) => t.type === 'paragraph');
    const match = paragraph && paragraph.text.match(TIER_LEAD);
    if (!match) return null;
    const tier = match[1].toUpperCase();
    return { tier, tone: TIER_TONES[tier], paragraph, text: paragraph.text.replace(TIER_LABEL, '') };
  }

  const ROLES = [
    [/^verification\b/i, 'verification'],
    [/^risk tier\b/i, 'risk'],
    [/^review focus\b/i, 'focus'],
    [/^plan deviations\b/i, 'deviations'],
    [/^precedents\b/i, 'precedents'],
    [/^contract updates\b/i, 'contract'],
    [/^revisions\b/i, 'revisions'],
  ];

  function sectionRole(heading) {
    const plain = String(heading).replace(/[`*_]/g, '').trim();
    const found = ROLES.find(([pattern]) => pattern.test(plain));
    return found ? found[1] : null;
  }

  const LANE_TONES = [
    [/read every line/i, 'danger'],
    [/precedent/i, 'accent'],
    [/interface/i, 'info'],
    [/test/i, 'success'],
    [/spot/i, 'warning'],
    [/skip/i, 'neutral'],
  ];

  function listItems(tokens) {
    const items = [];
    for (const token of tokens) if (token.type === 'list') items.push(...token.items);
    return items;
  }

  function countItems(tokens) {
    return listItems(tokens).filter((item) => !/^\s*none\b/i.test(item.text)).length;
  }

  // Split the "Review focus" section at its "### " headings. Each group becomes a lane.
  function splitLanes(tokens) {
    const intro = [];
    const lanes = [];
    let current = null;
    for (const token of tokens) {
      if (token.type === 'heading' && token.depth === 3) {
        current = { heading: token.text.trim(), tokens: [] };
        lanes.push(current);
      } else {
        (current ? current.tokens : intro).push(token);
      }
    }
    for (const lane of lanes) {
      lane.count = countItems(lane.tokens);
      const found = LANE_TONES.find(([pattern]) => pattern.test(lane.heading));
      lane.tone = found ? found[1] : 'accent';
    }
    return { intro, lanes };
  }

  function tableResults(tokens) {
    const counts = { total: 0, success: 0, danger: 0, warning: 0, neutral: 0, other: 0 };
    for (const token of tokens) {
      if (token.type !== 'table') continue;
      const column = resultColumn(token.header.map((cell) => cell.text));
      if (column < 0) continue;
      for (const row of token.rows) {
        const cell = row[column];
        if (!cell) continue;
        const tone = resultTone(cell.text);
        counts.total += 1;
        counts[tone ? tone.tone : 'other'] += 1;
      }
    }
    return counts;
  }

  // Facts for the header card. Each is { value, label, tone }. Only facts that the file has.
  function documentFacts(sections) {
    const facts = [];
    for (const section of sections) {
      const role = sectionRole(section.heading);
      if (role === 'verification') {
        const results = tableResults(section.tokens);
        if (results.total) {
          facts.push({ value: results.success + '/' + results.total, label: 'checks passed', tone: results.success === results.total ? 'success' : 'warning' });
          if (results.danger) facts.push({ value: String(results.danger), label: 'failed', tone: 'danger' });
        } else {
          const rows = section.tokens.filter((t) => t.type === 'table').reduce((sum, t) => sum + t.rows.length, 0);
          if (rows) facts.push({ value: String(rows), label: 'acceptance checks', tone: 'accent' });
        }
      } else if (role === 'deviations') {
        const count = countItems(section.tokens);
        facts.push({ value: String(count), label: count === 1 ? 'plan deviation' : 'plan deviations', tone: count ? 'warning' : 'success' });
      } else if (role === 'precedents') {
        const items = listItems(section.tokens);
        const outside = items.filter((item) => /^`not in plan`/.test(item.text.trim())).length;
        if (items.length) facts.push({ value: String(items.length), label: 'precedents', tone: 'accent' });
        if (outside) facts.push({ value: String(outside), label: 'not in plan', tone: 'warning' });
      } else if (role === 'contract') {
        const proposed = listItems(section.tokens).filter((item) => /^`proposed`/.test(item.text.trim())).length;
        if (proposed) facts.push({ value: String(proposed), label: 'proposed contract updates', tone: 'accent' });
      } else if (role === 'revisions') {
        const headings = section.tokens.filter((t) => t.type === 'heading' && t.depth === 3).length;
        const numbered = listItems(section.tokens).filter((item) => /^R\d+\b/.test(item.text.trim())).length;
        const count = headings + numbered;
        if (count) facts.push({ value: String(count), label: count === 1 ? 'revision' : 'revisions', tone: 'info' });
      }
    }
    return facts;
  }

  // A "Warning:" field holds a real warning unless it says none, for example "None. The tree is clean."
  function isRealWarning(value) {
    return !/^\s*(?:none|no warnings?|nothing|n\/a|-)(?=$|[\s.,;:(])/i.test(String(value));
  }

  function readingMinutes(markdown) {
    const words = String(markdown).split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.round(words / 230));
  }

  root.ReviewLogic = {
    esc, safeHref, configure, splitDocument, renderTokens, firstH1, docKind, readIntro,
    statusTone, resultTone, resultColumn, chipTone, riskTier, sectionRole, splitLanes,
    countItems, documentFacts, readingMinutes, isRealWarning, sourceLines, anchorText,
  };
})(typeof window !== 'undefined' ? window : globalThis);
