const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile };
}

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function listTitles(base) {
  return (await (await fetch(`${base}/api/tasks`)).json()).map((task) => task.title);
}

// Runs the served page's script against the real server, with just enough DOM for it.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const element = (tag) => ({
    tag,
    value: '',
    textContent: '',
    children: [],
    listeners: {},
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, listener) { this.listeners[type] = listener; },
    set innerHTML(markup) { assert.strictEqual(markup, ''); this.children = []; },
  });
  const byId = new Map();
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) byId.set(id, element(tag));
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => byId.get(id) ?? null, createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { html, byId };
}

async function assertListItems(list, titles) {
  const shown = () => list.children.map((item) => item.textContent);
  for (let i = 0; i < 200 && shown().length < titles.length; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(shown(), titles);
  assert.ok(list.children.every((item) => item.tag === 'li'));
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks stores the title trimmed', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  Buy milk  ' });
  assert.strictEqual((await res.json()).title, 'Buy milk');
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, {});
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await listTitles(base), []);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await listTitles(base), []);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) await addTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('the page at / shows the titles as a list', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk']) await addTask(base, { title });
  const { byId } = await openPage(base);
  assert.strictEqual(byId.get('list').tag, 'ul');
  await assertListItems(byId.get('list'), ['Walk dog', 'Buy milk']);
});

test('the page at / has a form that adds a task', async (t) => {
  const { base } = await start(t);
  const { html, byId } = await openPage(base);
  assert.match(html, /<form id="form">.*<input id="title".*<button>Add<\/button><\/form>/);
  byId.get('title').value = 'Buy milk';
  let prevented = false;
  await byId.get('form').listeners.submit({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  assert.strictEqual(byId.get('title').value, '');
  assert.deepStrictEqual(await listTitles(base), ['Buy milk']);
  await assertListItems(byId.get('list'), ['Buy milk']);
});

test('POST /api/tasks rejects a title that is not a string', async (t) => {
  const { base } = await start(t);
  for (const title of [{}, 123, true, ['Buy milk']]) {
    assert.strictEqual((await addTask(base, { title })).status, 400, JSON.stringify(title));
  }
  assert.deepStrictEqual(await listTitles(base), []);
});

test('a damaged data file answers 500 and is not overwritten', async (t) => {
  const { base, dataFile } = await start(t);
  t.mock.method(console, 'error', () => {});
  for (const damaged of ['[{"id":1,"title":"Walk', '{}']) {
    fs.writeFileSync(dataFile, damaged);
    assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
    assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), damaged);
  }
});

test('a failing write answers 500 and the next add succeeds', async (t) => {
  const { base } = await start(t);
  t.mock.method(console, 'error', () => {});
  const write = t.mock.method(fs, 'writeFileSync', () => { throw new Error('disk full'); });
  assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 500);
  write.mock.restore();
  assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 201);
});

test('POST /api/tasks keeps a character split between two chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Käse' }));
  const cut = body.indexOf(0xc3) + 1;
  const task = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/tasks`, { method: 'POST' }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve(JSON.parse(raw)));
    });
    req.on('error', reject);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 50);
  });
  assert.strictEqual(task.title, 'Käse');
});

test('POST /api/tasks answers 413 to a body over 64 KiB', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: 'a'.repeat(64 * 1024) });
  assert.strictEqual(res.status, 413);
  assert.deepStrictEqual(await listTitles(base), []);
});

test('the form keeps the typed title when adding fails', async (t) => {
  const { base } = await start(t);
  const { byId } = await openPage(base);
  t.mock.method(console, 'error', () => {});
  t.mock.method(fs, 'writeFileSync', () => { throw new Error('disk full'); });
  byId.get('title').value = 'Buy milk';
  await byId.get('form').listeners.submit({ preventDefault: () => {} });
  assert.strictEqual(byId.get('title').value, 'Buy milk');
});

test('the page at / wraps a long title without spaces', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /li \{ overflow-wrap: anywhere; \}/);
});
