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

async function addTask(base, title) {
  return (await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) })).json();
}

function patch(base, url, body) {
  return fetch(`${base}${url}`, { method: 'PATCH', body: JSON.stringify(body) });
}

test('a new task is open: POST answer has done=false', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await addTask(base, 'A')).done, false);
});

test('GET /api/tasks shows done=false for a new task', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'A');
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.strictEqual(list[0].done, false);
});

test('PATCH /api/tasks/<id> marks a task done', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  const res = await patch(base, `/api/tasks/${task.id}`, { done: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: task.id, title: 'A', done: true });
});

test('PATCH /api/tasks/<id> marks a done task open again', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  await patch(base, `/api/tasks/${task.id}`, { done: true });
  const res = await patch(base, `/api/tasks/${task.id}`, { done: false });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).done, false);
});

test('PATCH /api/tasks/<id> ignores a query string', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  const res = await patch(base, `/api/tasks/${task.id}?x=1`, { done: true });
  assert.strictEqual(res.status, 200);
});

test('PATCH an unknown id answers 404', async (t) => {
  const { base } = await start(t);
  const res = await patch(base, '/api/tasks/99', { done: true });
  assert.strictEqual(res.status, 404);
});

test('PATCH with a non-boolean done answers 400', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  const res = await patch(base, `/api/tasks/${task.id}`, { done: 'yes' });
  assert.strictEqual(res.status, 400);
});

test('done survives a server restart', async (t) => {
  const first = await start(t);
  const task = await addTask(first.base, 'A');
  await patch(first.base, `/api/tasks/${task.id}`, { done: true });
  first.server.close();
  const second = await start(t, first.dataFile);
  const list = await (await fetch(`${second.base}/api/tasks`)).json();
  assert.strictEqual(list[0].done, true);
});

test('a data file without done loads as done=false', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'Old' }]));
  const { base } = await start(t, dataFile);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'Old', done: false }]);
});

test('GET / page has a toggle action and strikes done tasks through', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /data-action.{1,4}toggle/);
  assert.match(html, /line-through/);
});

function del(base, url) {
  return fetch(`${base}${url}`, { method: 'DELETE' });
}

test('DELETE /api/tasks/<id> answers 204 and removes the task', async (t) => {
  const { base } = await start(t);
  const task = await addTask(base, 'A');
  const res = await del(base, `/api/tasks/${task.id}`);
  assert.strictEqual(res.status, 204);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('DELETE an unknown id answers 404', async (t) => {
  const { base } = await start(t);
  const res = await del(base, '/api/tasks/99');
  assert.strictEqual(res.status, 404);
});

test('DELETE leaves the ids of the other tasks unchanged', async (t) => {
  const { base } = await start(t);
  const a = await addTask(base, 'A');
  const b = await addTask(base, 'B');
  await addTask(base, 'C');
  await del(base, `/api/tasks/${b.id}`);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].id, a.id);
  assert.strictEqual(list[1].id, 3);
});

test('an id is not reused after the highest id was deleted', async (t) => {
  const { base } = await start(t);
  const a = await addTask(base, 'A');
  await del(base, `/api/tasks/${a.id}`);
  const b = await addTask(base, 'B');
  assert.strictEqual(b.id, a.id + 1);
});

test('the deletion and the id counter survive a restart', async (t) => {
  const first = await start(t);
  const a = await addTask(first.base, 'A');
  await del(first.base, `/api/tasks/${a.id}`);
  first.server.close();
  const second = await start(t, first.dataFile);
  assert.deepStrictEqual(await (await fetch(`${second.base}/api/tasks`)).json(), []);
  assert.strictEqual((await addTask(second.base, 'B')).id, a.id + 1);
});

test('an old array file loads and the next id follows its highest id', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 4, title: 'Old', done: false }]));
  const { base } = await start(t, dataFile);
  assert.strictEqual((await addTask(base, 'New')).id, 5);
});

test('GET / page has a delete action', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /data-action="delete"/);
});

async function seedFilter(base) {
  const a = await addTask(base, 'A');
  await addTask(base, 'B');
  const c = await addTask(base, 'C');
  await patch(base, `/api/tasks/${a.id}`, { done: true });
  await patch(base, `/api/tasks/${c.id}`, { done: true });
}

test('GET /api/tasks?done=true lists only finished tasks in insertion order', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks?done=true`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['A', 'C']);
});

test('GET /api/tasks?done=false lists only open tasks', async (t) => {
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

test('GET /api/tasks?done=yes answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=yes`)).status, 400);
});

test('GET /api/tasks?done= (empty) answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=`)).status, 400);
});

test('GET / page has the three filter elements and their queries', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const f of ['all', 'open', 'done']) assert.match(html, new RegExp(`data-filter="${f}"`));
  assert.match(html, /\/api\/tasks\?done=false/);
  assert.match(html, /\/api\/tasks\?done=true/);
});
