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

function postRaw(base, body) {
  return fetch(`${base}/api/tasks`, { method: 'POST', body });
}

test('POST /api/tasks answers 201 with the id and title of the stored task', async (t) => {
  const { base } = await start(t);
  const res = await postRaw(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await postRaw(base, JSON.stringify({}));
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects invalid JSON', async (t) => {
  const { base } = await start(t);
  const res = await postRaw(base, '{not json');
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists tasks with ids in insertion order', async (t) => {
  const { base } = await start(t, [
    { id: 1, title: 'First' },
    { id: 2, title: 'Second' },
    { id: 3, title: 'Third' },
  ]);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'First' },
    { id: 2, title: 'Second' },
    { id: 3, title: 'Third' },
  ]);
});

test('GET / page has an add form with an input and a submit button', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<form[^>]*>[\s\S]*<input[\s\S]*<button[\s\S]*<\/form>/);
});

test('GET / page has a list element for the task titles', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<ul[^>]*id="list"/);
});

test('GET / page script fetches /api/tasks to fill the list', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /fetch\('\/api\/tasks'\)/);
});

test('GET / page script POSTs new tasks to /api/tasks', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /fetch\('\/api\/tasks',\s*\{\s*method:\s*'POST'/);
});
