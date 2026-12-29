const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const { createServer } = require('../server');

// Just enough DOM for the page script. Only ids present in the served markup exist.
function createElement(tag) {
  const listeners = {};
  let text = '';
  return {
    tag,
    value: '',
    children: [],
    get textContent() { return text; },
    set textContent(v) { text = String(v); this.children = []; },
    set innerHTML(v) {
      assert.strictEqual(v, '', 'the fake DOM only supports clearing innerHTML');
      this.textContent = '';
    },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, fn) { listeners[type] = fn; },
    dispatch(type, event) { return listeners[type]?.(event); },
  };
}

// Serves the page, runs its script against the fake DOM and the real API.
async function openPage(t, titles = []) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const title of titles) {
    await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  }

  const html = await (await fetch(`${base}/`)).text();
  const elements = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) elements[id] = createElement(tag);
  const document = { getElementById: (id) => elements[id] ?? null, createElement };
  const [, script] = html.match(/<script>([\s\S]*?)<\/script>/);
  vm.runInNewContext(script, { document, fetch: (url, options) => fetch(new URL(url, base), options) });

  const items = () => elements.list.children.map((c) => [c.tag, c.textContent]);
  return { base, html, elements, items };
}

// The page script does not expose its pending work, so wait for the visible result.
async function eventually(check) {
  for (let i = 0; i < 200; i++) {
    try { return check(); } catch { await sleep(10); }
  }
  return check();
}

test('the page shows the stored titles as a list', async (t) => {
  const { elements, items } = await openPage(t, ['Walk dog', '<b>Buy milk</b>']);
  assert.strictEqual(elements.list.tag, 'ul');
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog'], ['li', '<b>Buy milk</b>']]));
});

test('submitting the form on the page adds a task', async (t) => {
  const { base, html, elements, items } = await openPage(t, ['Walk dog']);
  const [, form] = html.match(/<form id="form">([\s\S]*?)<\/form>/);
  assert.match(form, /<input id="title"/);
  // a button submits its form unless its type says otherwise
  assert.match(form, /<button(?![^>]*\stype="(button|reset)")[\s>]/);
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog']]));

  elements.title.value = 'Buy milk';
  let prevented = false;
  await elements.form.dispatch('submit', { preventDefault: () => (prevented = true) });

  assert.ok(prevented, 'the browser must not reload the page');
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog'], ['li', 'Buy milk']]));
  assert.strictEqual(elements.title.value, '');
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
  ]);
});
