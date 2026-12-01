const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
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
  assert.strictEqual((await res.json()).title, 'Buy milk');
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title: '  ' }) });
  assert.strictEqual(res.status, 400);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

async function add(base, body) {
  return fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}

test('POST /api/tasks answers 201 with id and title', async (t) => {
  const { base } = await start(t);
  const res = await add(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.strictEqual(task.title, 'Buy milk');
  assert.ok(Number.isInteger(task.id));
});

test('POST /api/tasks without a title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await add(base, JSON.stringify({}))).status, 400);
});

test('POST /api/tasks with an empty title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await add(base, JSON.stringify({ title: '' }))).status, 400);
});

test('POST /api/tasks with invalid JSON answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await add(base, 'not json')).status, 400);
});

test('POST /api/tasks trims the title', async (t) => {
  const { base } = await start(t);
  const res = await add(base, JSON.stringify({ title: '  Buy milk  ' }));
  assert.strictEqual((await res.json()).title, 'Buy milk');
});

test('two added tasks get different integer ids', async (t) => {
  const { base } = await start(t);
  const a = await (await add(base, JSON.stringify({ title: 'A' }))).json();
  const b = await (await add(base, JSON.stringify({ title: 'B' }))).json();
  assert.ok(Number.isInteger(a.id) && Number.isInteger(b.id));
  assert.notStrictEqual(a.id, b.id);
});

test('GET /api/tasks answers 200 with an empty array when none exist', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
});

test('GET /api/tasks lists tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['first', 'second', 'third']) await add(base, JSON.stringify({ title }));
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['first', 'second', 'third']);
});

test('GET / page has a task list and an add form', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<form[^>]*id="form"/);
  assert.match(html, /<ul[^>]*id="list"/);
  assert.match(html, /fetch\('\/api\/tasks'/);
});

test('POST /api/tasks with a non-string title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await add(base, JSON.stringify({ title: 5 }))).status, 400);
});
