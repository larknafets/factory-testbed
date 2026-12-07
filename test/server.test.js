const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t, seed, rawContent) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  if (seed) fs.writeFileSync(dataFile, JSON.stringify(seed));
  if (rawContent) fs.writeFileSync(dataFile, rawContent);
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { dataFile, base: `http://127.0.0.1:${server.address().port}` };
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

function post(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await post(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks without a title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, JSON.stringify({}))).status, 400);
});

test('POST /api/tasks with a blank title answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, JSON.stringify({ title: '   ' }))).status, 400);
});

test('POST /api/tasks with malformed JSON answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, '{"title": ')).status, 400);
});

test('POST /api/tasks with a JSON null body answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, 'null')).status, 400);
});

for (const [name, body] of [['a number', 123], ['an array', ['a']], ['an object', {}], ['a boolean', true]]) {
  test(`POST /api/tasks with ${name} as title answers 400`, async (t) => {
    const { base } = await start(t);
    assert.strictEqual((await post(base, JSON.stringify({ title: body }))).status, 400);
  });
}

test('POST /api/tasks with a JSON array body answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await post(base, '[]')).status, 400);
});

test('GET /api/tasks lists tasks in insertion order with distinct ids', async (t) => {
  const { base } = await start(t, [
    { id: 1, title: 'one' },
    { id: 2, title: 'two' },
    { id: 3, title: 'three' },
  ]);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  const list = await res.json();
  assert.deepStrictEqual(list.map((x) => x.title), ['one', 'two', 'three']);
  assert.strictEqual(new Set(list.map((x) => x.id)).size, 3);
});

test('GET /api/tasks lists tasks already stored in the data file', async (t) => {
  const { base } = await start(t, [{ id: 1, title: 'Keep me' }]);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'Keep me' }]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('GET / serves the form, the list and the tasks API calls', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const part of ['<form id="form">', '<ul id="list">', '/api/tasks', 'POST', 'application/json']) {
    assert.ok(html.includes(part), `page should contain ${part}`);
  }
});

test('POST /api/tasks keeps a corrupt data file and answers 500', async (t) => {
  const { base, dataFile } = await start(t, null, 'not json{');
  const res = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Buy milk' }),
  });
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), 'not json{');
  assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
});
