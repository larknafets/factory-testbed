const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t, dataFile) {
  dataFile = dataFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  const stop = () => new Promise((r) => server.close(r));
  t.after(() => server.listening && server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile, stop };
}

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('a new task has done false', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, json('POST', { title: 'Buy milk' }));
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('PATCH /api/tasks/<id> marks a task done', async (t) => {
  const { base } = await start(t);
  await fetch(`${base}/api/tasks`, json('POST', { title: 'Buy milk' }));
  const res = await fetch(`${base}/api/tasks/1`, json('PATCH', { done: true }));
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: true });
});

test('PATCH /api/tasks/<id> opens a done task again', async (t) => {
  const { base } = await start(t);
  await fetch(`${base}/api/tasks`, json('POST', { title: 'Buy milk' }));
  await fetch(`${base}/api/tasks/1`, json('PATCH', { done: true }));
  const res = await fetch(`${base}/api/tasks/1`, json('PATCH', { done: false }));
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('PATCH /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks/99`, json('PATCH', { done: true }));
  assert.strictEqual(res.status, 404);
});

test('PATCH /api/tasks/<id> answers 400 for a done that is not a boolean', async (t) => {
  const { base } = await start(t);
  await fetch(`${base}/api/tasks`, json('POST', { title: 'Buy milk' }));
  const res = await fetch(`${base}/api/tasks/1`, json('PATCH', { done: 'yes' }));
  assert.strictEqual(res.status, 400);
});

test('a task stored without done is listed with done false', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
  const dataFile = path.join(dir, 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'Old' }]));
  const { base } = await start(t, dataFile);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'Old', done: false }]);
});

test('the done flag survives a restart of the server', async (t) => {
  const first = await start(t);
  await fetch(`${first.base}/api/tasks`, json('POST', { title: 'Buy milk' }));
  await fetch(`${first.base}/api/tasks/1`, json('PATCH', { done: true }));
  await first.stop();
  const second = await start(t, first.dataFile);
  const list = await (await fetch(`${second.base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'Buy milk', done: true }]);
});
