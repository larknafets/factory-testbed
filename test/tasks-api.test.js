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
  return `http://127.0.0.1:${server.address().port}`;
}

function post(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

test('POST /api/tasks answers 201 with the stored id and title', async (t) => {
  const base = await start(t);
  const res = await post(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks gives each task a unique id', async (t) => {
  const base = await start(t);
  const a = await (await post(base, JSON.stringify({ title: 'A' }))).json();
  const b = await (await post(base, JSON.stringify({ title: 'B' }))).json();
  assert.notStrictEqual(a.id, b.id);
});

test('POST /api/tasks without a title field answers 400', async (t) => {
  const base = await start(t);
  const res = await post(base, JSON.stringify({ name: 'Buy milk' }));
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks with a blank title answers 400', async (t) => {
  const base = await start(t);
  const res = await post(base, JSON.stringify({ title: '   ' }));
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks with a non-JSON body answers 400', async (t) => {
  const base = await start(t);
  const res = await post(base, 'not json');
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists tasks in the order they were added', async (t) => {
  const base = await start(t);
  for (const title of ['first', 'second', 'third']) await post(base, JSON.stringify({ title }));
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((x) => x.title), ['first', 'second', 'third']);
});
