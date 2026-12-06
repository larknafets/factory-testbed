const { test } = require('node:test');
const assert = require('node:assert');
const { start, post } = require('./helpers');

test('POST /api/tasks answers 201 with the stored id and title', async (t) => {
  const base = await start(t);
  const res = await post(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  const task = await res.json();
  assert.strictEqual(typeof task.id, 'number');
  assert.strictEqual(task.title, 'Buy milk');
});

test('a task answered with 201 is then returned by GET /api/tasks', async (t) => {
  const base = await start(t);
  const created = await (await post(base, JSON.stringify({ title: 'Buy milk' }))).json();
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [created]);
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
