/* Review page. Part 1: pure logic (also run by tests/render-check.js). Part 2: the browser page. */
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
          const html = marked.Renderer.prototype.listitem.call(this, item);
          return item.line ? html.replace(/^<li>/, '<li data-line="' + item.line + '">') : html;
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

  // The 1-based source line of each list item and table row, in document order. It finds the
  // `raw` text of each token in the source, line by line, from the end of the token before it.
  // A nested token has less indentation in its `raw` text than in the source, so each line is
  // found without its leading and trailing space. Only blank space and quote marks (`>`) can come
  // between two found lines, and a list marker before the first token of an item. When a line is
  // not found, that token, its children, and the tokens after it at the same level get no line:
  // no line is better than a wrong line. Each list item token gets `line`, and each table token
  // gets the line of its header row: body row k is on line + 2 + k, because a GFM table row is
  // one line. Returns [{ kind: 'item' | 'row', line, token }], where token is the list item or
  // the row of cells.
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
        } else if (token.type === 'blockquote') {
          walk(token.tokens || [], found.at, null);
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

  /* ---------- Part 2: the page. Runs only in a browser. ---------- */
  if (typeof document === 'undefined' || !document.getElementById) return;

  const $ = (id) => document.getElementById(id);
  const logic = root.ReviewLogic;
  const marked = logic.configure(root.marked);
  const boxes = [];
  let links = {};
  let shownVersion = null; // the version that this page showed; the submit sends it
  let laneSeq = 0;
  let sent = false;
  let sending = false; // a submit is in flight

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const node = el('span', 'icon-' + name);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function inline(markdown) {
    return marked.parseInline(markdown);
  }

  function plain(inlineMarkdown) {
    const probe = document.createElement('div');
    probe.innerHTML = inline(inlineMarkdown);
    return probe.textContent;
  }

  function pill(tone, label, className) {
    return el('span', 'pill tone-' + tone + (className ? ' ' + className : ''), label);
  }

  /* ----- Decoration of rendered Markdown ----- */

  function highlight(code, language) {
    const hljs = root.hljs;
    if (!hljs || !hljs.getLanguage(language) || hljs.getLanguage(language) === hljs.getLanguage('plaintext')) return;
    code.innerHTML = hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value;
    code.classList.add('hljs');
  }

  function decorateCode(scope) {
    scope.querySelectorAll('pre > code').forEach((code) => {
      const pre = code.parentElement;
      const language = ((code.className.match(/language-([\w+#.-]+)/) || [])[1] || 'text').toLowerCase();
      const wrap = el('div', 'codeblock');
      const head = el('div', 'code-head');
      head.append(el('span', '', language));
      pre.replaceWith(wrap);
      wrap.append(head, pre);
      highlight(code, language);
    });
  }

  function firstElement(node) {
    let child = node.firstChild;
    while (child && child.nodeType === 3 && !child.textContent.trim()) child = child.nextSibling;
    return child && child.nodeType === 1 ? child : null;
  }

  // A code span that opens a list item, such as `planned`, becomes a colored chip.
  function decorateChips(scope) {
    scope.querySelectorAll('li').forEach((item) => {
      let first = firstElement(item);
      if (first && first.tagName === 'P') first = firstElement(first);
      if (!first || first.tagName !== 'CODE') return;
      const tone = logic.chipTone(first.textContent);
      if (tone) first.replaceWith(el('span', 'chip tone-' + tone, first.textContent));
    });
  }

  // Each cell gets its column name, for the card layout of tables on narrow screens.
  function decorateTables(scope) {
    scope.querySelectorAll('table').forEach((table) => {
      const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
      table.closest('.table-wrap').classList.add(headers.length >= 4 ? 'is-wide' : 'is-narrow');
      table.querySelectorAll('tbody tr').forEach((row) => {
        Array.from(row.children).forEach((cell, index) => {
          if (headers[index]) cell.dataset.label = headers[index];
        });
      });
    });
  }

  function decorateResults(scope) {
    scope.querySelectorAll('table').forEach((table) => {
      const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent);
      const column = logic.resultColumn(headers);
      if (column < 0) return;
      table.querySelectorAll('tbody tr').forEach((row) => {
        const cell = row.children[column];
        if (!cell) return;
        cell.classList.add('result-cell');
        const tone = logic.resultTone(cell.textContent);
        if (!tone) return;
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.textContent.trim()) node = walker.nextNode();
        if (node && node.parentElement === cell) {
          const lead = node.textContent.length - node.textContent.trimStart().length;
          node.textContent = node.textContent.slice(lead + tone.length).replace(/^[\s:;,.]+/, '');
        }
        cell.prepend(el('span', 'result tone-' + tone.tone, tone.label));
      });
    });
  }

  function decorate(scope) {
    decorateCode(scope);
    decorateChips(scope);
    decorateResults(scope);
    decorateTables(scope);
  }

  /* ----- Header card ----- */

  function metaRow(field) {
    const row = el('div', 'meta-row');
    const term = el('dt');
    const value = el('dd');
    const key = field.key.toLowerCase();
    if (/^warning/.test(key) && logic.isRealWarning(plain(field.value))) {
      row.classList.add('is-warning');
      term.append(icon('alert'));
    }
    if (/^(branch|base|head)$/.test(key)) row.classList.add('is-mono');
    term.append(document.createTextNode(field.key));
    if (key === 'status') {
      const status = logic.statusTone(plain(field.value));
      value.append(pill(status.tone, status.label));
      if (status.rest) value.append(el('span', 'status-rest', status.rest));
    } else {
      value.innerHTML = inline(field.value);
    }
    row.append(term, value);
    return row;
  }

  function buildMasthead(doc, kind, intro, parts) {
    const card = el('header', 'masthead tone-' + kind.tone);
    const top = el('div', 'mast-top');
    top.append(el('span', 'eyebrow mast-kind', kind.label));
    const badges = el('div', 'mast-badges');
    const status = intro.meta.find((field) => field.key.toLowerCase() === 'status');
    if (status) {
      const tone = logic.statusTone(plain(status.value));
      badges.append(pill(tone.tone, tone.label));
    }
    const riskSection = parts.sections.find((s) => logic.sectionRole(s.heading) === 'risk');
    const tier = riskSection && logic.riskTier(riskSection.tokens);
    if (tier) {
      const badge = pill(tier.tone, '', 'pill-tier');
      const letter = el('b', '', tier.tier);
      badge.append(letter, document.createTextNode('Risk tier ' + tier.tier));
      badges.append(badge);
    }
    top.append(badges);

    const title = el('h1', 'mast-title');
    title.innerHTML = inline(doc.title || kind.title || doc.file_name);

    const sub = el('p', 'mast-sub');
    sub.append(el('span', '', 'v ' + doc.version),
      el('span', '', logic.readingMinutes(doc.markdown) + ' min read'));
    if (parts.sections.length) sub.append(el('span', '', parts.sections.length + ' sections'));
    card.append(top, title, sub);

    const facts = logic.documentFacts(parts.sections);
    if (facts.length) {
      const row = el('div', 'facts');
      for (const fact of facts) {
        const item = el('div', 'fact tone-' + fact.tone);
        item.append(el('span', 'fact-num', fact.value), el('span', 'fact-label', fact.label));
        row.append(item);
      }
      card.append(row);
    }
    if (intro.meta.length) {
      const list = el('dl', 'meta');
      intro.meta.forEach((field) => list.append(metaRow(field)));
      card.append(list);
    }
    decorate(card);
    return card;
  }

  /* ----- Sections ----- */

  function sectionBody(data) {
    const body = el('div', 'prose section-body');
    const role = logic.sectionRole(data.heading);
    if (role === 'focus') {
      const split = logic.splitLanes(data.tokens);
      if (split.lanes.length) {
        body.innerHTML = logic.renderTokens(marked, split.intro, links);
        const summary = el('nav', 'lane-summary');
        summary.setAttribute('aria-label', 'Review focus groups, highest risk first');
        summary.append(el('span', 'eyebrow', 'Highest risk first'));
        const lanes = el('div', 'lanes');
        split.lanes.forEach((lane, rank) => {
          const id = 'lane-' + (laneSeq += 1);
          const empty = lane.count ? '' : ' is-empty';
          const chip = el('a', 'lane-chip tone-' + lane.tone + empty);
          chip.href = '#' + id;
          const chipName = el('span');
          chipName.innerHTML = inline(lane.heading);
          chip.append(el('span', 'lane-rank', String(rank + 1)), chipName, el('b', '', String(lane.count)));
          summary.append(chip);
          const card = el('section', 'lane tone-' + lane.tone + empty);
          card.id = id;
          const head = el('header', 'lane-head');
          const name = el('span', 'lane-name');
          name.innerHTML = inline(lane.heading);
          head.append(el('span', 'lane-rank', String(rank + 1)), name,
            el('span', 'lane-count', lane.count + (lane.count === 1 ? ' item' : ' items')));
          const content = el('div', 'prose lane-body');
          content.innerHTML = logic.renderTokens(marked, lane.tokens, links);
          card.append(head, content);
          lanes.append(card);
        });
        body.append(summary, lanes);
        return body;
      }
    }
    if (role === 'risk') {
      const tier = logic.riskTier(data.tokens);
      if (tier) {
        const callout = el('div', 'tier-callout tone-' + tier.tone);
        const text = el('div', 'prose');
        text.innerHTML = '<p>' + inline(tier.text) + '</p>';
        callout.append(el('span', 'tier-letter', tier.tier), text);
        const rest = el('div');
        rest.innerHTML = logic.renderTokens(marked, data.tokens.filter((t) => t !== tier.paragraph), links);
        body.append(callout, ...rest.childNodes);
        return body;
      }
    }
    body.innerHTML = logic.renderTokens(marked, data.tokens, links);
    return body;
  }

  function buildSection(data, index) {
    const id = 's' + (index + 1);
    const name = plain(data.heading);
    const section = el('section', 'section');
    section.id = id;
    const main = el('div', 'section-main');
    const head = el('header', 'section-head');
    const title = el('h2', 'section-title');
    title.innerHTML = inline(data.heading);
    const button = el('button', 'cbtn');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', id + '-notes');
    const label = el('span', 'cbtn-label', 'Comment');
    button.append(icon('comment'), label);
    button.setAttribute('aria-label', 'Comment on ' + name);
    head.append(el('span', 'section-num', String(index + 1).padStart(2, '0')), title, button);
    const body = sectionBody(data);
    const sentinel = el('span', 'sentinel');
    main.append(head, body, sentinel);
    const notes = el('div', 'notes');
    notes.id = id + '-notes';
    section.append(main, notes);

    const link = el('a', 'ol-link');
    link.href = '#' + id;
    const mark = el('span', 'ol-mark');
    mark.append(icon('check'));
    const count = el('span', 'ol-count');
    count.hidden = true;
    const countText = document.createTextNode('0');
    count.append(icon('comment'), countText);
    link.append(mark, el('span', 'ol-name', name), count);
    const item = el('li');
    item.append(link);

    const box = { id, heading: data.heading, name, section, body, notes, button, label, link, count, countText, sentinel, comments: [], read: false };
    button.addEventListener('click', () => {
      const existing = box.comments.find((comment) => !comment.anchor);
      openNote(existing || addComment(box, null, { opener: button }));
    });
    boxes.push(box);
    decorateAnchors(box);
    decorate(body);
    return { section, item };
  }

  /* ----- Comments: one list for each section. A comment has an optional anchor. ----- */

  let commentSeq = 0;
  const KIND_LABELS = { quote: 'Quote', item: 'Item', row: 'Row' };

  function elementOf(node) {
    return node && (node.nodeType === 1 ? node : node.parentElement);
  }

  // The text of a list item without its nested lists, code, and tables.
  function itemText(item) {
    const copy = item.cloneNode(true);
    copy.querySelectorAll('ul, ol, pre, table, .abtn').forEach((node) => node.remove());
    return logic.anchorText(copy.textContent);
  }

  function anchorButton(label) {
    const button = el('button', 'abtn');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(icon('comment'));
    return button;
  }

  // Each list item and table row with a source line gets a comment button. This runs before
  // decorate(), so the text of a row is the text of the file, not the decorated result labels.
  function decorateAnchors(box) {
    const targets = [];
    box.body.querySelectorAll('li[data-line]').forEach((item) => {
      targets.push({ kind: 'item', node: item, place: item, text: itemText(item), line: Number(item.dataset.line) });
    });
    box.body.querySelectorAll('.table-wrap[data-line]').forEach((wrap) => {
      const start = Number(wrap.dataset.line);
      wrap.querySelectorAll('tbody > tr').forEach((row, k) => {
        const cells = Array.from(row.children);
        if (!cells.length) return;
        row.dataset.line = String(start + 2 + k);
        // A pipe inside a cell is written as \\|, the Markdown form, so it does not look like a cell border.
        const text = logic.anchorText(cells.map((cell) => cell.textContent.trim().replace(/\|/g, '\\|')).join(' | '));
        const place = cells[cells.length - 1];
        place.classList.add('anchor-cell');
        targets.push({ kind: 'row', node: row, place, text, line: start + 2 + k });
      });
    });
    for (const target of targets) {
      if (!target.text) continue;
      const button = anchorButton('Comment on ' + (target.kind === 'item' ? 'the item' : 'the row')
        + ' at line ' + target.line + ': ' + target.text.slice(0, 60));
      target.place.append(button);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (sent) return;
        const existing = box.comments.find((comment) => comment.target === target.node);
        const range = document.createRange();
        range.selectNodeContents(target.node);
        openNote(existing || addComment(box, { kind: target.kind, text: target.text, line: target.line },
          { target: target.node, range, opener: button }));
      });
    }
  }

  // Document order: the section comment first, then the anchored comments in page order.
  function compareComments(a, b) {
    if (!a.anchor || !b.anchor) return (a.anchor ? 1 : 0) - (b.anchor ? 1 : 0);
    return a.range.compareBoundaryPoints(Range.START_TO_START, b.range)
      || b.range.compareBoundaryPoints(Range.END_TO_END, a.range);
  }

  function noteCard(comment) {
    const box = comment.box;
    const card = el('aside', 'note');
    card.id = comment.anchor ? box.id + '-c' + comment.seq : box.id + '-note';
    card.tabIndex = 0;
    const head = el('div', 'note-head');
    head.append(icon('comment'), el('span', '', 'Your comment'), el('span', 'note-where', '· ' + box.name),
      el('span', 'note-edit', 'Edit'));
    card.append(head);
    if (comment.anchor) {
      const anchor = comment.anchor;
      const strip = el('div', 'note-quote kind-' + anchor.kind);
      strip.append(el('span', 'note-anchor', KIND_LABELS[anchor.kind] + (anchor.line ? ' · line ' + anchor.line : '')),
        el('p', 'note-quote-text', anchor.text));
      card.append(strip);
    }
    const area = el('textarea', 'field note-field');
    area.id = card.id + '-text';
    area.rows = 3;
    area.placeholder = comment.anchor ? 'What should change here?' : 'What should change in this section?';
    area.setAttribute('aria-label', comment.anchor
      ? 'Comment on the ' + comment.anchor.kind + ' "' + comment.anchor.text.slice(0, 60) + '"'
      : 'Comment on ' + box.name);
    const text = el('p', 'note-text');
    const actions = el('div', 'note-actions');
    const remove = el('button', 'btn btn-sm btn-ghost', 'Remove');
    remove.type = 'button';
    const done = el('button', 'btn btn-sm btn-primary', 'Done');
    done.type = 'button';
    actions.append(el('span', 'note-hint', 'Ctrl+Enter to save'), remove, done);
    const body = el('div', 'note-body');
    body.append(area, text, actions);
    card.append(body);
    Object.assign(comment, { card, area, text });

    done.addEventListener('click', () => closeNote(comment, true));
    remove.addEventListener('click', () => { area.value = ''; closeNote(comment, true); });
    card.addEventListener('click', (event) => {
      if (!card.classList.contains('editing') && !sent && event.target.tagName !== 'BUTTON') openNote(comment);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target === card && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        openNote(comment);
      }
    });
    area.addEventListener('input', refresh);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        closeNote(comment, true);
      }
    });
    const hot = (on) => {
      comment.hot = on;
      if (comment.target) comment.target.classList.toggle('is-hot', on);
      paintHighlights();
    };
    card.addEventListener('mouseenter', () => hot(true));
    card.addEventListener('mouseleave', () => hot(false));
    card.addEventListener('focusin', () => hot(true));
    card.addEventListener('focusout', (event) => { if (!card.contains(event.relatedTarget)) hot(false); });
    return card;
  }

  // Add an empty comment to a section, with its card at its place in document order.
  function addComment(box, anchor, where) {
    const comment = { box, anchor, seq: (commentSeq += 1), target: null, range: null, opener: null, hot: false, ...where };
    noteCard(comment);
    let index = box.comments.findIndex((other) => compareComments(comment, other) < 0);
    if (index < 0) index = box.comments.length;
    box.notes.insertBefore(comment.card, index < box.comments.length ? box.comments[index].card : null);
    box.comments.splice(index, 0, comment);
    if (comment.target) comment.target.classList.add('is-anchored');
    paintHighlights();
    refresh();
    return comment;
  }

  function removeComment(comment) {
    const box = comment.box;
    box.comments.splice(box.comments.indexOf(comment), 1);
    comment.card.remove();
    if (comment.target) comment.target.classList.remove('is-anchored', 'is-hot');
    if (comment.opener) comment.opener.classList.remove('has');
    paintHighlights();
  }

  function openNote(comment) {
    if (sent) return;
    comment.card.classList.add('editing');
    if (!comment.anchor) comment.box.button.setAttribute('aria-expanded', 'true');
    comment.area.focus({ preventScroll: true });
    comment.card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  // Close the editor. A comment with no text is removed. `returnFocus` moves the focus back to
  // the button that opened the comment, or to the card.
  function closeNote(comment, returnFocus) {
    const value = comment.area.value.trim();
    comment.card.classList.remove('editing');
    if (!comment.anchor) comment.box.button.setAttribute('aria-expanded', 'false');
    comment.text.textContent = value;
    if (!value) removeComment(comment);
    refresh();
    if (!returnFocus) return;
    const opener = comment.opener && comment.opener.isConnected ? comment.opener : null;
    if (value) comment.card.focus({ preventScroll: true });
    else (opener || comment.box.button).focus({ preventScroll: true });
  }

  // Passage highlights use the CSS Custom Highlight API. It marks text across element borders
  // and does not change the DOM. A browser without it shows no highlight.
  function paintHighlights() {
    if (!(root.CSS && CSS.highlights && typeof Highlight === 'function')) return;
    const quotes = boxes.flatMap((box) => box.comments).filter((comment) => comment.anchor && comment.anchor.kind === 'quote');
    CSS.highlights.set('review-quote', new Highlight(...quotes.map((comment) => comment.range)));
    CSS.highlights.set('review-quote-hot', new Highlight(...quotes.filter((comment) => comment.hot).map((comment) => comment.range)));
  }

  /* ----- Comment on a selected passage ----- */

  let selectButton = null;
  let pointerDown = false;
  let selectionFrame = 0;

  // Page elements that show text which is not in the file: the language label of a code block,
  // the lane chips, ranks, and counts, and the result labels that replace the first words of a cell.
  const CHROME = '.code-head, .lane-summary, .lane-rank, .lane-count, .result, .abtn';

  const BLOCKS = 'p, li, div, header, section, pre, blockquote, h3, h4, h5, h6, tr, td, th';

  // The selected text as the file has it, without the page elements in CHROME. Each block ends
  // with a line break: the page builds some blocks, such as lanes, with no space between them.
  function quoteText(range) {
    const copy = range.cloneContents();
    copy.querySelectorAll(CHROME).forEach((node) => node.remove());
    copy.querySelectorAll(BLOCKS).forEach((node) => node.append('\n'));
    return logic.anchorText(copy.textContent);
  }

  // The selection, when it is inside one section body and outside a code block. Else null.
  function selectionTarget() {
    const selection = root.getSelection && root.getSelection();
    if (sent || !selection || !selection.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0).cloneRange();
    const start = elementOf(range.startContainer);
    const body = start && start.closest('.section-body');
    if (!body) return null;
    let end = elementOf(range.endContainer);
    if (!body.contains(end)) {
      // A triple click ends the range at the start of the next block. Stop it at the end of the body.
      const after = document.createRange();
      after.setStart(body, body.childNodes.length);
      after.setEnd(range.endContainer, range.endOffset);
      if (after.toString().trim()) return null;
      range.setEnd(body, body.childNodes.length);
      end = body;
    }
    if (start.closest('.codeblock, pre') || end.closest('.codeblock, pre')) return null;
    const text = quoteText(range);
    const box = boxes.find((candidate) => candidate.body === body);
    return text && box ? { box, range, text } : null;
  }

  function hideSelectButton() {
    if (selectButton) selectButton.hidden = true;
  }

  function placeSelectButton() {
    selectionFrame = 0;
    const target = selectionTarget();
    if (!target) return hideSelectButton();
    const rects = target.range.getClientRects();
    const last = rects.length ? rects[rects.length - 1] : target.range.getBoundingClientRect();
    selectButton.hidden = false;
    const width = selectButton.offsetWidth;
    const left = Math.max(8, Math.min(last.right - width / 2, document.documentElement.clientWidth - width - 8));
    selectButton.style.left = Math.round(left + root.scrollX) + 'px';
    selectButton.style.top = Math.round(last.bottom + root.scrollY + 6) + 'px';
  }

  function scheduleSelectButton() {
    if (!selectionFrame) selectionFrame = root.requestAnimationFrame(placeSelectButton);
  }

  function setupSelection() {
    selectButton = el('button', 'sel-btn');
    selectButton.type = 'button';
    selectButton.hidden = true;
    selectButton.append(icon('comment'), el('span', '', 'Comment'));
    selectButton.setAttribute('aria-label', 'Comment on the selected text');
    document.body.append(selectButton);
    selectButton.addEventListener('mousedown', (event) => event.preventDefault()); // keep the selection
    selectButton.addEventListener('click', () => {
      const target = selectionTarget();
      hideSelectButton();
      if (!target) return;
      root.getSelection().removeAllRanges();
      openNote(addComment(target.box, { kind: 'quote', text: target.text }, { range: target.range }));
    });
    document.addEventListener('pointerdown', (event) => {
      if (selectButton.contains(event.target)) return;
      pointerDown = true;
      hideSelectButton();
    });
    document.addEventListener('pointerup', () => {
      pointerDown = false;
      scheduleSelectButton();
    });
    document.addEventListener('selectionchange', () => {
      if (!pointerDown) scheduleSelectButton();
    });
    root.addEventListener('resize', scheduleSelectButton);
  }

  /* ----- Counts, progress, and the action bar ----- */

  function filled(comment) {
    return comment.area.value.trim().length > 0;
  }

  function commentCount() {
    const count = boxes.reduce((sum, box) => sum + box.comments.filter(filled).length, 0);
    return count + ($('general').value.trim() ? 1 : 0);
  }

  function refresh() {
    const total = commentCount();
    $('count-text').textContent = total + (total === 1 ? ' comment' : ' comments');
    $('count').classList.toggle('has', total > 0);
    $('changes').disabled = sent || sending || total === 0;
    $('approve').disabled = sent || sending;
    boxes.forEach((box) => {
      const count = box.comments.filter(filled).length;
      const sectionComment = box.comments.some((comment) => !comment.anchor && filled(comment));
      box.section.classList.toggle('has-comment', count > 0);
      box.button.classList.toggle('has', sectionComment);
      box.label.textContent = sectionComment ? 'Edit comment' : 'Comment';
      box.countText.textContent = String(count);
      box.count.hidden = !count;
      box.comments.forEach((comment) => {
        if (comment.opener && comment.opener.classList.contains('abtn')) comment.opener.classList.toggle('has', filled(comment));
      });
    });
    const read = boxes.filter((box) => box.read).length;
    if (boxes.length) {
      $('read-label').textContent = read + '/' + boxes.length + ' read';
      $('read-stat').textContent = read + ' of ' + boxes.length + ' sections read';
      $('read-meter').style.width = Math.round((read / boxes.length) * 100) + '%';
    }
  }

  function watchSections() {
    if (!('IntersectionObserver' in window)) return;
    const active = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        boxes.forEach((box) => box.link.classList.toggle('active', box.section === entry.target));
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    const read = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const box = boxes.find((b) => b.sentinel === entry.target);
        if (!box || box.read) return;
        box.read = true;
        box.link.classList.add('read');
        read.unobserve(entry.target);
        refresh();
      });
    });
    boxes.forEach((box) => {
      active.observe(box.section);
      read.observe(box.sentinel);
    });
  }

  /* ----- Theme and the narrow-screen outline ----- */

  const THEMES = [
    { mode: 'auto', icon: 'auto', label: 'Theme: as the system. Select for light.' },
    { mode: 'light', icon: 'sun', label: 'Theme: light. Select for dark.' },
    { mode: 'dark', icon: 'moon', label: 'Theme: dark. Select for the system setting.' },
  ];
  let theme = 0;

  function applyTheme() {
    const current = THEMES[theme];
    if (current.mode === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = current.mode;
    $('theme').replaceChildren(icon(current.icon));
    $('theme').setAttribute('aria-label', current.label);
    $('theme').title = current.label;
  }

  function setupChrome() {
    applyTheme();
    $('theme').addEventListener('click', () => {
      theme = (theme + 1) % THEMES.length;
      applyTheme();
    });
    const toggle = $('outline-toggle');
    const outline = $('outline');
    toggle.replaceChildren(icon('list'));
    const setOpen = (open) => {
      outline.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
    };
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      setOpen(!outline.classList.contains('open'));
    });
    outline.addEventListener('click', (event) => {
      if (event.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', (event) => {
      if (outline.classList.contains('open') && !outline.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setOpen(false);
    });
  }

  /* ----- Submit ----- */

  function showError(message) {
    $('bar-msg').textContent = message;
    $('bar-msg').hidden = false;
  }

  function lockPage() {
    sent = true;
    hideSelectButton();
    document.body.classList.add('is-sent');
    boxes.forEach((box) => {
      box.comments.slice().forEach((comment) => {
        comment.area.readOnly = true;
        if (comment.card.classList.contains('editing')) closeNote(comment, false);
      });
      box.button.disabled = true;
    });
    $('general').readOnly = true;
    $('general-jump').disabled = true;
    refresh();
  }

  function showReceipt(answer) {
    const tone = answer.decision === 'APPROVED' ? 'success' : 'warning';
    const receipt = $('receipt');
    receipt.className = 'receipt tone-' + tone;
    receipt.replaceChildren();
    const title = el('h2');
    title.append(icon('check'), document.createTextNode('Reply sent'));
    receipt.append(title,
      el('p', '', 'Decision: ' + answer.decision + '. Sent to ' + answer.target + '.'),
      el('p', '', 'Version: ' + answer.version + '. You can close this tab.'));
    if (answer.warning) {
      receipt.append(el('p', 'warn', 'The file changed after this page opened. The reply says so.'));
    }
    receipt.hidden = false;
    $('sent').hidden = false;

    const bar = $('actionbar');
    bar.classList.add('done', 'tone-' + tone);
    const message = $('bar-msg');
    message.replaceChildren(icon('check'), document.createTextNode(
      'Reply sent: ' + answer.decision + ', to ' + answer.target + '. You can close this tab.'));
    message.hidden = false;
    message.setAttribute('role', 'status');
  }

  async function submit(decision) {
    if (sent || sending) return;
    sending = true;
    $('bar-msg').hidden = true;
    $('approve').disabled = true;
    $('changes').disabled = true;
    const body = {
      decision,
      // Document order: in each section, the section comment first, then the anchored comments.
      sections: boxes.flatMap((box) => box.comments.filter(filled).map((comment) => {
        const entry = { heading: box.heading, comment: comment.area.value };
        if (comment.anchor) entry.anchor = comment.anchor;
        return entry;
      })),
      general: $('general').value,
      version: shownVersion,
    };
    try {
      const response = await fetch('submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let answer = null;
      try {
        answer = await response.json();
      } catch (parseError) {
        throw new Error('The server answered with status ' + response.status + ' and no JSON.');
      }
      if (!response.ok) throw new Error(answer.error || 'The server refused the reply.');
      lockPage();
      showReceipt(answer);
    } catch (error) {
      sending = false;
      showError(error.message + ' Your comments stay on this page.');
      refresh();
    }
  }

  /* ----- Start ----- */

  async function boot() {
    setupChrome();
    setupSelection();
    const response = await fetch('doc');
    if (!response.ok) throw new Error('The server cannot read the file (' + response.status + ').');
    const doc = await response.json();
    shownVersion = doc.version;
    const parts = logic.splitDocument(marked, doc.markdown);
    logic.sourceLines(marked, doc.markdown, parts.tokens);
    links = parts.links;
    const intro = logic.readIntro(parts.intro);
    const kind = logic.docKind(intro.h1);
    document.title = (doc.title || kind.title || doc.file_name) + ' · review';
    $('file-name').textContent = doc.file_name;
    $('kind-tag').textContent = kind.label;
    $('kind-tag').className = 'kind-tag tone-' + kind.tone;
    $('kind-tag').hidden = false;
    $('version').textContent = 'v ' + doc.version;
    $('target').textContent = doc.target;
    $('reply-version').textContent = doc.version;

    $('masthead').replaceWith(buildMasthead(doc, kind, intro, parts));
    if (intro.rest.length) {
      $('intro').innerHTML = logic.renderTokens(marked, intro.rest, links);
      decorate($('intro'));
    } else {
      $('intro').remove();
    }
    const list = $('outline-list');
    parts.sections.forEach((data, index) => {
      const built = buildSection(data, index);
      $('sections').append(built.section);
      list.append(built.item);
    });
    if (parts.sections.length) {
      const reply = el('li', 'ol-reply');
      const link = el('a', 'ol-link');
      link.href = '#reply';
      const mark = el('span', 'ol-mark');
      link.append(mark, el('span', 'ol-name', 'Your reply'));
      reply.append(link);
      list.append(reply);
      $('outline').hidden = false;
      $('outline-toggle').classList.add('ready');
    } else {
      document.querySelector('.layout').classList.add('no-outline');
      $('general').placeholder = 'This file has no ## sections. Write all comments here.';
    }
    $('status').hidden = true;
    $('reply').hidden = false;
    $('actionbar').hidden = false;
    $('general').addEventListener('input', refresh);
    $('general-jump').addEventListener('click', () => {
      $('reply').scrollIntoView({ block: 'center' });
      $('general').focus({ preventScroll: true });
    });
    $('approve').addEventListener('click', () => submit('approve'));
    $('changes').addEventListener('click', () => submit('changes'));
    window.addEventListener('beforeunload', (event) => {
      if (!sent && commentCount() > 0) event.preventDefault();
    });
    watchSections();
    refresh();
  }

  boot().catch((error) => {
    $('status').textContent = 'Cannot show the document: ' + error.message;
    $('file-name').textContent = 'Error';
  });
})(typeof window !== 'undefined' ? window : globalThis);
