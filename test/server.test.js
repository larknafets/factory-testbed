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
  return fetch(`${base}/api/tasks`, { method: 'POST', body });
}

function postJson(base, value) {
  return post(base, JSON.stringify(value));
}

test('POST /api/tasks answers 201 with the stored task id and title', async (t) => {
  const { base } = await start(t);
  const res = await postJson(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks without a title answers 400', async (t) => {
  const { base } = await start(t);
  const res = await postJson(base, {});
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks with a whitespace-only title answers 400', async (t) => {
  const { base } = await start(t);
  const res = await postJson(base, { title: ' \t\n ' });
  assert.strictEqual(res.status, 400);
});

for (const [kind, title] of [['a number', 5], ['an array', ['a']], ['an object', { a: 1 }]]) {
  test(`POST /api/tasks with ${kind} as title answers 400`, async (t) => {
    const { base } = await start(t);
    const res = await postJson(base, { title });
    assert.strictEqual(res.status, 400);
  });
}

test('POST /api/tasks with a body that is not JSON answers 400', async (t) => {
  const { base } = await start(t);
  const res = await post(base, 'not json');
  assert.strictEqual(res.status, 400);
});

test('a rejected POST /api/tasks stores nothing', async (t) => {
  const { base, dataFile } = await start(t);
  await postJson(base, { title: '' });
  assert.strictEqual(fs.existsSync(dataFile), false);
});

test('GET /api/tasks answers 200 with a JSON array in insertion order', async (t) => {
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, JSON.stringify([
    { id: 1, title: 'first' },
    { id: 2, title: 'second' },
    { id: 3, title: 'third' },
  ]));
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'first' },
    { id: 2, title: 'second' },
    { id: 3, title: 'third' },
  ]);
});

test('GET / contains the task list element', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /<ul id="list">/);
});

test('GET / contains a form with a title input', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /<form[^>]*>\s*<input id="title"/);
});

test('GET / contains a script that posts to /api/tasks', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /fetch\('\/api\/tasks',\s*\{\s*method: 'POST'/);
});

test('POST /api/tasks trims the title it stores', async (t) => {
  const { base } = await start(t);
  const res = await postJson(base, { title: '  Buy milk ' });
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('tasks posted one after another list in the order added with distinct ids', async (t) => {
  const { base } = await start(t);
  await postJson(base, { title: 'b' });
  await postJson(base, { title: 'a' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'b' }, { id: 2, title: 'a' }]);
});
