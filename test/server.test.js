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

function del(base, id) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'DELETE' });
}

async function restart(t, dataFile) {
  const s = createServer(dataFile);
  await new Promise((r) => s.listen(0, r));
  t.after(() => s.close());
  return { server: s, base: `http://127.0.0.1:${s.address().port}` };
}

test('DELETE /api/tasks/<id> answers 204 and removes the task', async (t) => {
  const { base } = await start(t);
  const a = await addTask(base, 'A');
  assert.strictEqual((await del(base, a.id)).status, 204);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('DELETE /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await del(base, 99)).status, 404);
});

test('DELETE keeps the ids of the other tasks', async (t) => {
  const { base } = await start(t);
  const a = await addTask(base, 'A');
  const b = await addTask(base, 'B');
  const c = await addTask(base, 'C');
  await del(base, b.id);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [a.id, c.id]);
});

test('an id of a deleted highest task is not reused', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'A');
  const b = await addTask(base, 'B');
  await del(base, b.id);
  const c = await addTask(base, 'C');
  assert.ok(c.id > b.id);
});

test('a deletion and the id rule survive a restart', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const first = await restart(t, dataFile);
  const a = await addTask(first.base, 'A');
  const b = await addTask(first.base, 'B');
  await del(first.base, b.id);
  await new Promise((r) => first.server.close(r));
  const second = await restart(t, dataFile);
  const list = await (await fetch(`${second.base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [a.id]);
  assert.ok((await addTask(second.base, 'C')).id > b.id);
});

test('a data file in the old array format still loads', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 4, title: 'Old' }]));
  const { base } = await restart(t, dataFile);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 4, title: 'Old', done: false }]);
  assert.strictEqual((await addTask(base, 'New')).id, 5);
});

async function seedFilter(base) {
  const a = await addTask(base, 'A');
  await addTask(base, 'B');
  const c = await addTask(base, 'C');
  await patch(base, a.id, { done: true });
  await patch(base, c.id, { done: true });
  return ['A', 'B', 'C'];
}

test('GET /api/tasks?done=true lists only done tasks in order', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks?done=true`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['A', 'C']);
});

test('GET /api/tasks?done=false lists only open tasks in order', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks?done=false`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['B']);
});

test('GET /api/tasks without done lists all tasks', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['A', 'B', 'C']);
});

test('GET /api/tasks?done=<other> answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=maybe`)).status, 400);
});

test('GET / serves the page with the task controls', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const attr of ['data-action="toggle"', 'data-action="delete"', 'data-filter="all"', 'data-filter="open"', 'data-filter="done"']) {
    assert.ok(html.includes(attr), attr);
  }
});

test('GET / serves the page with a strikethrough rule for done tasks', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  // The page logic runs client-side, so a string check on the served page
  // is all an HTTP test can show: the line-through style is tied to t.done.
  assert.match(html, /if \(t\.done\)[^\n]*line-through/);
});
