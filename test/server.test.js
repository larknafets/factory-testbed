const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

function newDataFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
}

async function start(t, dataFile = newDataFile()) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
}

async function addTask(base, title) {
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  assert.strictEqual(res.status, 201);
}

// Runs the script of the served page against the server, with only the parts of the DOM it uses.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const element = (tag) => ({
    tag,
    children: [],
    listeners: {},
    value: '',
    textContent: '',
    set innerHTML(v) { assert.strictEqual(v, ''); this.children = []; },
    append(child) { this.children.push(child); },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  });
  const byId = {};
  for (const [, tag, id] of html.matchAll(/<(\w+) id="(\w+)"/g)) byId[id] = element(tag);
  vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], {
    document: { getElementById: (id) => byId[id], createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { html, byId };
}

// The page loads and reloads its list without telling anyone, so wait for the expected titles.
async function assertListed(page, titles) {
  const shown = () => page.byId.list.children.map((li) => li.textContent);
  for (let i = 0; i < 200 && shown().join('\n') !== titles.join('\n'); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(shown(), titles);
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

test('POST /api/tasks adds a task and GET /api/tasks lists it', async (t) => {
  const { base } = await start(t);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
  const res = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Buy milk' }),
  });
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.ok(Number.isInteger(task.id));
  assert.strictEqual(task.title, 'Buy milk');
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [task]);
});

test('POST /api/tasks rejects an empty title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title: '  ' }) });
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({}) });
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists several tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) {
    await addTask(base, title);
  }
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((task) => task.title), ['Walk dog', 'Buy milk', 'Call mum']);
});

test('a second server on the same data file lists an added task', async (t) => {
  const dataFile = newDataFile();
  await addTask((await start(t, dataFile)).base, 'Buy milk');
  const { base } = await start(t, dataFile);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((task) => task.title), ['Buy milk']);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('the page shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk']) {
    await addTask(base, title);
  }
  const page = await openPage(base);
  assert.strictEqual(page.byId.list.tag, 'ul');
  await assertListed(page, ['Walk dog', 'Buy milk']);
  assert.deepStrictEqual(page.byId.list.children.map((li) => li.tag), ['li', 'li']);
});

test('the form on the page adds a task that is still there later', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base);
  assert.match(page.html, /<form id="form">.*<input id="title".*<button>Add<\/button><\/form>/);
  page.byId.title.value = 'Buy milk';
  let prevented = false;
  await page.byId.form.listeners.submit({ preventDefault: () => (prevented = true) });
  assert.ok(prevented, 'the browser must not reload the page on submit');
  await assertListed(page, ['Buy milk']);
  assert.strictEqual(page.byId.title.value, '');
  await assertListed(await openPage(base), ['Buy milk']);
});
