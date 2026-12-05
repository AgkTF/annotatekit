// Headless check of the comment model with node (no DOM).
// Usage: node tests/comments-check.mjs
// It imports core/comments.js and checks the order, the counts, the button rules, and the sending
// and sent states. It prints each submit body as a line `BODY <name> <json>`. test_server.py gives
// these bodies to parse_comments and checks the comments.
import { create } from '../annotatekit/web/core/comments.js';

const print = (text) => console.log(text);

let failures = 0;
const fail = (message) => { failures += 1; print('FAIL ' + message); };
const expectEqual = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
};
const body = (name, value) => print('BODY ' + name + ' ' + JSON.stringify(value));

// A plain document order: each test comment has a place `at`, as the view has a DOM range.
const compare = (a, b) => a.view.at - b.view.at;
const VERSION = 'abc123abc123';
// Two buttons: `send` needs a comment, `skip` has no rule of its own.
const ACTIONS = [{ id: 'send', fields: { decision: 'changes' }, enabled: (state) => state.count > 0 }, { id: 'skip' }];
const buttons = (model) => model.state().actions;

// 1. A new model: no comment. A button with no rule is enabled; `send` needs a comment.
{
  const model = create({ sections: ['Approach', 'Risk tier'], compare, version: VERSION, actions: ACTIONS });
  expectEqual('empty count', model.state().count, 0);
  expectEqual('empty buttons', buttons(model), { send: false, skip: true });
  expectEqual('empty unsent', model.state().unsent, false);
  expectEqual('empty section counts', model.state().sectionCounts, [
    { count: 0, sectionComment: false }, { count: 0, sectionComment: false }]);
  const sent = model.begin({});
  expectEqual('empty body', sent, { sections: [], general: '', version: VERSION });
  body('empty', sent);
}

// 2. Document order: comments made out of order come back in document order, with the section
// comment first. Two sections have the same heading and stay apart: each keeps its comments and
// its place in the body.
{
  const model = create({ sections: ['Approach', 'Steps', 'Approach'], compare, version: VERSION, actions: ACTIONS });
  const row = model.add(1, { kind: 'row', text: 'a \\| b | c', line: 30 }, { at: 30 });
  const quote = model.add(1, { kind: 'quote', text: 'one comment box' }, { at: 10 });
  const item = model.add(1, { kind: 'item', text: 'Check the "token"', line: 20 }, { at: 20 });
  const section = model.add(1, null, { at: 99 });
  const later = model.add(2, null, { at: 0 });
  const first = model.add(0, { kind: 'item', text: 'First step', line: 5 }, { at: 5 });
  expectEqual('order in a section', model.list(1).map((c) => c.anchor ? c.anchor.kind : 'section'),
    ['section', 'quote', 'item', 'row']);
  expectEqual('order of all', model.list().map((c) => c.view.at), [5, 99, 10, 20, 30, 0]);
  expectEqual('list is a copy', (() => { const copy = model.list(1); copy.pop(); return model.list(1).length; })(), 4);

  // Counts: empty text and space do not count. The general comment counts once.
  expectEqual('no text yet', model.state().count, 0);
  expectEqual('no text buttons', buttons(model), { send: false, skip: true });
  model.setText(row, 'Say why.');
  model.setText(quote, '   ');
  model.setText(item, 'Add a test.\nAnd a note.');
  model.setText(section, 'Too vague.');
  model.setText(first, 'ok');
  model.setText(later, '');
  expectEqual('filled', [row, quote, item, section, first, later].map(model.filled), [true, false, true, true, true, false]);
  expectEqual('count', model.state().count, 4);
  expectEqual('section counts', model.state().sectionCounts, [
    { count: 1, sectionComment: false }, { count: 3, sectionComment: true }, { count: 0, sectionComment: false }]);
  model.setText(later, 'Second Approach.');
  expectEqual('same heading counts', model.state().sectionCounts.map((c) => c.count), [1, 3, 1]);
  expectEqual('count with the second Approach', model.state().count, 5);
  model.setGeneral('  ');
  expectEqual('space general', model.state().count, 5);
  model.setGeneral('Add a risk row.');
  expectEqual('general count', model.state().count, 6);
  expectEqual('buttons', buttons(model), { send: true, skip: true });
  expectEqual('unsent', model.state().unsent, true);
  model.setText(quote, 'Why one box?');
  expectEqual('quote count', model.state().count, 7);

  // Remove: the comment leaves its section, and the count follows.
  const extra = model.add(0, null, { at: 0 });
  model.setText(extra, 'Gone soon.');
  expectEqual('count before remove', model.state().count, 8);
  model.remove(extra);
  expectEqual('removed', model.list(0), [first]);
  expectEqual('count after remove', model.state().count, 7);
  model.remove(extra);
  expectEqual('remove twice', model.list().length, 6);

  // Sending: one body, then no other submit until it ends. Text typed during the submit does not
  // change the body that was sent.
  const sent = model.begin({ decision: 'changes' });
  expectEqual('sending', model.state().sending, true);
  expectEqual('sending buttons', buttons(model), { send: false, skip: false });
  expectEqual('second begin while sending', model.begin({ decision: 'changes' }), null);
  expectEqual('other button while sending', model.begin({}), null);
  model.setText(section, 'Typed during the submit.');
  expectEqual('body keeps the text', sent.sections[1].comment, 'Too vague.');
  expectEqual('body headings', sent.sections.map((s) => s.heading),
    ['Approach', 'Steps', 'Steps', 'Steps', 'Steps', 'Approach']);
  expectEqual('same heading comments', [sent.sections[0].comment, sent.sections[5].comment], ['ok', 'Second Approach.']);
  expectEqual('body anchors', sent.sections.map((s) => s.anchor || null), [
    { kind: 'item', text: 'First step', line: 5 }, null, { kind: 'quote', text: 'one comment box' }, { kind: 'item', text: 'Check the "token"', line: 20 }, { kind: 'row', text: 'a \\| b | c', line: 30 }, null]);
  expectEqual('body keys', Object.keys(sent), ['decision', 'sections', 'general', 'version']);
  expectEqual('section entry keys', Object.keys(sent.sections[1]), ['heading', 'comment']);
  expectEqual('anchored entry keys', Object.keys(sent.sections[0]), ['heading', 'comment', 'anchor']);
  body('in-order', sent);

  // A failed submit: the comments stay, and a new submit sends the new text.
  model.fail();
  expectEqual('after fail', { sending: model.state().sending, sent: model.state().sent }, { sending: false, sent: false });
  expectEqual('after fail buttons', buttons(model), { send: true, skip: true });
  const retry = model.begin({ decision: 'changes' });
  expectEqual('retry text', retry.sections[1].comment, 'Typed during the submit.');
  body('after-fail', retry);

  // Sent: no submit can start again, and nothing is left unsent.
  model.finish();
  const done = model.state();
  expectEqual('sent', { sending: done.sending, sent: done.sent, unsent: done.unsent }, { sending: false, sent: true, unsent: false });
  expectEqual('sent buttons', buttons(model), { send: false, skip: false });
  expectEqual('begin after sent', model.begin({}), null);
  model.fail();
  expectEqual('fail after sent', model.state().sent, true);
}

// 3. A general comment only, and the fields of a button with comments.
{
  const model = create({ sections: ['One'], compare, version: VERSION, actions: ACTIONS });
  model.setGeneral('Only this.');
  expectEqual('general only buttons', buttons(model), { send: true, skip: true });
  body('general-only', model.begin({ decision: 'changes' }));

  const other = create({ sections: ['One'], compare, version: VERSION, actions: ACTIONS });
  other.setText(other.add(0, null, { at: 0 }), 'ok');
  other.setGeneral('Thanks.');
  const fields = other.begin({ decision: 'approve', mood: 'glad' });
  expectEqual('fields first', Object.keys(fields), ['decision', 'mood', 'sections', 'general', 'version']);
  body('with-fields', fields);
}

// 4. Comments on blocks, and a quote of selected code with its line: the model keeps each anchor
// as the view gives it.
{
  const model = create({ sections: ['Steps'], compare, version: VERSION, actions: ACTIONS });
  const anchors = [
    { kind: 'paragraph', text: 'Before the code block.', line: 3 },
    { kind: 'code', text: 'const first = 1; run(first);', line: 5 },
    { kind: 'quote', text: 'run(first);', line: 7 },
    { kind: 'heading', text: 'Fourth-level heading', line: 10 },
    { kind: 'blockquote', text: 'Note: keep the "token".', line: 12 },
  ];
  anchors.slice().reverse().forEach((anchor) => model.setText(model.add(0, anchor, { at: anchor.line }), 'Fix ' + anchor.kind + '.'));
  const sent = model.begin({ decision: 'changes' });
  expectEqual('block anchors', sent.sections.map((s) => s.anchor), anchors);
  body('blocks', sent);
}

// 5. A page with no "## " sections: only the general comment.
{
  const model = create({ sections: [], compare, version: null, actions: ACTIONS });
  expectEqual('no sections', model.state().sectionCounts, []);
  model.setGeneral('All comments here.');
  const sent = model.begin({ decision: 'changes' });
  expectEqual('no sections body', sent, { decision: 'changes', sections: [], general: 'All comments here.', version: null });
  body('no-sections', sent);
}

print(failures ? failures + ' failure(s)' : 'all checks passed');
process.exit(failures ? 1 : 0);
