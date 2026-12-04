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

async function addTask(base, title) {
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  return res.json();
}

function patch(base, id, body) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
}

test('PATCH /api/tasks/<id> sets done to true and false', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  let res = await patch(base, task.id, { done: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: task.id, title: 'A', done: true });
  res = await patch(base, task.id, { done: false });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: task.id, title: 'A', done: false });
});

test('PATCH /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await patch(base, 99, { done: true })).status, 404);
});

test('PATCH /api/tasks/<id> answers 400 for a non-boolean done', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  assert.strictEqual((await patch(base, task.id, { done: 'yes' })).status, 400);
});

test('a new task has done false', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await addTask(base, 'A')).done, false);
});

test('the done flag survives a restart', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const s1 = createServer(dataFile);
  await new Promise((r) => s1.listen(0, r));
  const base1 = `http://127.0.0.1:${s1.address().port}`;
  const task = await addTask(base1, 'A');
  await patch(base1, task.id, { done: true });
  await new Promise((r) => s1.close(r));
  const s2 = createServer(dataFile);
  await new Promise((r) => s2.listen(0, r));
  t.after(() => s2.close());
  const list = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: task.id, title: 'A', done: true }]);
});
