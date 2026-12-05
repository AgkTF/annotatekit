/* annotatekit core: the comment model. It needs no DOM, so tests/comments-check.mjs runs it
   headless. The model is in DESIGN.md. */

// One model for one page. `sections` are the "## " headings in document order. A comment names
// its section by the index in this list, so two sections with the same heading stay apart.
// `compare(a, b)` gives the document order of two anchored comments in one section. `version` is
// the file version that the page showed. `actions` are the submit buttons of the host: each is
// { id, fields, enabled }, and `enabled(state)` is optional.
export function create({ sections, compare, version, actions = [] }) {
  const headings = sections.slice();
  const lists = headings.map(() => []);
  const buttons = actions.slice();
  let general = '';
  let sending = false; // a submit is in flight
  let sent = false;

  const filled = (comment) => comment.text.trim().length > 0;

  // Document order in a section: the section comment first, then the anchored comments.
  const order = (a, b) => {
    if (!a.anchor || !b.anchor) return (a.anchor ? 1 : 0) - (b.anchor ? 1 : 0);
    return compare(a, b);
  };

  // Add an empty comment at its place in document order. `anchor` is null for a section
  // comment, or { kind, text, line }. `view` is the view's own data; the model reads it only
  // through `compare`.
  function add(section, anchor, view) {
    const list = lists[section];
    const comment = { section, anchor: anchor || null, text: '', view };
    let index = list.findIndex((other) => order(comment, other) < 0);
    if (index < 0) index = list.length;
    list.splice(index, 0, comment);
    return comment;
  }

  function setText(comment, text) {
    comment.text = String(text);
  }

  function remove(comment) {
    const list = lists[comment.section];
    const index = list.indexOf(comment);
    if (index >= 0) list.splice(index, 1);
  }

  // The comments of one section, or of all sections, in document order.
  function list(section) {
    return section === undefined ? lists.flat() : lists[section].slice();
  }

  function setGeneral(text) {
    general = String(text);
  }

  // The counts and the button rules. A comment counts when it has text other than space. A
  // button is enabled when no submit is in flight or done, and its `enabled(state)` is true.
  function state() {
    const counts = lists.map((comments) => ({
      count: comments.filter(filled).length,
      sectionComment: comments.some((comment) => !comment.anchor && filled(comment)),
    }));
    const count = counts.reduce((sum, entry) => sum + entry.count, 0) + (general.trim() ? 1 : 0);
    const base = { count, sectionCounts: counts, sending, sent, unsent: !sent && count > 0 };
    const open = !sent && !sending;
    const enabled = {};
    for (const action of buttons) {
      enabled[action.id] = open && (typeof action.enabled === 'function' ? Boolean(action.enabled(base)) : true);
    }
    return { ...base, actions: enabled };
  }

  // Start a submit with the fields of an action, such as { decision: 'approve' }. Returns the
  // body to send, or null when a submit is in flight or done.
  function begin(fields) {
    if (sent || sending) return null;
    sending = true;
    return {
      ...fields,
      // Document order: in each section, the section comment first, then the anchored comments.
      sections: lists.flatMap((comments, section) => comments.filter(filled).map((comment) => {
        const entry = { heading: headings[section], comment: comment.text };
        if (comment.anchor) entry.anchor = comment.anchor;
        return entry;
      })),
      general,
      version,
    };
  }

  // The submit failed: the comments stay, and a new submit can start.
  function fail() {
    sending = false;
  }

  // The server took the reply. No submit can start again.
  function finish() {
    sending = false;
    sent = true;
  }

  return { add, setText, remove, list, filled, setGeneral, state, begin, fail, finish };
}
