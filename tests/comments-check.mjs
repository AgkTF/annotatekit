// Headless check of the comment model under gjs, node, deno, or bun (no DOM).
// Usage: <runtime> review-page/tests/comments-check.js <assets dir>
// (gjs: `gjs comments-check.js ...`; node: `node comments-check.js ...`; deno: `deno run -A comments-check.js ...`)
// It loads comments.js and checks the order, the counts, the button rules, and the sending and
// sent states. It prints each submit body as a line `BODY <name> <json>`. test_review_page.py
// gives these bodies to the server's parser and checks the reply text.
const decoder = new TextDecoder('utf-8');
let ARGS, read, print, exit;
if (typeof imports !== 'undefined' && imports.gi) { // gjs
  imports.gi.versions.GLib = '2.0';
  const { GLib } = imports.gi;
  ARGS = ARGV;
  read = (path) => decoder.decode(GLib.file_get_contents(path)[1]);
  print = globalThis.print;
  exit = (code) => imports.system.exit(code);
} else if (typeof Deno !== 'undefined') {
  ARGS = Deno.args;
  read = (path) => Deno.readTextFileSync(path);
  print = (text) => console.log(text);
  exit = (code) => Deno.exit(code);
} else { // node, bun
  const fs = require('fs');
  ARGS = process.argv.slice(2);
  read = (path) => fs.readFileSync(path, 'utf-8');
  print = (text) => console.log(text);
  exit = (code) => process.exit(code);
}
const assets = ARGS[0];

globalThis.window = globalThis;
(0, eval)(read(assets + '/comments.js'));
const { create } = globalThis.ReviewComments;
let failures = 0;
const fail = (message) => { failures += 1; print('FAIL ' + message); };
const expectEqual = (label, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
};
const body = (name, value) => print('BODY ' + name + ' ' + JSON.stringify(value));

// A plain document order: each test comment has a place `at`, as the view has a DOM range.
const compare = (a, b) => a.view.at - b.view.at;
const VERSION = 'abc123abc123';
const buttons = (model) => { const s = model.state(); return { approve: s.approve, changes: s.changes }; };

// 1. A new model: no comment, Approve is enabled, Request changes is not.
{
  const model = create({ sections: ['Approach', 'Risk tier'], compare, version: VERSION });
  expectEqual('empty count', model.state().count, 0);
  expectEqual('empty buttons', buttons(model), { approve: true, changes: false });
  expectEqual('empty unsent', model.state().unsent, false);
  expectEqual('empty section counts', model.state().sectionCounts, [
    { count: 0, sectionComment: false }, { count: 0, sectionComment: false }]);
  const sent = model.begin('approve');
  expectEqual('approve body', sent, { decision: 'approve', sections: [], general: '', version: VERSION });
  body('approve-empty', sent);
}

// 2. Document order: comments made out of order come back in document order, with the section
// comment first. Two sections have the same heading and stay apart: each keeps its comments and
// its place in the body.
{
  const model = create({ sections: ['Approach', 'Steps', 'Approach'], compare, version: VERSION });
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
  expectEqual('no text buttons', buttons(model), { approve: true, changes: false });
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
  expectEqual('buttons', buttons(model), { approve: true, changes: true });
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
  const sent = model.begin('changes');
  expectEqual('sending', model.state().sending, true);
  expectEqual('sending buttons', buttons(model), { approve: false, changes: false });
  expectEqual('second begin while sending', model.begin('changes'), null);
  expectEqual('approve while sending', model.begin('approve'), null);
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
  body('changes-in-order', sent);

  // A failed submit: the comments stay, and a new submit sends the new text.
  model.fail();
  expectEqual('after fail', { sending: model.state().sending, sent: model.state().sent }, { sending: false, sent: false });
  expectEqual('after fail buttons', buttons(model), { approve: true, changes: true });
  const retry = model.begin('changes');
  expectEqual('retry text', retry.sections[1].comment, 'Typed during the submit.');
  body('changes-after-fail', retry);

  // Sent: no submit can start again, and nothing is left unsent.
  model.finish();
  const done = model.state();
  expectEqual('sent', { sending: done.sending, sent: done.sent, unsent: done.unsent }, { sending: false, sent: true, unsent: false });
  expectEqual('sent buttons', buttons(model), { approve: false, changes: false });
  expectEqual('begin after sent', model.begin('approve'), null);
  model.fail();
  expectEqual('fail after sent', model.state().sent, true);
}

// 3. Request changes with only a general comment, and approve with comments.
{
  const model = create({ sections: ['One'], compare, version: VERSION });
  model.setGeneral('Only this.');
  expectEqual('general only buttons', buttons(model), { approve: true, changes: true });
  body('changes-general-only', model.begin('changes'));

  const approve = create({ sections: ['One'], compare, version: VERSION });
  approve.setText(approve.add(0, null, { at: 0 }), 'ok');
  approve.setGeneral('Thanks.');
  body('approve-with-comments', approve.begin('approve'));
}

// 4. Comments on blocks, and a quote of selected code with its line: the model keeps each anchor
// as the view gives it.
{
  const model = create({ sections: ['Steps'], compare, version: VERSION });
  const anchors = [
    { kind: 'paragraph', text: 'Before the code block.', line: 3 },
    { kind: 'code', text: 'const first = 1; run(first);', line: 5 },
    { kind: 'quote', text: 'run(first);', line: 7 },
    { kind: 'heading', text: 'Fourth-level heading', line: 10 },
    { kind: 'blockquote', text: 'Note: keep the "token".', line: 12 },
  ];
  anchors.slice().reverse().forEach((anchor) => model.setText(model.add(0, anchor, { at: anchor.line }), 'Fix ' + anchor.kind + '.'));
  const sent = model.begin('changes');
  expectEqual('block anchors', sent.sections.map((s) => s.anchor), anchors);
  body('changes-blocks', sent);
}

// 5. A page with no "## " sections: only the general comment.
{
  const model = create({ sections: [], compare, version: null });
  expectEqual('no sections', model.state().sectionCounts, []);
  model.setGeneral('All comments here.');
  const sent = model.begin('changes');
  expectEqual('no sections body', sent, { decision: 'changes', sections: [], general: 'All comments here.', version: null });
  body('changes-no-sections', sent);
}

print(failures ? failures + ' failure(s)' : 'all checks passed');
exit(failures ? 1 : 0);
