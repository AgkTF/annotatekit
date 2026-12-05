/* A probe layout for tests/layout-check.mjs. It logs each hook call of window.ReviewLayout, with
   the comment and the geometry of its anchor, in window.ReviewLayoutLog. Set
   window.ReviewLayoutProbe.replace[name] = true to make a hook return true: `place` then puts the
   card in a lane of its own, and `open` leaves the focus where it is. */
(function (root) {
  'use strict';

  const log = [];
  const probe = { replace: {} };
  root.ReviewLayoutLog = log;
  root.ReviewLayoutProbe = probe;

  function box(rect) {
    return rect && { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
  }

  function describe(comment) {
    const view = comment.view;
    const target = view.target;
    const entry = {
      section: view.box.index,
      kind: comment.anchor ? comment.anchor.kind : null,
      line: comment.anchor ? comment.anchor.line || null : null,
      text: comment.text,
      hasCard: view.card instanceof HTMLElement,
      hasArea: view.area instanceof HTMLTextAreaElement,
      cardInNotes: view.box.notes.contains(view.card),
      target: target ? target.tagName + (target.className ? '.' + target.className.split(' ')[0] : '') : null,
      isRange: view.range instanceof Range,
      opener: view.opener ? view.opener.className.split(' ')[0] : null,
      targetRect: target ? box(target.getBoundingClientRect()) : null,
      rangeRect: view.range ? box(view.range.getBoundingClientRect()) : null,
    };
    const head = target && target.querySelector('.code-head');
    if (head) entry.headRect = box(head.getBoundingClientRect());
    return entry;
  }

  function lane() {
    let node = document.getElementById('probe-lane');
    if (!node) {
      node = document.createElement('div');
      node.id = 'probe-lane';
      document.body.append(node);
    }
    return node;
  }

  root.ReviewLayout = {
    place(comment) {
      log.push({ hook: 'place', ...describe(comment) });
      if (!probe.replace.place) return undefined;
      lane().append(comment.view.card);
      return true;
    },
    open(comment) {
      log.push({ hook: 'open', ...describe(comment) });
      return probe.replace.open ? true : undefined;
    },
    close(comment, value) {
      log.push({ hook: 'close', value, ...describe(comment) });
    },
    remove(comment) {
      log.push({ hook: 'remove', kind: comment.anchor ? comment.anchor.kind : null, cardConnected: comment.view.card.isConnected });
    },
    refresh() {
      log.push({ hook: 'refresh' });
    },
    sent(answer) {
      log.push({ hook: 'sent', answer });
    },
    ready(api) {
      const types = {};
      Object.keys(api).forEach((key) => { types[key] = Array.isArray(api[key]) ? 'array' : typeof api[key]; });
      log.push({ hook: 'ready', types, boxes: api.boxes.length, version: api.doc.version, sent: api.isSent() });
      root.ReviewLayoutApi = api;
    },
  };
})(window);
