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

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getPage(base) {
  return (await fetch(`${base}/`)).text();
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

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, {});
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Water plants', 'Buy milk', 'Answer mail']) await addTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Water plants' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Answer mail' },
  ]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('the page at / shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  const html = await getPage(base);
  assert.match(html, /<ul id="list">/);
  assert.match(html, /fetch\('\/api\/tasks'\)/);
  assert.match(html, /createElement\('li'\)/);
  assert.match(html, /li\.textContent = t\.title/);
});

test('the page at / has a form that adds a task', async (t) => {
  const { base } = await start(t);
  const html = await getPage(base);
  assert.match(html, /<form id="form"><input id="title"[^>]*><button>Add<\/button><\/form>/);
  assert.match(html, /addEventListener\('submit'/);
  assert.match(html, /fetch\('\/api\/tasks', \{ method: 'POST'/);
});
