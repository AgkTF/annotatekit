#!/usr/bin/env node
/* Check of the layout hooks, the plugins, and the default host in a real browser. It serves
   tests/layout-probe/plan.md with the probe host (tests/layout-probe/serve.py), drives the page with
   Playwright, and prints PASS or FAIL for each check. Then it serves the same file with the
   engine's default host.js and a slow delivery that fails once. Exit 0 when all pass, 1 otherwise.

   Usage: node tests/layout-check.mjs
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

// Start serve.py; resolve its URL, and keep its output and its exit.
async function serve(...args) {
  const server = spawn('python3', [join(probe, 'serve.py'), join(probe, 'plan.md'), ...args], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const run = { server, output: '' };
  run.exited = new Promise((resolve) => server.on('exit', resolve));
  run.url = await new Promise((resolve, reject) => {
    server.stdout.on('data', (chunk) => {
      run.output += chunk;
      const match = run.output.match(/^Review page: (\S+)$/m);
      if (match) resolve(match[1]);
    });
    server.on('exit', () => reject(new Error('serve.py exited before it printed the URL')));
  });
  return run;
}

// A page that collects its errors: uncaught ones and console.error.
async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(url);
  return { page, errors };
}

const probeRun = await serve();
const browser = await playwright.chromium.launch();
try {
  const { page, errors } = await openPage(browser, probeRun.url);
  await page.waitForFunction(() => (window.probeLog || []).some((entry) => entry.hook === 'ready'));

  // Take the log entries since the last call.
  const take = () => page.evaluate(() => window.probeLog.splice(0));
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
  check('ready: three boxes, the version, and not sent', ready[0].boxes === 3 && /^[0-9a-f]{12}$/.test(ready[0].version) && ready[0].sent === false, ready[0]);

  // The plugins: each member is called, in its place.
  const plugin = await page.evaluate(() => window.probePlugin.slice());
  const members = (name) => plugin.filter((entry) => entry.member === name);
  check('plugin kind gets the intro and the document, and names the app bar',
    members('kind').length === 1 && members('kind')[0].h1 === 'Plan: layout probe' && members('kind')[0].file === 'plan.md'
      && await page.evaluate(() => document.getElementById('kind-tag').textContent === 'Probe'
        && document.getElementById('kind-tag').className === 'kind-tag tone-info'), plugin);
  check('plugin masthead gets the kind; with no value the page builds its plain header card',
    members('masthead').length === 1 && members('masthead')[0].kind === 'Probe'
      && await page.evaluate(() => document.querySelector('.masthead .mast-kind').textContent === 'Probe'
        && document.querySelectorAll('.masthead .meta-row').length === 2 && !document.querySelector('.masthead .pill')), plugin);
  check('plugin sectionBody is called for each section',
    JSON.stringify(members('sectionBody').map((entry) => entry.heading)) === JSON.stringify(['Blocks', 'Second section', 'Groups']), plugin);
  check('plugin code is called after the highlight plugin, for each code block',
    members('code').length === 2 && members('code')[0].language === 'python' && members('code')[0].highlighted
      && members('code')[1].language === 'text', members('code'));
  check('plugin decorate runs after the anchors', members('decorate').length >= 3
    && members('decorate').some((entry) => entry.anchored > 0), members('decorate'));
  check('plugin ready runs before layout ready', members('ready').length === 1 && members('ready')[0].boxes === 3
    && members('ready')[0].layoutReady === false, members('ready'));
  check('plugin styles load after layout.css', await page.evaluate(() => {
    const hrefs = Array.from(document.querySelectorAll('link[rel=stylesheet]')).map((link) => link.getAttribute('href'));
    return JSON.stringify(hrefs) === JSON.stringify(['page.css', 'layout.css', 'probe.css'])
      && getComputedStyle(document.querySelector('.probe-label')).color === 'rgb(1, 2, 3)';
  }));
  check('host text sets the reply lead', await page.evaluate(() => document.querySelector('.reply-lead').textContent === 'Probe lead.'));
  check('host actions build the buttons', await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('#buttons button')).map((node) => node.id + ':' + node.className);
    return JSON.stringify(buttons) === JSON.stringify(['general-jump:btn btn-ghost', 'approve:btn btn-approve'])
      && !document.getElementById('approve').disabled;
  }));

  // A group: an anchor at the top level of a group body gets a button, and a quote leaves out chrome.
  const group = await page.evaluate(() => {
    const body = document.querySelector('#s3 [data-group-body]');
    const paragraph = body.querySelector(':scope > p');
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#s3 .section-body'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return { paragraphButton: !!paragraph.querySelector('.abtn'), anchorBlock: paragraph.classList.contains('anchor-block') };
  });
  check('a paragraph at the top level of a group body gets a button', group.paragraphButton && group.anchorBlock, group);
  await page.evaluate(() => document.querySelector('.sel-btn').click());
  entries = await take();
  const groupQuote = hooks(entries, 'place')[0];
  const quoteText = await page.evaluate(() => window.probeApi.model.list(2)[0].anchor.text);
  check('a quote leaves out data-chrome text', groupQuote && groupQuote.kind === 'quote' && !quoteText.includes('LABEL')
    && quoteText.startsWith('A paragraph in a group.'), quoteText);
  await page.keyboard.press('Escape');
  await take();

  // A ready hook that throws is logged, and the page stays built.
  const second = await openPage(browser, probeRun.url + '#throw=ready');
  await second.page.waitForFunction(() => window.probeLog.some((entry) => entry.hook === 'ready'));
  const built = await second.page.evaluate(() => ({
    statusHidden: document.getElementById('status').hidden,
    fileName: document.getElementById('file-name').textContent,
  }));
  check('a ready hook that throws is logged, and the page stays built',
    built.statusHidden && built.fileName === 'plan.md' && second.errors.length === 1
      && second.errors[0].includes('layout.ready failed'), { built, errors: second.errors });
  await second.page.close();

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
    model: window.probeApi.model.list(0).map((comment) => comment.anchor.kind),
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
  await page.evaluate(() => { window.probeControl.replace = { place: true, open: true }; });
  await clickAnchor('s2', 'paragraph');
  const replaced = await page.evaluate(() => {
    const comment = window.probeApi.model.list(1).find((item) => item.anchor);
    const result = {
      inLane: document.getElementById('probe-lane').contains(comment.view.card),
      inNotes: document.getElementById('s2-notes').contains(comment.view.card),
      focus: document.activeElement === comment.view.area,
    };
    window.probeControl.replace = {};
    window.probeApi.closeNote(comment, false);
    return result;
  });
  check('place returning true: the layout placed the card, not the page', replaced.inLane && !replaced.inNotes, replaced);
  check('open returning true: the page does not move the focus', !replaced.focus, replaced);
  await take();

  // sent: the page answer, after the reply. The refresh and sent hooks throw: the page still
  // shows the reply as sent, and logs each error.
  await page.evaluate(() => { window.probeControl.throws = new Set(['refresh', 'sent']); });
  await page.click('#approve');
  await page.waitForFunction(() => window.probeLog.some((entry) => entry.hook === 'sent'));
  entries = await take();
  const sent = hooks(entries, 'sent')[0];
  check('sent gets the page answer', sent.answer.ok === true && sent.answer.decision === 'APPROVED', sent.answer);
  const shown = await page.evaluate(() => ({
    sentTag: !document.getElementById('sent').hidden,
    message: document.getElementById('bar-msg').textContent,
    receipt: Array.from(document.querySelectorAll('#receipt p')).map((node) => node.className + ':' + node.textContent),
    tone: document.getElementById('receipt').className,
  }));
  check('hooks that throw after the reply do not turn it into a failed submit',
    shown.sentTag && shown.message === 'Probe bar.' && !shown.message.includes('stay on this page'), shown);
  check('plugin receipt gives the tone, the lines, and the bar message', shown.tone === 'receipt tone-warning'
    && JSON.stringify(shown.receipt) === JSON.stringify([':Probe receipt.', 'warn:Probe warning.']), shown);
  const hookErrors = errors.filter((text) => /layout\.(refresh|sent) failed/.test(text));
  check('each hook that throws is logged with console.error',
    hookErrors.some((text) => text.includes('layout.sent failed'))
      && hookErrors.some((text) => text.includes('layout.refresh failed')), errors);
  errors.splice(0, errors.length, ...errors.filter((text) => !hookErrors.includes(text)));
  check('isSent() is true after the reply', await page.evaluate(() => window.probeApi.isSent()));
  await probeRun.exited;
  check('the reply has the fields of the action and the comments in page order', /^Decision: APPROVED$/m.test(probeRun.output)
    && /^4\. Section "Blocks", code "def probe\(\):/m.test(probeRun.output) && /quote "probe" \(line \d+\)/.test(probeRun.output), probeRun.output);
  check('the browser shows no error', errors.length === 0, errors);
  await page.close();

  // The default host: no plugin, a plain header card, and one Send button.
  const plainRun = await serve('--plain', '--slow');
  const plain = await openPage(browser, plainRun.url);
  await plain.page.waitForFunction(() => document.getElementById('status').hidden);
  const view = await plain.page.evaluate(() => ({
    kind: document.getElementById('kind-tag').textContent,
    mastKind: document.querySelector('.masthead .mast-kind').textContent,
    title: document.querySelector('.masthead .mast-title').textContent,
    meta: Array.from(document.querySelectorAll('.masthead .meta-row')).map((row) => row.textContent),
    plainHeader: !document.querySelector('.masthead .pill, .masthead .facts, .masthead .is-warning'),
    buttons: Array.from(document.querySelectorAll('#buttons button')).map((node) => node.id + ':' + node.className + ':' + node.textContent),
    sendDisabled: document.getElementById('send').disabled,
    highlighted: document.querySelectorAll('code.hljs').length,
    links: Array.from(document.querySelectorAll('link[rel=stylesheet]')).map((link) => link.getAttribute('href')),
    lead: document.querySelector('.reply-lead').textContent,
  }));
  check('default host: a plain header card', view.kind === 'Document' && view.mastKind === 'Document'
    && view.title === 'Plan: layout probe' && view.plainHeader
    && JSON.stringify(view.meta) === JSON.stringify(['Statusdraft', 'Branchfeat/layout-probe']), view);
  check('default host: one Send button, disabled with no comment', JSON.stringify(view.buttons)
    === JSON.stringify(['general-jump:btn btn-ghost:General comment', 'send:btn btn-send:Send']) && view.sendDisabled, view);
  check('default host: no plugin styles and no syntax colors', view.highlighted === 0
    && JSON.stringify(view.links) === JSON.stringify(['page.css', 'layout.css']), view);
  check('default host: the default reply lead', view.lead === 'Your section comments and this general comment go with your reply.', view);
  await plain.page.fill('#general', 'A general comment.');
  const enabled = await plain.page.evaluate(() => !document.getElementById('send').disabled);
  check('default host: Send is enabled by a comment', enabled);

  // A slow send that fails: the fields are locked during it, and open again after it.
  await plain.page.click('#s1 .cbtn');
  await plain.page.keyboard.type('A section comment.');
  const fields = () => plain.page.evaluate(() => {
    const area = document.querySelector('#s1-note-text');
    const general = document.getElementById('general');
    return {
      comment: area.value,
      general: general.value,
      commentReadOnly: area.readOnly,
      generalReadOnly: general.readOnly,
      removeDisabled: Array.from(document.querySelectorAll('#s1-note button'))
        .find((node) => node.textContent === 'Remove').disabled,
      sending: document.getElementById('send').disabled && document.getElementById('bar-msg').hidden,
    };
  });
  const typeAtEnd = async (text) => {
    for (const selector of ['#s1-note-text', '#general']) {
      await plain.page.focus(selector);
      await plain.page.keyboard.press('End');
      await plain.page.keyboard.type(text);
    }
  };
  await plain.page.click('#send');
  await typeAtEnd(' During.');
  const during = await fields();
  check('default host: during a send, the comment field and the general comment take no text', during.sending
    && during.comment === 'A section comment.' && during.general === 'A general comment.'
    && during.commentReadOnly && during.generalReadOnly, during);
  check('default host: during a send, Remove is disabled', during.sending && during.removeDisabled, during);
  await plain.page.waitForFunction(() => !document.getElementById('bar-msg').hidden);
  const message = await plain.page.evaluate(() => document.getElementById('bar-msg').textContent);
  check('default host: a failed send keeps the page open with the error',
    message === 'The probe refused the first reply. Your comments stay on this page.', message);
  await typeAtEnd(' After.');
  const after = await fields();
  check('default host: after a failed send, the fields are editable again', !after.commentReadOnly
    && !after.generalReadOnly && !after.removeDisabled && after.comment.endsWith(' After.')
    && after.general.endsWith(' After.'), after);
  await plain.page.click('#send');
  await plain.page.waitForFunction(() => !document.getElementById('sent').hidden);
  const receipt = await plain.page.evaluate(() => ({
    lines: Array.from(document.querySelectorAll('#receipt p')).map((node) => node.textContent),
    bar: document.getElementById('bar-msg').textContent,
  }));
  check('default host: the default receipt names the target', JSON.stringify(receipt.lines) === JSON.stringify([
    'Sent to the agent that waits for this page.', 'You can close this tab.'])
    && receipt.bar === 'Reply sent to the agent that waits for this page. You can close this tab.', receipt);
  const locked = await fields();
  check('default host: after the reply, the fields are read-only and Remove is disabled',
    locked.commentReadOnly && locked.generalReadOnly && locked.removeDisabled, locked);
  await plainRun.exited;
  check('default host: the reply has no decision field and the text typed after the failed send',
    /^Decision: SENT$/m.test(plainRun.output)
      && /^1\. Section "Blocks": A section comment\. After\.$/m.test(plainRun.output)
      && /^2\. General: A general comment\. After\.$/m.test(plainRun.output), plainRun.output);
  // The browser logs the refused send itself.
  check('default host: the browser shows no error but the refused send',
    plain.errors.length === 1 && plain.errors[0].includes('502'), plain.errors);
} finally {
  await browser.close();
  probeRun.server.kill();
}
process.exit(failed ? 1 : 0);
