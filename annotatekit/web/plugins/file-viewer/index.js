/* Review page: the file viewer, read-only. A code span that names a tracked file becomes a link.
   Pointing at it shows a card with the lines; a click opens the panel beside the document. The
   rules are in files.js (ReviewFiles). page.js calls ReviewViewer.attach() after it builds the
   sections. The server lists the files only when the agent passed --root. */
(function (root) {
  'use strict';

  const files = root.ReviewFiles;
  const SHOW_MS = 350; // pointer or focus on a link before the card shows
  const SWITCH_MS = 60; // from one link to the next while a card shows
  const HIDE_MS = 180; // pointer off the link and the card before the card hides
  const GAP = 32; // between the reading column and the panel
  const NARROW = '(max-width: 56rem)';

  let tracked = null; // ReviewFiles.create() of the tracked files
  const texts = new Map(); // path -> Promise of { lines } or { error }
  const tabs = files.createTabs();
  // The open panel: its element, the scrolled body and the tab it shows, the slide of the page,
  // and the last link that opened it.
  const panelState = { panel: null, body: null, bodyTab: null, shift: 0, last: null };
  let returningFocus = false; // the panel closes and gives the focus back: no card for that focus
  const card = { node: null, link: null, showTimer: 0, hideTimer: 0 };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, label) {
    const node = el('button', className, text);
    node.type = 'button';
    if (label) {
      node.setAttribute('aria-label', label);
      node.title = label;
    }
    return node;
  }

  function pathParts(path) {
    const { dir, name } = files.splitPath(path);
    const node = document.createDocumentFragment();
    node.append(el('span', 'fv-dir', dir), el('span', 'fv-base', name));
    return node;
  }

  function lineLabel(ref) {
    return ref.start === ref.end ? 'line ' + ref.start : 'lines ' + ref.start + '–' + ref.end;
  }

  /* ----- File text ----- */

  // The lines of a file as HTML, from the server once for each page. A refused file gives
  // { error }; a network failure is not kept, so the next try asks again.
  function load(path) {
    if (!texts.has(path)) {
      const promise = fetch('file?path=' + encodeURIComponent(path))
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => (data && typeof data.text === 'string'
          ? { lines: files.highlightLines(data.text, files.language(path), root.hljs) }
          : { error: 'This file cannot be shown. It is not a text file, or it is too large.' }))
        .catch(() => {
          texts.delete(path);
          return { error: 'The server did not answer.' };
        });
      texts.set(path, promise);
    }
    return texts.get(path);
  }

  function codeLine(n, html, hit) {
    const row = el('div', 'fv-line' + (hit ? ' fv-hit' : ''));
    row.dataset.n = String(n);
    const src = el('span', 'fv-src');
    src.innerHTML = html || ' '; // escaped by ReviewFiles.highlightLines
    row.append(el('span', 'fv-num', String(n)), src);
    return row;
  }

  /* ----- Links ----- */

  function linkify(scope) {
    scope.querySelectorAll('code').forEach((code) => {
      if (code.closest('pre, a, button') || code.classList.contains('fv-link')) return;
      const ref = tracked.parse(code.textContent);
      if (!ref) return;
      code.classList.add('fv-link');
      code.fvRef = ref;
      code.tabIndex = 0;
      code.setAttribute('role', 'button');
      code.title = 'Open ' + ref.path + (ref.start ? ' at ' + lineLabel(ref) : '');
      code.addEventListener('click', (event) => {
        event.preventDefault();
        open(code);
      });
      code.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open(code);
        }
      });
      code.addEventListener('pointerenter', () => hoverIn(code));
      code.addEventListener('pointerleave', hoverOut);
      code.addEventListener('focus', () => hoverIn(code));
      code.addEventListener('blur', hoverOut);
    });
  }

  function allLinks() {
    return Array.from(document.querySelectorAll('#doc code.fv-link'));
  }

  // Where a link sits in the document, for its note: the lane or the section, and the item text.
  function context(link) {
    const lane = link.closest('.lane');
    let where = 'Intro';
    let rank = '';
    let tone = 'neutral';
    if (lane) {
      where = lane.querySelector('.lane-name').textContent;
      rank = lane.querySelector('.lane-rank').textContent;
      tone = (lane.className.match(/\btone-(\w+)/) || [])[1] || 'neutral';
    } else {
      const section = link.closest('.section');
      if (section) where = section.querySelector('.section-title').textContent;
    }
    const host = link.closest('li, tr, p');
    let what = '';
    if (host && host.tagName === 'TR') {
      what = Array.from(host.children).filter((cell) => !cell.contains(link))
        .map((cell) => cell.textContent.trim()).join(' · ');
    } else if (host) {
      const clone = host.cloneNode(true);
      clone.querySelectorAll('ul, ol, .abtn, .chip').forEach((node) => node.remove());
      what = clone.textContent.replace(link.textContent, '');
    }
    what = what.replace(/\s+/g, ' ').replace(/\s*:\s*,/g, ',').replace(/\s+([,.;:])/g, '$1')
      .replace(/^[\s:,.;–-]+/, '').trim();
    if (what.length > 90) what = what.slice(0, 88) + '…';
    return { where, rank, tone, what };
  }

  // The references in the document to one file, in document order.
  function refsTo(path) {
    return allLinks().filter((link) => link.fvRef.path === path)
      .map((link) => Object.assign({}, link.fvRef, { link, ctx: context(link) }));
  }

  /* ----- Panel ----- */

  async function open(link) {
    hideCard();
    const path = link.fvRef.path;
    const tab = tabs.open(path);
    tab.refs = refsTo(path);
    tab.cur = tab.refs.findIndex((ref) => ref.link === link);
    panelState.last = link;
    if (!panelState.panel) {
      panelState.panel = el('aside', 'fv-panel');
      panelState.panel.setAttribute('aria-label', 'Files');
      document.body.classList.add('fv-open');
      document.body.append(panelState.panel);
    }
    shift();
    // A network failure is not kept in `texts`: the next open asks again.
    if (!tab.data || (tab.data.error && !texts.has(path))) {
      tab.data = null;
      render(true);
      tab.data = await load(path);
      if (!panelState.panel || tabs.current() !== tab) return; // closed or moved on while loading
    }
    render(true);
  }

  function close(returnFocus = true) {
    if (!panelState.panel) return;
    tabs.save(panelState.body ? panelState.body.scrollTop : null);
    panelState.panel.remove();
    panelState.panel = null;
    panelState.body = null;
    panelState.bodyTab = null;
    panelState.shift = 0;
    document.querySelector('.layout').style.transform = '';
    document.body.classList.remove('fv-open');
    markDoc(null);
    if (returnFocus && panelState.last && document.contains(panelState.last)) {
      returningFocus = true; // the focus listener runs at once, inside focus()
      panelState.last.focus({ preventScroll: true });
      returningFocus = false;
    }
  }

  // Slide the page left just enough that the reading column ends where the panel starts.
  function shift() {
    if (!panelState.panel) return;
    const layout = document.querySelector('.layout');
    if (window.matchMedia(NARROW).matches) {
      panelState.panel.style.width = '';
      layout.style.transform = '';
      panelState.shift = 0;
      return;
    }
    const head = document.querySelector('#sections .section-head') || document.getElementById('doc');
    const doc = document.getElementById('doc');
    const readRight = head.getBoundingClientRect().right + panelState.shift;
    const maxShift = Math.max(0, doc.getBoundingClientRect().left + panelState.shift - 24);
    const width = Math.min(Math.max(window.innerWidth - (readRight - maxShift) - GAP, 480), 820);
    const need = readRight + GAP - (window.innerWidth - width);
    panelState.shift = Math.min(Math.max(need, 0), maxShift);
    panelState.panel.style.width = width + 'px';
    layout.style.transform = panelState.shift ? 'translateX(' + -panelState.shift + 'px)' : '';
  }

  function saveScroll() {
    if (panelState.body && panelState.bodyTab) panelState.bodyTab.scroll = panelState.body.scrollTop;
  }

  function render(jump) {
    saveScroll();
    const tab = tabs.current();
    const panel = panelState.panel;
    panel.textContent = '';

    // One header row: the tabs, then the reference stepper and ×.
    const head = el('div', 'fv-head');
    const strip = el('div', 'fv-tabs');
    strip.setAttribute('role', 'tablist');
    tabs.list().forEach((t) => {
      const item = button('fv-tab' + (t === tab ? ' is-on' : ''));
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', String(t === tab));
      item.title = t.path;
      item.append(el('span', 'fv-tab-name', files.splitPath(t.path).name));
      const tabClose = el('span', 'fv-tab-x', '×');
      tabClose.title = 'Close the tab';
      tabClose.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTab(t);
      });
      item.append(tabClose);
      item.addEventListener('click', () => {
        if (t !== tabs.current()) select(t);
      });
      strip.append(item);
    });
    const tools = el('div', 'fv-tools');
    const label = files.stepLabel(tab.refs, tab.cur);
    if (label) {
      const stepper = el('div', 'fv-step');
      const prev = button('fv-btn', '‹', 'Previous reference ([)');
      const next = button('fv-btn', '›', 'Next reference (])');
      prev.addEventListener('click', () => step(-1));
      next.addEventListener('click', () => step(1));
      stepper.append(prev, el('span', 'fv-step-label', label), next);
      tools.append(stepper);
    }
    const panelClose = button('fv-btn fv-close', '×', 'Close the files (Esc)');
    panelClose.addEventListener('click', () => close());
    tools.append(panelClose);
    head.append(strip, tools);

    const path = el('div', 'fv-path');
    path.append(pathParts(tab.path));

    const body = el('div', 'fv-body');
    const ruler = el('div', 'fv-ruler');
    const wrap = el('div', 'fv-main');
    wrap.append(body, ruler);
    panel.append(head, path, wrap);
    panelState.body = body;
    panelState.bodyTab = tab.data && !tab.data.error ? tab : null; // keep the scroll of a shown file only

    if (!tab.data) {
      body.append(el('p', 'fv-missing', 'Loading…'));
    } else if (tab.data.error) {
      body.append(el('p', 'fv-missing', tab.data.error));
    } else {
      fill(body, tab.data.lines, tab);
      drawRuler(body, ruler, tab, tab.data.lines.length);
      if (jump) {
        const target = body.querySelector('.fv-note.is-cur') || body.querySelector('.fv-hit');
        body.scrollTop = target ? target.offsetTop - body.clientHeight / 4 : 0;
      } else {
        body.scrollTop = tab.scroll || 0;
      }
      body.dispatchEvent(new Event('scroll'));
    }
    markDoc(tab);
  }

  // The file, with a note above the first line of each reference. Only the lines of the
  // current reference are highlighted.
  function fill(body, lines, tab) {
    const code = el('div', 'fv-code');
    const cur = tab.refs[tab.cur];
    const notes = new Map();
    tab.refs.forEach((ref) => {
      if (!ref.start) return;
      const at = Math.min(ref.start, lines.length);
      if (!notes.has(at)) notes.set(at, []);
      notes.get(at).push(ref);
    });
    for (let n = 1; n <= lines.length; n += 1) {
      (notes.get(n) || []).forEach((ref) => {
        const note = el('div', 'fv-note' + (ref === cur ? ' is-cur' : ''));
        note.append(el('span', 'fv-num'), noteChip(ref, tab));
        code.append(note);
      });
      // Clamped like the notes and the ruler: a line past the end marks the last line.
      const hit = cur && cur.start && n >= Math.min(cur.start, lines.length) && n <= Math.min(cur.end, lines.length);
      code.append(codeLine(n, lines[n - 1], hit));
    }
    body.append(code);
  }

  function noteChip(ref, tab) {
    const chip = button('fv-note-chip');
    chip.title = 'Show this item in the document';
    if (ref.ctx.rank) chip.append(el('span', 'fv-note-rank', ref.ctx.rank));
    chip.append(el('span', 'fv-note-where', ref.ctx.where));
    if (ref.ctx.what) chip.append(el('span', 'fv-note-what', ref.ctx.what));
    chip.addEventListener('click', () => {
      tab.cur = tab.refs.indexOf(ref);
      render(false);
      showInDoc(ref.link);
    });
    return chip;
  }

  // The ruler: a marker for each reference in the color of its lane, and a thumb for the
  // visible part of the file.
  function drawRuler(body, ruler, tab, total) {
    const height = body.scrollHeight || 1;
    tab.refs.forEach((ref, index) => {
      if (!ref.start) return;
      const first = body.querySelector('.fv-line[data-n="' + Math.min(ref.start, total) + '"]');
      const last = body.querySelector('.fv-line[data-n="' + Math.min(ref.end, total) + '"]');
      if (!first || !last) return;
      const mark = button('fv-mark tone-' + ref.ctx.tone + (index === tab.cur ? ' is-cur' : ''));
      const where = ref.ctx.where + (ref.ctx.what ? ': ' + ref.ctx.what : '');
      mark.setAttribute('aria-label', 'Go to ' + lineLabel(ref) + ', ' + where);
      mark.title = lineLabel(ref) + ' · ' + where;
      mark.style.top = (first.offsetTop / height) * 100 + '%';
      mark.style.height = Math.max(((last.offsetTop + last.offsetHeight - first.offsetTop) / height) * 100, 0.8) + '%';
      mark.addEventListener('click', () => goTo(tab, index));
      ruler.append(mark);
    });
    const thumb = el('div', 'fv-thumb');
    ruler.append(thumb);
    body.addEventListener('scroll', () => {
      thumb.style.top = (body.scrollTop / height) * 100 + '%';
      thumb.style.height = (body.clientHeight / height) * 100 + '%';
    });
  }

  function select(tab) {
    saveScroll();
    tabs.open(tab.path);
    tab.refs = refsTo(tab.path);
    if (tab.cur >= tab.refs.length) tab.cur = -1;
    render(tab.scroll === null);
  }

  function closeTab(tab) {
    saveScroll();
    const wasCurrent = tab === tabs.current();
    const next = tabs.close(tab.path);
    if (!next) {
      close();
      return;
    }
    if (wasCurrent) {
      panelState.bodyTab = null;
      next.refs = refsTo(next.path);
    }
    render(wasCurrent && next.scroll === null);
  }

  // Move the file and the document together to one reference.
  function goTo(tab, index) {
    tab.cur = index;
    render(true);
    showInDoc(tab.refs[index].link);
  }

  function step(delta) {
    const tab = tabs.current();
    if (!tab || !tab.data) return;
    const index = files.step(tab.refs, tab.cur, delta);
    if (index >= 0 && index !== tab.cur) goTo(tab, index);
  }

  function showInDoc(link) {
    link.scrollIntoView({ block: 'center', behavior: 'smooth' });
    link.classList.remove('fv-flash');
    void link.offsetWidth; // restart the animation
    link.classList.add('fv-flash');
  }

  // In the document, only the link of the current reference is marked.
  function markDoc(tab) {
    const cur = tab && tab.refs[tab.cur] ? tab.refs[tab.cur].link : null;
    allLinks().forEach((link) => link.classList.toggle('fv-active', link === cur));
  }

  /* ----- Hover card ----- */

  function wantCard(link) {
    // No card for the reference that the panel shows.
    return !(panelState.panel && link.classList.contains('fv-active'));
  }

  function hoverIn(link) {
    if (returningFocus) return;
    clearTimeout(card.hideTimer);
    if (!wantCard(link) || (card.node && card.link === link)) return;
    clearTimeout(card.showTimer);
    card.showTimer = setTimeout(() => showCard(link), card.node ? SWITCH_MS : SHOW_MS);
  }

  function hoverOut() {
    clearTimeout(card.showTimer);
    clearTimeout(card.hideTimer);
    card.hideTimer = setTimeout(hideCard, HIDE_MS);
  }

  function hideCard() {
    clearTimeout(card.showTimer);
    clearTimeout(card.hideTimer);
    if (card.node) card.node.remove();
    card.node = null;
    card.link = null;
  }

  async function showCard(link) {
    const ref = link.fvRef;
    card.link = link;
    const data = await load(ref.path);
    if (card.link !== link || !document.contains(link)) return; // the pointer moved on
    if (card.node) card.node.remove();
    const node = el('div', 'fv-card');
    node.setAttribute('role', 'tooltip');
    const head = el('div', 'fv-card-head');
    const name = el('span', 'fv-card-name');
    name.append(pathParts(ref.path));
    head.append(name);
    if (ref.start) head.append(el('span', 'fv-card-lines', lineLabel(ref)));
    node.append(head);
    const code = el('div', 'fv-code fv-card-code');
    if (data.error) {
      code.append(el('p', 'fv-missing', data.error));
    } else {
      const shown = files.cardLines(data.lines.length, ref);
      for (let n = shown.from; n <= shown.to; n += 1) {
        const hit = shown.hit && n >= shown.hit.start && n <= shown.hit.end;
        code.append(codeLine(n, data.lines[n - 1], hit));
      }
      if (shown.gap) code.append(el('div', 'fv-gap', shown.gap));
    }
    node.append(code, el('div', 'fv-card-foot', 'Click to open beside the document'));
    node.addEventListener('pointerenter', () => clearTimeout(card.hideTimer));
    node.addEventListener('pointerleave', hoverOut);
    node.addEventListener('click', () => open(link));
    document.body.append(node);
    card.node = node;
    place(node, link);
  }

  // Below the link, or above it when there is no room. Never over the panel.
  function place(node, link) {
    const box = link.getBoundingClientRect();
    const right = panelState.panel ? panelState.panel.getBoundingClientRect().left - 12 : window.innerWidth - 12;
    const width = Math.max(0, Math.min(node.offsetWidth, right - 12));
    node.style.width = width + 'px';
    const left = Math.max(12, Math.min(box.left, right - width));
    const height = node.offsetHeight;
    const below = box.bottom + 8;
    const top = below + height < window.innerHeight - 12 ? below : Math.max(64, box.top - 8 - height);
    node.style.left = left + 'px';
    node.style.top = top + 'px';
  }

  /* ----- Keys and start ----- */

  function onKey(event) {
    const target = event.target;
    if (target.closest && target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
    if (event.key === 'Escape') {
      if (card.node || card.link) hideCard();
      else if (panelState.panel) close();
    } else if ((event.key === '[' || event.key === ']') && panelState.panel
        && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      step(event.key === ']' ? 1 : -1);
    }
  }

  let attached = false;

  // Turn the code spans in `scopes` (elements of the page) into links to tracked files. Without
  // --root the server lists no file, and the page gets no link.
  async function attach(scopes) {
    if (attached) return;
    attached = true;
    let list = [];
    try {
      const response = await fetch('files');
      if (response.ok) list = (await response.json()).files;
    } catch (error) {
      return;
    }
    if (!Array.isArray(list) || !list.length) return;
    tracked = files.create(list);
    scopes.forEach((scope) => { if (scope) linkify(scope); });
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', shift);
    window.addEventListener('scroll', () => { if (card.node) hideCard(); }, { passive: true });
  }

  root.ReviewViewer = { attach };
})(typeof window !== 'undefined' ? window : globalThis);
