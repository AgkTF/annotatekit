/* A probe host for tests/layout-check.mjs. Its layout hooks log each call, with the comment and the
   geometry of its anchor, in window.probeLog. Set window.probeControl.replace[name] = true to make a
   hook return true: `place` then puts the card in a lane of its own, and `open` leaves the focus
   where it is. Add a hook name to window.probeControl.throws, or to the URL as #throw=name,name, to
   make the hook throw after it logs the call. The probe plugin logs each plugin call in
   window.probePlugin, and builds one group of items for the section "Groups". */
import highlight from './plugins/highlight/index.js';

const log = [];
const named = (location.hash.match(/throw=([\w,]+)/) || [])[1];
const control = { replace: {}, throws: new Set(named ? named.split(',') : []) };
const pluginLog = [];
window.probeLog = log;
window.probeControl = control;
window.probePlugin = pluginLog;

function box(rect) {
  return rect && { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
}

function kindOf(comment) {
  return comment.anchor ? comment.anchor.kind : null;
}

function describe(comment) {
  const view = comment.view;
  const target = view.target;
  const entry = {
    section: view.box.index,
    kind: kindOf(comment),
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

// Log one hook call, and throw when the probe asks for it.
function record(hook, entry) {
  log.push({ hook, ...entry });
  if (control.throws.has(hook)) throw new Error('probe: ' + hook + ' throws');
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

const layout = {
  place(comment) {
    record('place', describe(comment));
    if (!control.replace.place) return undefined;
    lane().append(comment.view.card);
    return true;
  },
  open(comment) {
    record('open', describe(comment));
    return control.replace.open ? true : undefined;
  },
  close(comment, value) {
    record('close', { value, ...describe(comment) });
  },
  remove(comment) {
    record('remove', { kind: kindOf(comment), cardConnected: comment.view.card.isConnected });
  },
  refresh() {
    record('refresh', {});
  },
  sent(answer) {
    record('sent', { answer });
  },
  ready(api) {
    const types = {};
    Object.keys(api).forEach((key) => { types[key] = Array.isArray(api[key]) ? 'array' : typeof api[key]; });
    window.probeApi = api;
    record('ready', { types, boxes: api.boxes.length, version: api.doc.version, sent: api.isSent() });
  },
};

// A plugin that logs each member call. Its `sectionBody` builds the section "Groups" as one group
// (data-group) with a label (data-chrome) before its body (data-group-body).
const probe = {
  styles: ['probe.css'],
  kind(intro, doc) {
    pluginLog.push({ member: 'kind', h1: intro.h1, file: doc.file_name });
    return { label: 'Probe', tone: 'info', title: intro.h1 };
  },
  masthead(ctx) {
    pluginLog.push({ member: 'masthead', kind: ctx.kind.label });
    return undefined; // the page builds its plain header card
  },
  sectionBody(data, ctx) {
    pluginLog.push({ member: 'sectionBody', heading: data.heading });
    if (data.heading !== 'Groups') return null;
    const group = ctx.el('section', 'probe-group');
    group.dataset.group = 'Probe group';
    group.dataset.groupRank = '1';
    group.dataset.groupTone = 'danger';
    const label = ctx.chrome(ctx.el('span', 'probe-label', 'LABEL'));
    const body = ctx.el('div', 'prose');
    body.dataset.groupBody = '';
    body.innerHTML = ctx.render(data.tokens);
    group.append(label, body);
    return group;
  },
  code(code, language) {
    pluginLog.push({ member: 'code', language, highlighted: code.classList.contains('hljs') });
  },
  decorate(scope) {
    pluginLog.push({ member: 'decorate', anchored: scope.querySelectorAll('.abtn').length });
  },
  receipt(answer) {
    pluginLog.push({ member: 'receipt', ok: answer.ok });
    return { tone: 'warning', lines: ['Probe receipt.', { text: 'Probe warning.', warn: true }], bar: 'Probe bar.' };
  },
  ready(api) {
    pluginLog.push({ member: 'ready', boxes: api.boxes.length, layoutReady: log.some((entry) => entry.hook === 'ready') });
  },
};

export default {
  plugins: [highlight, probe],
  layout,
  actions: [{ id: 'approve', label: 'Approve', fields: { decision: 'approve' } }],
  text: { replyLead: 'Probe lead.' },
};
