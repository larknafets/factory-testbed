const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t, seed) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  if (seed) fs.writeFileSync(dataFile, JSON.stringify(seed));
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
}

function post(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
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

test('GET / serves the HTML page with a list, a form and a script using the API', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<h1>Tasks<\/h1>/);
  assert.match(html, /<ul\b/);
  assert.match(html, /<form\b/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'page has an inline script');
  assert.match(script[1], /fetch\('\/api\/tasks',[\s\S]*?method: 'POST'/);
  assert.match(script[1], /fetch\('\/api\/tasks'\)/);
});

test('POST /api/tasks answers 201 with the stored id and title', async (t) => {
  const { base } = await start(t);
  const res = await post(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.strictEqual(task.title, 'Buy milk');
  assert.strictEqual(typeof task.id, 'number');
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

test('POST /api/tasks gives the new task an id different from existing ones', async (t) => {
  const { base } = await start(t, [{ id: 1, title: 'a' }, { id: 2, title: 'b' }]);
  const task = await (await post(base, { title: 'c' })).json();
  assert.strictEqual(typeof task.id, 'number');
  assert.ok(![1, 2].includes(task.id));
});

test('GET /api/tasks lists tasks in insertion order', async (t) => {
  const { base } = await start(t, [
    { id: 1, title: 'first' },
    { id: 2, title: 'second' },
    { id: 3, title: 'third' },
  ]);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((x) => x.title), ['first', 'second', 'third']);
});
