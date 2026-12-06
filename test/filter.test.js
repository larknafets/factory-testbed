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
  t.after(() => server.listening && server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
}

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// Tasks a, b, c, d with b and d done.
async function seed(base) {
  for (const title of ['a', 'b', 'c', 'd']) {
    await fetch(`${base}/api/tasks`, json('POST', { title }));
  }
  for (const id of [2, 4]) {
    await fetch(`${base}/api/tasks/${id}`, json('PATCH', { done: true }));
  }
}

const titles = async (res) => (await res.json()).map((x) => x.title);

test('GET /api/tasks?done=true lists only done tasks in insertion order', async (t) => {
  const { base } = await start(t);
  await seed(base);
  const res = await fetch(`${base}/api/tasks?done=true`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await titles(res), ['b', 'd']);
});

test('GET /api/tasks?done=false lists only open tasks in insertion order', async (t) => {
  const { base } = await start(t);
  await seed(base);
  const res = await fetch(`${base}/api/tasks?done=false`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await titles(res), ['a', 'c']);
});

test('GET /api/tasks without done lists all tasks', async (t) => {
  const { base } = await start(t);
  await seed(base);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await titles(res), ['a', 'b', 'c', 'd']);
});

test('GET /api/tasks?done=1 answers 400', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks?done=1`);
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks with an empty done answers 400', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks?done=`);
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks with done=TRUE answers 400', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks?done=TRUE`);
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks with a repeated done answers 400', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks?done=true&done=true`);
  assert.strictEqual(res.status, 400);
});
