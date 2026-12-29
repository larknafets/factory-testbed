const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

function newDataFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
}

async function start(t, dataFile = newDataFile()) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, server };
}

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function listTasks(base) {
  return (await fetch(`${base}/api/tasks`)).json();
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
  assert.deepStrictEqual(await listTasks(base), []);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await listTasks(base), []);
});

test('GET /api/tasks answers 200 with all tasks in the order they were added', async (t) => {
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

test('stored tasks stay available after a restart', async (t) => {
  const dataFile = newDataFile();
  const first = await start(t, dataFile);
  await addTask(first.base, { title: 'Buy milk' });
  first.server.closeAllConnections();
  await new Promise((r) => first.server.close(r));
  const second = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(second.base), [{ id: 1, title: 'Buy milk' }]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});
