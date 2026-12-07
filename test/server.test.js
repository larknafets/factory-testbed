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

test('POST /api/tasks rejects an empty title', async (t) => {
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

function post(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /api/tasks answers 201 with the stored id and title', async (t) => {
  const { base } = await start(t);
  const res = await post(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.strictEqual(task.title, 'Buy milk');
  assert.ok(task.id !== undefined && task.id !== null);
});

test('POST /api/tasks without a title answers 400', async (t) => {
  const { base } = await start(t);
  const res = await post(base, {});
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks with a whitespace-only title answers 400', async (t) => {
  const { base } = await start(t);
  const res = await post(base, { title: ' \t\n ' });
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks gives every task a unique id', async (t) => {
  const { base } = await start(t);
  const ids = [];
  for (const title of ['a', 'b', 'c']) ids.push((await (await post(base, { title })).json()).id);
  assert.strictEqual(new Set(ids).size, 3);
});

test('GET /api/tasks lists tasks in insertion order', async (t) => {
  const { base } = await start(t);
  for (const title of ['first', 'second', 'third']) await post(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((x) => x.title), ['first', 'second', 'third']);
});

test('GET / serves the page with the list, the form and a script that posts and reloads', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<ul id="list">/);
  assert.match(html, /<form id="form">/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'page has an inline script');
  assert.match(script[1], /fetch\('\/api\/tasks',\s*\{\s*method: 'POST'/);
  assert.match(script[1], /fetch\('\/api\/tasks'\)/);
  assert.match(script[1], /input\.value = '';\s*load\(\)/);
});
