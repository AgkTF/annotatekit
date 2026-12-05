#!/usr/bin/env node
/* Check of the layout hooks in a real browser. It serves tests/layout-probe/plan.md with the probe
   layout (tests/layout-probe/serve.py), drives the page with Playwright, and prints PASS or FAIL
   for each check. Exit 0 when all pass, 1 otherwise.

   Usage: node review-page/tests/layout-check.mjs
   Needs python3, and Playwright installed with `npm install -g playwright` and its Chromium. */
import { execSync, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const probe = join(here, 'layout-probe');
const playwrightPath = join(execSync('npm root -g').toString().trim(), 'playwright', 'index.js');
const { default: playwright } = await import(pathToFileURL(playwrightPath).href);

const KIND_NAMES = {
  paragraph: 'the paragraph', item: 'the item', row: 'the row', code: 'the code block',
  heading: 'the heading', blockquote: 'the blockquote',
};
const READY_API = {
  boxes: 'array', doc: 'object', model: 'object', openNote: 'function', closeNote: 'function',
  refresh: 'function', submit: 'function', isSent: 'function',
};

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (!ok && detail !== undefined ? ' — ' + JSON.stringify(detail) : ''));
}

const server = spawn('python3', [join(probe, 'serve.py'), join(probe, 'plan.md')], {
  env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let output = '';
const exited = new Promise((resolve) => server.on('exit', resolve));
const url = await new Promise((resolve, reject) => {
  server.stdout.on('data', (chunk) => {
    output += chunk;
    const match = output.match(/^Review page: (\S+)$/m);
    if (match) resolve(match[1]);
  });
  server.on('exit', () => reject(new Error('serve.py exited before it printed the URL')));
});

const browser = await playwright.chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window.ReviewLayoutLog || []).some((entry) => entry.hook === 'ready'));

  // Take the log entries since the last call.
  const take = () => page.evaluate(() => window.ReviewLayoutLog.splice(0));
  const hooks = (entries, name) => entries.filter((entry) => entry.hook === name);
  const focusInNote = () => page.evaluate(() => document.activeElement.classList.contains('note-field'));
  const clickAnchor = (section, kind) => page.evaluate(([id, name]) => {
    const button = Array.from(document.querySelectorAll('#' + id + ' .abtn'))
      .find((node) => node.getAttribute('aria-label').startsWith('Comment on ' + name + ' at line'));
    button.click();
  }, [section, KIND_NAMES[kind]]);

  // ready: once, after the first refresh, with the page API.
  let entries = await take();
  const ready = hooks(entries, 'ready');
  check('ready is called once', ready.length === 1, ready.length);
  check('refresh is called before ready',
    entries.findIndex((entry) => entry.hook === 'refresh') >= 0
      && entries.findIndex((entry) => entry.hook === 'refresh') < entries.findIndex((entry) => entry.hook === 'ready'));
  check('ready gives { boxes, doc, model, openNote, closeNote, refresh, submit, isSent }',
    JSON.stringify(ready[0].types) === JSON.stringify(READY_API), ready[0].types);
  check('ready: two boxes, the version, and not sent', ready[0].boxes === 2 && /^[0-9a-f]{12}$/.test(ready[0].version) && ready[0].sent === false, ready[0]);

  // A ready hook that throws is logged, and the page stays built.
  const second = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const secondErrors = [];
  second.on('pageerror', (error) => secondErrors.push(String(error)));
  second.on('console', (message) => { if (message.type() === 'error') secondErrors.push(message.text()); });
  await second.goto(url + '#throw=ready');
  await second.waitForFunction(() => window.ReviewLayoutLog.some((entry) => entry.hook === 'ready'));
  const built = await second.evaluate(() => ({
    statusHidden: document.getElementById('status').hidden,
    fileName: document.getElementById('file-name').textContent,
  }));
  check('a ready hook that throws is logged, and the page stays built',
    built.statusHidden && built.fileName === 'plan.md' && secondErrors.length === 1
      && secondErrors[0].includes('ReviewLayout.ready failed'), { built, secondErrors });
  await second.close();

  // Each block kind: place and open get the comment, with a target element and a range inside it.
  for (const kind of ['paragraph', 'item', 'row', 'code', 'heading', 'blockquote']) {
    await clickAnchor('s1', kind);
    entries = await take();
    const place = hooks(entries, 'place')[0];
    const open = hooks(entries, 'open')[0];
    check(`${kind}: place and open are called with the comment`,
      place && open && place.kind === kind && open.kind === kind && place.hasCard && place.hasArea && place.opener === 'abtn', entries);
    check(`${kind}: the anchor has a target element and a range`, place && place.target && place.isRange, place);
    check(`${kind}: the page placed the card in the section notes`, place && open.cardInNotes, open);
    // A layout places a card by the top of the range. The range also holds the comment button,
    // which can stand out of the block, so only its start is checked.
    const inside = place && place.rangeRect.top >= place.targetRect.top - 0.5 && place.rangeRect.top < place.targetRect.bottom;
    check(`${kind}: the range starts inside the target`, inside, place);
    if (kind === 'code') {
      check('code: the target is the whole block', place.target === 'DIV.codeblock', place.target);
      check('code: the range starts below the head', place.rangeRect.top >= place.headRect.bottom - 0.5,
        { range: place.rangeRect, head: place.headRect });
    }
    check(`${kind}: open moves the focus to the comment`, await focusInNote());
    await page.keyboard.type('note on ' + kind);
    await page.keyboard.press('Escape');
    entries = await take();
    const close = hooks(entries, 'close')[0];
    check(`${kind}: refresh is called on input`, hooks(entries, 'refresh').length > 0);
    check(`${kind}: close gets the comment and its text`, close && close.kind === kind && close.value === 'note on ' + kind, close);
  }

  // A quote inside the code block.
  await page.evaluate(() => {
    const code = document.querySelector('#s1 .codeblock pre code');
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent.includes('probe')) node = walker.nextNode();
    const start = node.textContent.indexOf('probe');
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 'probe'.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    document.querySelector('.sel-btn').click();
  });
  entries = await take();
  const quote = hooks(entries, 'place')[0];
  check('quote in code: place gets a quote with its line', quote && quote.kind === 'quote' && quote.line > 0 && quote.isRange, quote);
  await page.keyboard.type('note on the quote');
  await page.keyboard.press('Escape');
  await take();

  // The comment order: document order, the code block before a quote inside it.
  const order = await page.evaluate(() => ({
    model: window.ReviewLayoutApi.model.list(0).map((comment) => comment.anchor.kind),
    cards: Array.from(document.querySelectorAll('#s1-notes .note-quote')).map((node) => node.className.match(/kind-(\w+)/)[1]),
  }));
  const expected = ['paragraph', 'item', 'row', 'code', 'quote', 'heading', 'blockquote'];
  check('the comments keep document order', JSON.stringify(order.model) === JSON.stringify(expected)
    && JSON.stringify(order.cards) === JSON.stringify(expected), order);

  // remove: a section comment closed with no text.
  await page.click('#s2 .cbtn');
  await page.keyboard.press('Escape');
  entries = await take();
  const sectionPlace = hooks(entries, 'place')[0];
  check('section comment: place gets a comment with no anchor and no target',
    sectionPlace && sectionPlace.kind === null && sectionPlace.target === null && sectionPlace.opener === 'cbtn', sectionPlace);
  const removed = hooks(entries, 'remove')[0];
  check('remove is called after close, with the card out of the page',
    removed && removed.cardConnected === false
      && entries.findIndex((entry) => entry.hook === 'close') < entries.findIndex((entry) => entry.hook === 'remove'), entries);

  // A hook that returns true replaces the page's step.
  await page.evaluate(() => { window.ReviewLayoutProbe.replace = { place: true, open: true }; });
  await clickAnchor('s2', 'paragraph');
  const replaced = await page.evaluate(() => {
    const comment = window.ReviewLayoutApi.model.list(1).find((item) => item.anchor);
    const result = {
      inLane: document.getElementById('probe-lane').contains(comment.view.card),
      inNotes: document.getElementById('s2-notes').contains(comment.view.card),
      focus: document.activeElement === comment.view.area,
    };
    window.ReviewLayoutProbe.replace = {};
    window.ReviewLayoutApi.closeNote(comment, false);
    return result;
  });
  check('place returning true: the layout placed the card, not the page', replaced.inLane && !replaced.inNotes, replaced);
  check('open returning true: the page does not move the focus', !replaced.focus, replaced);
  await take();

  // sent: the page answer, after the reply. The refresh and sent hooks throw: the page still
  // shows the reply as sent, and logs each error.
  await page.evaluate(() => { window.ReviewLayoutProbe.throws = new Set(['refresh', 'sent']); });
  await page.click('#approve');
  await page.waitForFunction(() => window.ReviewLayoutLog.some((entry) => entry.hook === 'sent'));
  entries = await take();
  const sent = hooks(entries, 'sent')[0];
  check('sent gets the page answer', sent.answer.ok === true && sent.answer.decision === 'APPROVED', sent.answer);
  const shown = await page.evaluate(() => ({
    sentTag: !document.getElementById('sent').hidden,
    message: document.getElementById('bar-msg').textContent,
  }));
  check('hooks that throw after the reply do not turn it into a failed submit',
    shown.sentTag && shown.message.startsWith('Reply sent') && !shown.message.includes('stay on this page'), shown);
  const hookErrors = errors.filter((text) => /ReviewLayout\.(refresh|sent) failed/.test(text));
  check('each hook that throws is logged with console.error',
    hookErrors.some((text) => text.includes('ReviewLayout.sent failed'))
      && hookErrors.some((text) => text.includes('ReviewLayout.refresh failed')), errors);
  errors.splice(0, errors.length, ...errors.filter((text) => !hookErrors.includes(text)));
  check('isSent() is true after the reply', await page.evaluate(() => window.ReviewLayoutApi.isSent()));
  await exited;
  check('the reply keeps the review-page format', /^Decision: APPROVED$/m.test(output)
    && /^4\. Section "Blocks", code "def probe\(\):/m.test(output) && /quote "probe" \(line \d+\)/.test(output), output);
  check('the browser shows no error', errors.length === 0, errors);
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
