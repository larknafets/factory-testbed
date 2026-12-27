const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
}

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
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const elements = {};
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) elements[id] = element();
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => elements[id] ?? null, createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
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
  for (const title of ['Walk dog', 'Buy milk']) {
    await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  }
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
