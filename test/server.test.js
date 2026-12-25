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
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile };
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
  return fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}

test('POST /api/tasks answers 201 with id and title and persists the task', async (t) => {
  const { base, dataFile } = await start(t);
  const res = await post(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.strictEqual(task.title, 'Buy milk');
  assert.strictEqual(typeof task.id, 'number');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(dataFile, 'utf8')), [task]);
});

test('POST /api/tasks without a title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, JSON.stringify({}))).status, 400);
});

test('POST /api/tasks with a whitespace-only title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, JSON.stringify({ title: ' \t ' }))).status, 400);
});

test('POST /api/tasks with invalid JSON answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, '{not json')).status, 400);
});

test('POST /api/tasks with a non-string title answers 400', async (t) => {
  const { base } = await start(t);
  for (const title of [5, ['a'], {}, true]) {
    assert.strictEqual((await post(base, JSON.stringify({ title }))).status, 400);
  }
});

test('GET /api/tasks answers 200 with an empty array when nothing is stored', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
});

test('GET /api/tasks returns tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['first', 'second', 'third']) await post(base, JSON.stringify({ title }));
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((x) => x.title), ['first', 'second', 'third']);
});

test('GET / serves a list for titles that is filled from GET /api/tasks', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<ul id="list">\s*<\/ul>/);
  assert.match(html, /fetch\('\/api\/tasks'\)/);
  assert.match(html, /getElementById\('list'\)/);
  assert.match(html, /textContent = t\.title/);
});

test('GET / serves a form whose submit posts the title as JSON to /api/tasks', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<form id="form">[\s\S]*<input id="title"[\s\S]*<button>[\s\S]*<\/form>/);
  assert.match(html, /getElementById\('form'\)\.addEventListener\('submit'/);
  const postCall = html.match(/fetch\('\/api\/tasks', \{ method: 'POST'.*\}\);/);
  assert.ok(postCall, 'page posts to /api/tasks');
  assert.match(postCall[0], /Content-Type['"]?: 'application\/json'/);
  assert.match(postCall[0], /JSON\.stringify\(\{ title: input\.value \}\)/);
});
