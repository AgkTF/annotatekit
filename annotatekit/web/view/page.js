/* Review page: the view. It builds the page and calls ReviewLogic (logic.js) for the document
   and ReviewComments (comments.js) for each rule of the comments and the reply. */
(function (root) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const logic = root.ReviewLogic;
  const marked = logic.configure(root.marked);
  const boxes = [];
  let links = {};
  let laneSeq = 0;
  let model = null; // the comment model; boot() makes it when the document arrives

  function isSent() {
    return model !== null && model.state().sent;
  }

  // A host layout (layout.js, loaded before this file) through the optional hooks of
  // root.ReviewLayout: place, open, close, remove, refresh, sent, and ready. Without them the page
  // keeps its own layout. Only place and open act on the return value: true replaces the page's
  // own step. A hook that throws is logged, and the page goes on with its own step.
  function layout(name, ...args) {
    const hooks = root.ReviewLayout;
    if (!hooks || typeof hooks[name] !== 'function') return undefined;
    try {
      return hooks[name](...args);
    } catch (error) {
      console.error('ReviewLayout.' + name + ' failed:', error);
      return undefined;
    }
  }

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
      head.append(el('span', 'code-lang', language));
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
    decorateText(scope);
  }

  // Decoration that changes the text of items and rows. decorateAnchors() runs before it.
  function decorateText(scope) {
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

    const box = { id, index, name, section, body, notes, button, label, link, count, countText, sentinel, read: false };
    button.addEventListener('click', () => {
      const existing = model.list(index).find((comment) => !comment.anchor);
      openNote(existing || addComment(box, null, { opener: button }));
    });
    boxes.push(box);
    decorateCode(body);
    decorateAnchors(box);
    decorateText(body);
    return { section, item };
  }

  /* ----- Comments: one list for each section. A comment has an optional anchor. ----- */

  let commentSeq = 0;
  const KIND_LABELS = {
    quote: 'Quote', item: 'Item', row: 'Row', paragraph: 'Paragraph', code: 'Code', heading: 'Heading', blockquote: 'Blockquote',
  };
  const KIND_NAMES = {
    item: 'the item', row: 'the row', paragraph: 'the paragraph', code: 'the code block', heading: 'the heading', blockquote: 'the blockquote',
  };

  function elementOf(node) {
    return node && (node.nodeType === 1 ? node : node.parentElement);
  }

  // The text of a list item, a paragraph, a heading, or a blockquote, without its nested lists,
  // code blocks, and tables: each of them has its own button. A hard line break becomes a space.
  function blockText(block) {
    const copy = block.cloneNode(true);
    copy.querySelectorAll('ul, ol, .codeblock, pre, table, .abtn').forEach((node) => node.remove());
    copy.querySelectorAll('br').forEach((node) => node.replaceWith(' '));
    return logic.anchorText(copy.textContent);
  }

  // A paragraph, a heading, or a blockquote gets a button only at the top level of a section or a
  // lane. In a list item or a blockquote, the button of the item or the blockquote covers it.
  function isTopLevel(block, box) {
    const parent = block.parentElement;
    return parent === box.body || parent.classList.contains('lane-body');
  }

  function anchorButton(label) {
    const button = el('button', 'abtn');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(icon('comment'));
    return button;
  }

  // Each list item, table row, code block, and top-level paragraph, sub-heading, and blockquote
  // with a source line gets a comment button. This runs after decorateCode(), so a code block
  // has its head, and before decorateText(), so the text of a row is the text of the file, not
  // the decorated result labels.
  function decorateAnchors(box) {
    const targets = [];
    box.body.querySelectorAll('li[data-line]').forEach((item) => {
      targets.push({ kind: 'item', node: item, place: item, text: blockText(item), line: Number(item.dataset.line) });
    });
    box.body.querySelectorAll('p[data-line], h3[data-line], h4[data-line], h5[data-line], h6[data-line], blockquote[data-line]')
      .forEach((block) => {
        if (!isTopLevel(block, box)) return;
        const kind = block.tagName === 'P' ? 'paragraph' : block.tagName === 'BLOCKQUOTE' ? 'blockquote' : 'heading';
        block.classList.add('anchor-block');
        targets.push({ kind, node: block, place: block, text: blockText(block), line: Number(block.dataset.line) });
      });
    box.body.querySelectorAll('.codeblock > pre[data-line]').forEach((pre) => {
      const wrap = pre.parentElement;
      // The block is the target; its range is the code below the head, like the range of an item.
      targets.push({ kind: 'code', node: wrap, contents: pre, place: wrap.querySelector('.code-head'), text: logic.anchorText(pre.textContent), line: Number(pre.dataset.line) });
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
      const button = anchorButton('Comment on ' + KIND_NAMES[target.kind]
        + ' at line ' + target.line + ': ' + target.text.slice(0, 60));
      target.place.append(button);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (isSent()) return;
        const existing = model.list(box.index).find((comment) => comment.view.target === target.node);
        const range = document.createRange();
        range.selectNodeContents(target.contents || target.node);
        openNote(existing || addComment(box, { kind: target.kind, text: target.text, line: target.line },
          { target: target.node, range, opener: button }));
      });
    }
  }

  // The document order of two anchored comments in one section: where each range starts on the
  // page, and the outer range first. The model puts the section comment first.
  function compareRanges(a, b) {
    return a.view.range.compareBoundaryPoints(Range.START_TO_START, b.view.range)
      || b.view.range.compareBoundaryPoints(Range.END_TO_END, a.view.range);
  }

  function noteCard(comment) {
    const view = comment.view;
    const box = view.box;
    const card = el('aside', 'note');
    card.id = comment.anchor ? box.id + '-c' + view.seq : box.id + '-note';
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
    const shown = el('p', 'note-text');
    const actions = el('div', 'note-actions');
    const remove = el('button', 'btn btn-sm btn-ghost', 'Remove');
    remove.type = 'button';
    const done = el('button', 'btn btn-sm btn-primary', 'Done');
    done.type = 'button';
    actions.append(el('span', 'note-hint', 'Ctrl+Enter to save'), remove, done);
    const body = el('div', 'note-body');
    body.append(area, shown, actions);
    card.append(body);
    Object.assign(view, { card, area, shown });

    done.addEventListener('click', () => closeNote(comment, true));
    remove.addEventListener('click', () => {
      area.value = '';
      model.setText(comment, '');
      closeNote(comment, true);
    });
    card.addEventListener('click', (event) => {
      if (!card.classList.contains('editing') && !isSent() && event.target.tagName !== 'BUTTON') openNote(comment);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target === card && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        openNote(comment);
      }
    });
    area.addEventListener('input', () => {
      model.setText(comment, area.value);
      refresh();
    });
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        closeNote(comment, true);
      }
    });
    const hot = (on) => {
      view.hot = on;
      if (view.target) view.target.classList.toggle('is-hot', on);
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
    const view = { box, seq: (commentSeq += 1), target: null, range: null, opener: null, hot: false, ...where };
    const comment = model.add(box.index, anchor, view);
    noteCard(comment);
    const list = model.list(box.index);
    const next = list[list.indexOf(comment) + 1];
    if (!layout('place', comment)) box.notes.insertBefore(view.card, next ? next.view.card : null);
    if (view.target) view.target.classList.add('is-anchored');
    paintHighlights();
    refresh();
    return comment;
  }

  function removeComment(comment) {
    const view = comment.view;
    model.remove(comment);
    view.card.remove();
    layout('remove', comment);
    if (view.target) view.target.classList.remove('is-anchored', 'is-hot');
    if (view.opener) view.opener.classList.remove('has');
    paintHighlights();
  }

  function openNote(comment) {
    if (isSent()) return;
    const view = comment.view;
    view.card.classList.add('editing');
    if (!comment.anchor) view.box.button.setAttribute('aria-expanded', 'true');
    if (layout('open', comment)) return;
    view.area.focus({ preventScroll: true });
    view.card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }

  // Close the editor. A comment with no text is removed. `returnFocus` moves the focus back to
  // the button that opened the comment, or to the card.
  function closeNote(comment, returnFocus) {
    const view = comment.view;
    const value = comment.text.trim();
    view.card.classList.remove('editing');
    if (!comment.anchor) view.box.button.setAttribute('aria-expanded', 'false');
    view.shown.textContent = value;
    layout('close', comment, value);
    const kept = model.filled(comment);
    if (!kept) removeComment(comment);
    refresh();
    if (!returnFocus) return;
    const opener = view.opener && view.opener.isConnected ? view.opener : null;
    if (kept) view.card.focus({ preventScroll: true });
    else (opener || view.box.button).focus({ preventScroll: true });
  }

  // Passage highlights use the CSS Custom Highlight API. It marks text across element borders
  // and does not change the DOM. A browser without it shows no highlight.
  function paintHighlights() {
    if (!(root.CSS && CSS.highlights && typeof Highlight === 'function')) return;
    const quotes = model.list().filter((comment) => comment.anchor && comment.anchor.kind === 'quote');
    CSS.highlights.set('review-quote', new Highlight(...quotes.map((comment) => comment.view.range)));
    CSS.highlights.set('review-quote-hot', new Highlight(...quotes.filter((comment) => comment.view.hot).map((comment) => comment.view.range)));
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
  // A hard line break becomes a space.
  function quoteText(range) {
    const copy = range.cloneContents();
    copy.querySelectorAll(CHROME).forEach((node) => node.remove());
    copy.querySelectorAll(BLOCKS).forEach((node) => node.append('\n'));
    copy.querySelectorAll('br').forEach((node) => node.replaceWith(' '));
    return logic.anchorText(copy.textContent);
  }

  // The 1-based source line where the selected code starts: the line of the first code line,
  // and one more for each line break before the first selected character that is not space.
  // null when the code block has no line.
  function codeLine(pre, range) {
    const first = Number(pre.dataset.codeLine);
    if (!first) return null;
    const before = document.createRange();
    before.setStart(pre, 0);
    before.setEnd(range.startContainer, range.startOffset);
    const lead = range.toString().match(/^\s*/)[0];
    return first + (before.toString() + lead).split('\n').length - 1;
  }

  // The selection, when it is inside one section body, and either outside code blocks or inside
  // one code block. Else null. A selection inside a code block carries its start line.
  function selectionTarget() {
    const selection = root.getSelection && root.getSelection();
    if (isSent() || !selection || !selection.rangeCount || selection.isCollapsed) return null;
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
    let line = null;
    const pre = start.closest('pre');
    if (pre && !pre.contains(end)) {
      // A triple click in code ends the range after the block. Stop it at the end of the code.
      const after = document.createRange();
      after.setStart(pre, pre.childNodes.length);
      after.setEnd(range.endContainer, range.endOffset);
      if (after.toString().trim()) return null;
      range.setEnd(pre, pre.childNodes.length);
      end = pre;
    }
    if (pre) line = codeLine(pre, range);
    else if (start.closest('.codeblock') || end.closest('.codeblock')) return null;
    const text = quoteText(range);
    const box = boxes.find((candidate) => candidate.body === body);
    return text && box ? { box, range, text, line } : null;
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
      const anchor = { kind: 'quote', text: target.text };
      if (target.line) anchor.line = target.line;
      openNote(addComment(target.box, anchor, { range: target.range }));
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

  function refresh() {
    const state = model.state();
    const total = state.count;
    $('count-text').textContent = total + (total === 1 ? ' comment' : ' comments');
    $('count').classList.toggle('has', total > 0);
    $('changes').disabled = !state.changes;
    $('approve').disabled = !state.approve;
    boxes.forEach((box) => {
      const { count, sectionComment } = state.sectionCounts[box.index];
      box.section.classList.toggle('has-comment', count > 0);
      box.button.classList.toggle('has', sectionComment);
      box.label.textContent = sectionComment ? 'Edit comment' : 'Comment';
      box.countText.textContent = String(count);
      box.count.hidden = !count;
      model.list(box.index).forEach((comment) => {
        const opener = comment.view.opener;
        if (opener && opener.classList.contains('abtn')) opener.classList.toggle('has', model.filled(comment));
      });
    });
    layout('refresh');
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
    model.finish();
    hideSelectButton();
    document.body.classList.add('is-sent');
    boxes.forEach((box) => {
      model.list(box.index).forEach((comment) => {
        comment.view.area.readOnly = true;
        if (comment.view.card.classList.contains('editing')) closeNote(comment, false);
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
    const body = model.begin(decision);
    if (!body) return;
    $('bar-msg').hidden = true;
    refresh();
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
      layout('sent', answer);
    } catch (error) {
      model.fail();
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
    const parts = logic.splitDocument(marked, doc.markdown);
    model = root.ReviewComments.create({
      sections: parts.sections.map((data) => data.heading),
      compare: compareRanges,
      version: doc.version,
    });
    model.setGeneral($('general').value);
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
    $('general').addEventListener('input', () => {
      model.setGeneral($('general').value);
      refresh();
    });
    $('general-jump').addEventListener('click', () => {
      $('reply').scrollIntoView({ block: 'center' });
      $('general').focus({ preventScroll: true });
    });
    $('approve').addEventListener('click', () => submit('approve'));
    $('changes').addEventListener('click', () => submit('changes'));
    window.addEventListener('beforeunload', (event) => {
      if (model.state().unsent) event.preventDefault();
    });
    watchSections();
    refresh();
    // The file viewer links code spans that name a tracked file, when it is loaded.
    if (root.ReviewViewer) root.ReviewViewer.attach([$('intro'), ...boxes.map((box) => box.section)]);
    layout('ready', { boxes, doc, model, openNote, closeNote, refresh, submit, isSent });
  }

  boot().catch((error) => {
    $('status').textContent = 'Cannot show the document: ' + error.message;
    $('file-name').textContent = 'Error';
  });
})(typeof window !== 'undefined' ? window : globalThis);
