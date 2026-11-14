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
        table(token) {
          return '<div class="table-wrap">' + marked.Renderer.prototype.table.call(this, token) + '</div>';
        },
      },
    });
    return marked;
  }

  // Split a document at its top-level "## " headings. Fenced code and nested blocks never split.
  function splitDocument(marked, markdown) {
    const intro = [];
    const sections = [];
    let current = null;
    for (const token of marked.lexer(markdown)) {
      if (token.type === 'heading' && token.depth === 2) {
        current = { heading: token.text.trim(), tokens: [] };
        sections.push(current);
      } else {
        (current ? current.tokens : intro).push(token);
      }
    }
    return { intro, sections };
  }

  function renderTokens(marked, tokens) {
    const list = tokens.slice();
    list.links = Object.create(null);
    return marked.parser(list);
  }

  function firstH1(marked, markdown) {
    const token = marked.lexer(markdown).find((t) => t.type === 'heading' && t.depth === 1);
    return token ? token.text.trim() : null;
  }

  root.ReviewLogic = { esc, safeHref, configure, splitDocument, renderTokens, firstH1 };

  /* ---------- Part 2: the page. Runs only in a browser. ---------- */
  if (typeof document === 'undefined' || !document.getElementById) return;

  const $ = (id) => document.getElementById(id);
  const logic = root.ReviewLogic;
  const marked = logic.configure(root.marked);
  const boxes = [];
  let sent = false;

  function plain(inlineMarkdown) {
    const probe = document.createElement('div');
    probe.innerHTML = marked.parseInline(inlineMarkdown);
    return probe.textContent;
  }

  function commentCount() {
    const filled = boxes.filter((box) => box.area.value.trim()).length;
    return filled + ($('general').value.trim() ? 1 : 0);
  }

  function refresh() {
    const total = commentCount();
    $('count').textContent = total + (total === 1 ? ' comment' : ' comments');
    $('count').classList.toggle('has', total > 0);
    $('changes').disabled = sent || total === 0;
    $('approve').disabled = sent;
    $('hint').classList.toggle('ready', total > 0 || sent);
    boxes.forEach((box) => {
      const filled = box.area.value.trim().length > 0;
      box.section.classList.toggle('has-comment', filled);
      box.dot.textContent = filled ? '●' : '';
    });
  }

  function commentBox(labelText, idBase) {
    const wrap = document.createElement('div');
    wrap.className = 'comment-box';
    const label = document.createElement('label');
    label.className = 'comment-label';
    label.htmlFor = idBase;
    label.textContent = labelText;
    const area = document.createElement('textarea');
    area.className = 'comment';
    area.id = idBase;
    area.rows = 2;
    area.placeholder = 'Write a comment, or leave this empty';
    area.addEventListener('input', refresh);
    wrap.append(label, area);
    return { wrap, area };
  }

  function buildSection(data, index) {
    const id = 's' + (index + 1);
    const section = document.createElement('section');
    section.className = 'section';
    section.id = id;
    const title = document.createElement('h2');
    title.className = 'section-title';
    title.innerHTML = marked.parseInline(data.heading);
    const body = document.createElement('div');
    body.className = 'prose';
    body.innerHTML = logic.renderTokens(marked, data.tokens);
    const comment = commentBox('Comment on this section', id + '-comment');
    section.append(title, body, comment.wrap);

    const link = document.createElement('a');
    link.href = '#' + id;
    const name = document.createElement('span');
    name.textContent = plain(data.heading);
    const dot = document.createElement('span');
    dot.className = 'dot';
    link.append(name, dot);
    const item = document.createElement('li');
    item.append(link);
    boxes.push({ heading: data.heading, area: comment.area, section, dot, link });
    return { section, item };
  }

  function watchOutline() {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        boxes.forEach((box) => box.link.classList.toggle('active', box.section === entry.target));
      });
    }, { rootMargin: '-15% 0px -75% 0px' });
    boxes.forEach((box) => observer.observe(box.section));
  }

  function showError(message) {
    $('error').textContent = message;
    $('error').hidden = false;
  }

  function lockPage() {
    sent = true;
    boxes.forEach((box) => { box.area.readOnly = true; });
    $('general').readOnly = true;
    refresh();
  }

  function showReceipt(answer) {
    const receipt = $('receipt');
    receipt.replaceChildren();
    const title = document.createElement('h2');
    title.textContent = 'Reply sent';
    const line = document.createElement('p');
    line.textContent = 'Decision: ' + answer.decision + '. Sent to ' + answer.target + '.';
    const version = document.createElement('p');
    version.textContent = 'Version: ' + answer.version + '. You can close this tab.';
    receipt.append(title, line, version);
    if (answer.warning) {
      const warn = document.createElement('p');
      warn.className = 'warn';
      warn.textContent = 'The file changed after this page opened. The reply says so.';
      receipt.append(warn);
    }
    receipt.hidden = false;
    $('decision').hidden = true;
    $('sent').hidden = false;
    receipt.scrollIntoView({ block: 'center' });
  }

  async function submit(decision) {
    $('error').hidden = true;
    $('approve').disabled = true;
    $('changes').disabled = true;
    const body = {
      decision,
      sections: boxes
        .filter((box) => box.area.value.trim())
        .map((box) => ({ heading: box.heading, comment: box.area.value })),
      general: $('general').value,
    };
    try {
      const response = await fetch('submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error || 'The server refused the reply.');
      lockPage();
      showReceipt(answer);
    } catch (error) {
      showError(error.message + ' Your comments stay on this page.');
      refresh();
    }
  }

  async function boot() {
    const response = await fetch('doc');
    if (!response.ok) throw new Error('The server cannot read the file (' + response.status + ').');
    const doc = await response.json();
    const heading = doc.title || logic.firstH1(marked, doc.markdown);
    document.title = doc.file_name + ' · review';
    $('file-name').textContent = doc.file_name;
    $('doc-title').textContent = heading && heading !== doc.file_name ? heading : '';
    $('version').textContent = 'v ' + doc.version;
    $('target').textContent = 'The reply goes to ' + doc.target + '.';

    const parts = logic.splitDocument(marked, doc.markdown);
    $('intro').innerHTML = logic.renderTokens(marked, parts.intro);
    const list = $('outline-list');
    parts.sections.forEach((data, index) => {
      const built = buildSection(data, index);
      $('sections').append(built.section);
      list.append(built.item);
    });
    $('outline').hidden = parts.sections.length === 0;
    $('status').hidden = true;
    $('decision').hidden = false;
    if (!parts.sections.length) {
      $('general').placeholder = 'This file has no ## sections. Write all comments here.';
    }
    $('general').addEventListener('input', refresh);
    $('approve').addEventListener('click', () => submit('approve'));
    $('changes').addEventListener('click', () => submit('changes'));
    window.addEventListener('beforeunload', (event) => {
      if (!sent && commentCount() > 0) event.preventDefault();
    });
    watchOutline();
    refresh();
  }

  boot().catch((error) => {
    $('status').textContent = 'Cannot show the document: ' + error.message;
    $('file-name').textContent = 'Error';
  });
})(typeof window !== 'undefined' ? window : globalThis);
