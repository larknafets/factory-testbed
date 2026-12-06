const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t, dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json')) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile, server };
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

const post = (base, title) => fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
const patch = (base, id, body) => fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', body });

test('a new task has done false', async (t) => {
  const { base } = await start(t);
  const res = await post(base, 'Buy milk');
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('PATCH /api/tasks/:id sets done and answers the task', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  const res = await patch(base, 1, JSON.stringify({ done: true }));
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: true });
});

test('PATCH /api/tasks/:id sets done back to false', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  await patch(base, 1, JSON.stringify({ done: true }));
  const res = await patch(base, 1, JSON.stringify({ done: false }));
  assert.strictEqual((await res.json()).done, false);
});

test('PATCH /api/tasks/:id answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  const res = await patch(base, 99, JSON.stringify({ done: true }));
  assert.strictEqual(res.status, 404);
});

test('PATCH /api/tasks/:id answers 400 for a non-boolean done', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  const res = await patch(base, 1, JSON.stringify({ done: 'yes' }));
  assert.strictEqual(res.status, 400);
});

test('PATCH /api/tasks/:id answers 400 for invalid JSON', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  const res = await patch(base, 1, '{nope');
  assert.strictEqual(res.status, 400);
});

test('stored tasks without done read as done false', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
  const dataFile = path.join(dir, 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'Old' }]));
  const { base } = await start(t, dataFile);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 1, title: 'Old', done: false }]);
});

const del = (base, id) => fetch(`${base}/api/tasks/${id}`, { method: 'DELETE' });

test('DELETE /api/tasks/:id answers 204', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  const res = await del(base, 1);
  assert.strictEqual(res.status, 204);
});

test('DELETE /api/tasks/:id answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  const res = await del(base, 99);
  assert.strictEqual(res.status, 404);
});

test('a deleted task is gone from the list', async (t) => {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  await del(base, 1);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('deleting a task keeps the ids of the other tasks', async (t) => {
  const { base } = await start(t);
  await post(base, 'A');
  await post(base, 'B');
  await del(base, 1);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 2, title: 'B', done: false }]);
});

test('an id is not reused after the highest id was deleted', async (t) => {
  const { base } = await start(t);
  await post(base, 'A');
  await post(base, 'B');
  await del(base, 2);
  const res = await post(base, 'C');
  assert.strictEqual((await res.json()).id, 3);
});

test('a deletion survives a server restart', async (t) => {
  const first = await start(t);
  await post(first.base, 'A');
  await del(first.base, 1);
  await new Promise((r) => first.server.close(r));
  const { base } = await start(t, first.dataFile);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('an id is not reused after a server restart', async (t) => {
  const first = await start(t);
  await post(first.base, 'A');
  await post(first.base, 'B');
  await del(first.base, 2);
  await new Promise((r) => first.server.close(r));
  const { base } = await start(t, first.dataFile);
  const res = await post(base, 'C');
  assert.strictEqual((await res.json()).id, 3);
});

test('an old array-format data file stays readable and continues its ids', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
  const dataFile = path.join(dir, 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 4, title: 'Old', done: true }]));
  const { base } = await start(t, dataFile);
  const res = await post(base, 'New');
  assert.strictEqual((await res.json()).id, 5);
});

test('done survives a server restart', async (t) => {
  const first = await start(t);
  await post(first.base, 'Buy milk');
  await patch(first.base, 1, JSON.stringify({ done: true }));
  await new Promise((r) => first.server.close(r));
  const { base } = await start(t, first.dataFile);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 1, title: 'Buy milk', done: true }]);
});

async function startWithOneDoneTask(t) {
  const { base } = await start(t);
  await post(base, 'Buy milk');
  await post(base, 'Walk dog');
  await post(base, 'Pay rent');
  await patch(base, 2, JSON.stringify({ done: true }));
  return base;
}

test('GET /api/tasks?done=true lists only the done tasks', async (t) => {
  const base = await startWithOneDoneTask(t);
  const list = await (await fetch(`${base}/api/tasks?done=true`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['Walk dog']);
});

test('GET /api/tasks?done=false lists only the open tasks in added order', async (t) => {
  const base = await startWithOneDoneTask(t);
  const list = await (await fetch(`${base}/api/tasks?done=false`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['Buy milk', 'Pay rent']);
});

test('GET /api/tasks without done lists all tasks', async (t) => {
  const base = await startWithOneDoneTask(t);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['Buy milk', 'Walk dog', 'Pay rent']);
});

test('GET /api/tasks?done=yes answers 400', async (t) => {
  const base = await startWithOneDoneTask(t);
  const res = await fetch(`${base}/api/tasks?done=yes`);
  assert.strictEqual(res.status, 400);
});

async function startWithFile(t, content) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, content);
  return start(t, dataFile);
}

test('GET /api/tasks answers 200 [] when the data file holds null', async (t) => {
  const { base } = await startWithFile(t, 'null');
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
});

test('POST /api/tasks works when the data file holds null', async (t) => {
  const { base } = await startWithFile(t, 'null');
  const res = await post(base, 'Buy milk');
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('GET /api/tasks?done= (empty) answers 400', async (t) => {
  const base = await startWithOneDoneTask(t);
  const res = await fetch(`${base}/api/tasks?done=`);
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks?done=TRUE answers 400', async (t) => {
  const base = await startWithOneDoneTask(t);
  const res = await fetch(`${base}/api/tasks?done=TRUE`);
  assert.strictEqual(res.status, 400);
});

async function getPage(t) {
  const { base } = await start(t);
  return (await fetch(`${base}/`)).text();
}

test('GET / offers a toggle control per task', async (t) => {
  assert.match(await getPage(t), /data-action="toggle"/);
});

test('GET / offers a delete control per task', async (t) => {
  assert.match(await getPage(t), /data-action="delete"/);
});

test('GET / offers the filters all, open and done', async (t) => {
  const page = await getPage(t);
  for (const f of ['all', 'open', 'done']) assert.ok(page.includes(`data-filter="${f}"`), f);
});

test('GET / strikes a done task through', async (t) => {
  assert.match(await getPage(t), /text-decoration:\s*line-through/);
});

test('GET / filters through the done parameter of the API', async (t) => {
  const page = await getPage(t);
  assert.ok(page.includes('done=false'));
  assert.ok(page.includes('done=true'));
});

test('GET /api/tasks?done=true&done=false answers 400', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks?done=true&done=false`);
  assert.strictEqual(res.status, 400);
});

test('PATCH and DELETE with a query string reach the task', async (t) => {
  const { base } = await start(t);
  await post(base, 'a');
  const patch = await fetch(`${base}/api/tasks/1?x=1`, { method: 'PATCH', body: JSON.stringify({ done: true }) });
  assert.strictEqual(patch.status, 200);
  const del = await fetch(`${base}/api/tasks/1?x=1`, { method: 'DELETE' });
  assert.strictEqual(del.status, 204);
});
