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
  // `raw` text of each token in the source, from the position of its parent. A nested token has
  // less indentation in its `raw` text than in the source, so the search falls back to the first
  // line of `raw`. Each list item token gets `line`, and each table token gets the line of its
  // header row: body row k is on line + 2 + k, because a GFM table row is one line. Returns
  // [{ kind: 'item' | 'row', line, token }], where token is the list item or the row of cells.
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
    const find = (raw, from) => {
      if (!raw) return null;
      const at = source.indexOf(raw, from);
      if (at >= 0) return { at, end: at + raw.length };
      const first = raw.split('\n')[0].trim();
      const near = first ? source.indexOf(first, from) : -1;
      return near >= 0 ? { at: near, end: near + first.length } : null;
    };
    const entries = [];
    const walk = (list, from) => {
      let cursor = from;
      for (const token of list) {
        const found = find(token.raw, cursor);
        if (!found) continue;
        if (token.type === 'list') {
          let next = found.at;
          for (const item of token.items) {
            const place = find(item.raw, next);
            if (!place) continue;
            item.line = lineOf(place.at);
            entries.push({ kind: 'item', line: item.line, token: item });
            walk(item.tokens || [], place.at);
            next = place.end;
          }
        } else if (token.type === 'table') {
          token.line = lineOf(found.at);
          token.rows.forEach((row, k) => entries.push({ kind: 'row', line: token.line + 2 + k, token: row }));
        } else if (token.type === 'blockquote') {
          walk(token.tokens || [], found.at);
        }
        cursor = found.end;
      }
    };
    walk(tokens || marked.lexer(source), 0);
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
        const count = section.tokens.filter((t) => t.type === 'heading' && t.depth === 3).length;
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
    button.setAttribute('aria-controls', id + '-note');
    const label = el('span', 'cbtn-label', 'Comment');
    button.append(icon('comment'), label);
    button.setAttribute('aria-label', 'Comment on ' + name);
    head.append(el('span', 'section-num', String(index + 1).padStart(2, '0')), title, button);
    const body = sectionBody(data);
    const sentinel = el('span', 'sentinel');
    main.append(head, body, sentinel);

    const note = el('aside', 'note');
    note.id = id + '-note';
    note.hidden = true;
    const noteHead = el('div', 'note-head');
    noteHead.append(icon('comment'), el('span', '', 'Your comment'), el('span', 'note-where', '· ' + name),
      el('span', 'note-edit', 'Edit'));
    const area = el('textarea', 'field note-field');
    area.id = id + '-comment';
    area.rows = 3;
    area.placeholder = 'What should change in this section?';
    area.setAttribute('aria-label', 'Comment on ' + name);
    const text = el('p', 'note-text');
    const actions = el('div', 'note-actions');
    const hint = el('span', 'note-hint', 'Ctrl+Enter to save');
    const remove = el('button', 'btn btn-sm btn-ghost', 'Remove');
    remove.type = 'button';
    const done = el('button', 'btn btn-sm btn-primary', 'Done');
    done.type = 'button';
    actions.append(hint, remove, done);
    const noteBody = el('div', 'note-body');
    noteBody.append(area, text, actions);
    note.append(noteHead, noteBody);
    section.append(main, note);

    const link = el('a', 'ol-link');
    link.href = '#' + id;
    const mark = el('span', 'ol-mark');
    mark.append(icon('check'));
    const count = el('span', 'ol-count');
    count.hidden = true;
    count.append(icon('comment'), document.createTextNode('1'));
    link.append(mark, el('span', 'ol-name', name), count);
    const item = el('li');
    item.append(link);

    const box = { heading: data.heading, name, area, section, button, label, note, text, link, count, sentinel, read: false };
    button.addEventListener('click', () => openNote(box));
    done.addEventListener('click', () => closeNote(box));
    remove.addEventListener('click', () => { area.value = ''; closeNote(box); });
    note.addEventListener('click', (event) => {
      if (!note.classList.contains('editing') && !sent && event.target.tagName !== 'BUTTON') openNote(box);
    });
    area.addEventListener('input', refresh);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        closeNote(box);
        button.focus();
      }
    });
    boxes.push(box);
    decorate(body);
    return { section, item };
  }

  function openNote(box) {
    if (sent) return;
    box.note.hidden = false;
    box.note.classList.add('editing');
    box.button.setAttribute('aria-expanded', 'true');
    box.area.focus({ preventScroll: true });
    box.note.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  function closeNote(box) {
    const value = box.area.value.trim();
    box.note.classList.remove('editing');
    box.button.setAttribute('aria-expanded', 'false');
    box.text.textContent = value;
    box.note.hidden = !value;
    refresh();
  }

  /* ----- Counts, progress, and the action bar ----- */

  function commentCount() {
    const filled = boxes.filter((box) => box.area.value.trim()).length;
    return filled + ($('general').value.trim() ? 1 : 0);
  }

  function refresh() {
    const total = commentCount();
    $('count-text').textContent = total + (total === 1 ? ' comment' : ' comments');
    $('count').classList.toggle('has', total > 0);
    $('changes').disabled = sent || total === 0;
    $('approve').disabled = sent;
    boxes.forEach((box) => {
      const filled = box.area.value.trim().length > 0;
      box.section.classList.toggle('has-comment', filled);
      box.button.classList.toggle('has', filled);
      box.label.textContent = filled ? 'Edit comment' : 'Comment';
      box.count.hidden = !filled;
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
    boxes.forEach((box) => {
      box.area.readOnly = true;
      if (box.note.classList.contains('editing')) closeNote(box);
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
    $('bar-msg').hidden = true;
    $('approve').disabled = true;
    $('changes').disabled = true;
    const body = {
      decision,
      sections: boxes
        .filter((box) => box.area.value.trim())
        .map((box) => ({ heading: box.heading, comment: box.area.value })),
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
      showError(error.message + ' Your comments stay on this page.');
      refresh();
    }
  }

  /* ----- Start ----- */

  async function boot() {
    setupChrome();
    const response = await fetch('doc');
    if (!response.ok) throw new Error('The server cannot read the file (' + response.status + ').');
    const doc = await response.json();
    shownVersion = doc.version;
    const parts = logic.splitDocument(marked, doc.markdown);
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
