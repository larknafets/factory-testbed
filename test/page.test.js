const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

function post(base, title) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
}

// Runs the inline page script against a minimal fake DOM, with fetch
// resolving relative URLs against the real test server.
function runPage(html, base, requests) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const listeners = {};
  const list = {
    children: [],
    set innerHTML(v) { this.children = []; },
    append(el) { this.children.push(el); },
  };
  const input = { value: '' };
  const form = { addEventListener: (type, fn) => (listeners[type] = fn) };
  const elements = { list, title: input, form };
  const document = {
    getElementById: (id) => elements[id],
    createElement: () => ({ textContent: '' }),
  };
  const fetchFn = (url, opts = {}) => {
    requests.push({ url, ...opts });
    return fetch(new URL(url, base), opts);
  };
  vm.runInNewContext(script, { document, fetch: fetchFn });
  return {
    titles: () => list.children.map((li) => li.textContent),
    input,
    submit: () => listeners.submit({ preventDefault() {} }),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 100));

test('GET / serves a page with a task list and a form wired to /api/tasks', async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<ul id="list">/);
  assert.match(html, /<form id="form">/);
  assert.match(html, /\/api\/tasks/);
});

test('the page lists the titles of all stored tasks', async (t) => {
  const base = await start(t);
  await post(base, 'Buy milk');
  await post(base, 'Walk dog');
  const html = await (await fetch(`${base}/`)).text();
  const page = runPage(html, base, []);
  await settle();
  assert.deepStrictEqual(page.titles(), ['Buy milk', 'Walk dog']);
});

test('submitting the form POSTs the title as JSON and lists the new task', async (t) => {
  const base = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  const requests = [];
  const page = runPage(html, base, requests);
  await settle();
  assert.deepStrictEqual(page.titles(), []);

  page.input.value = 'Buy milk';
  await page.submit();
  await settle();

  const sent = requests.find((r) => r.method === 'POST');
  assert.strictEqual(sent.url, '/api/tasks');
  assert.strictEqual(sent.headers['Content-Type'], 'application/json');
  assert.deepStrictEqual(page.titles(), ['Buy milk']);
  assert.strictEqual(page.input.value, '');
  const stored = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(stored.map((x) => x.title), ['Buy milk']);
});
