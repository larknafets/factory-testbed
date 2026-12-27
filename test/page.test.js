const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const { start, addTasks } = require('../test-support/app');

function element() {
  const listeners = {};
  return {
    value: '',
    textContent: '',
    children: [],
    set innerHTML(html) { this.children = []; },
    append(child) { this.children.push(child); },
    addEventListener(type, listener) { listeners[type] = listener; },
    dispatch(type, event) { return listeners[type](event); },
  };
}

// Loads the page and runs its script against the real server, with just
// enough of a DOM for it, because there is no browser without a dependency.
async function openPage(base, onRequest = () => {}) {
  const html = await (await fetch(`${base}/`)).text();
  const elements = {};
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) elements[id] = element();
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => elements[id] ?? null, createElement: element },
    fetch: (url, options) => {
      onRequest(options?.method ?? 'GET');
      return fetch(new URL(url, base), options);
    },
  });
  return { html, elements };
}

async function assertListed(page, titles) {
  const listed = () => page.elements.list.children.map((li) => li.textContent);
  for (let i = 0; i < 200 && listed().join('\n') !== titles.join('\n'); i++) await sleep(10);
  assert.deepStrictEqual(listed(), titles);
}

test('GET / shows the titles of the stored tasks as a list', async (t) => {
  const { base } = await start(t);
  await addTasks(base, ['Walk dog', 'Buy milk']);
  const page = await openPage(base);
  assert.match(page.html, /<ul id="list">/);
  await assertListed(page, ['Walk dog', 'Buy milk']);
});

test('the form on the page adds a task that is still listed on the next visit', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base);
  assert.match(page.html, /<form id="form"><input id="title"[^>]*><button>Add<\/button><\/form>/);

  page.elements.title.value = 'Buy milk';
  const preventDefault = t.mock.fn();
  await page.elements.form.dispatch('submit', { preventDefault });
  assert.strictEqual(preventDefault.mock.callCount(), 1, 'the browser would reload the page');

  await assertListed(page, ['Buy milk']);
  assert.strictEqual(page.elements.title.value, '');
  await assertListed(await openPage(base), ['Buy milk']);
});

test('the form keeps the typed title when the task cannot be saved', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  const page = await openPage(base);
  await sleep(200);
  fs.writeFileSync(dataFile, 'not json');

  page.elements.title.value = 'Buy milk';
  await page.elements.form.dispatch('submit', { preventDefault() {} });

  assert.strictEqual(page.elements.title.value, 'Buy milk');
});

test('the page runs without a script error when the tasks cannot be loaded', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, 'not json');
  const page = await openPage(base);
  // A rejection in the page script fails this test while it is still waiting.
  await sleep(200);
  assert.deepStrictEqual(page.elements.list.children, []);
});

test('a filled list stays when saving or reloading fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  await addTasks(base, ['Walk dog']);
  const stored = fs.readFileSync(dataFile, 'utf8');
  let breakReload = false;
  let brokenReloads = 0;
  const page = await openPage(base, (method) => {
    if (!breakReload || method !== 'GET') return;
    fs.writeFileSync(dataFile, 'not json');
    brokenReloads++;
  });
  await assertListed(page, ['Walk dog']);
  const submit = async (title) => {
    page.elements.title.value = title;
    await page.elements.form.dispatch('submit', { preventDefault() {} });
    await sleep(200);
  };

  fs.writeFileSync(dataFile, 'not json');
  await submit('Buy milk');
  await assertListed(page, ['Walk dog']);

  // The task is saved, but the list cannot be loaded again afterwards.
  fs.writeFileSync(dataFile, stored);
  breakReload = true;
  await submit('Call mum');
  assert.strictEqual(brokenReloads, 1);
  await assertListed(page, ['Walk dog']);
});

const submitTitle = async (page, title) => {
  page.elements.title.value = title;
  await page.elements.form.dispatch('submit', { preventDefault() {} });
};

test('the page says when a task cannot be added, until an add works', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base);

  await submitTitle(page, '   ');
  assert.strictEqual(page.elements.error.textContent, 'The task could not be added.');
  assert.strictEqual(page.elements.title.value, '   ');

  await submitTitle(page, 'Buy milk');
  assert.strictEqual(page.elements.error.textContent, '');
});

test('the page says when the server cannot be reached', async (t) => {
  const { base } = await start(t);
  let offline = false;
  const page = await openPage(base, () => {
    if (offline) throw new TypeError('fetch failed');
  });
  await sleep(200);
  offline = true;

  await submitTitle(page, 'Buy milk');

  assert.strictEqual(page.elements.error.textContent, 'The task could not be added.');
  assert.strictEqual(page.elements.title.value, 'Buy milk');
});

test('the page says when the tasks cannot be loaded', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, 'not json');
  const page = await openPage(base);
  await sleep(200);
  assert.strictEqual(page.elements.error.textContent, 'The tasks could not be loaded.');
});

test('the input has a label and a long title wraps', async (t) => {
  const { base } = await start(t);
  const { html } = await openPage(base);
  assert.match(html, /<input id="title"[^>]* aria-label="New task"/);
  assert.match(html, /li \{ overflow-wrap: anywhere; \}/);
});
