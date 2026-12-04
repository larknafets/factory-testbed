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

async function add(base, title) {
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  return res.json();
}
const patch = (base, id, body) =>
  fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

test('a new task has done false', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await add(base, 'a')).done, false);
});

test('PATCH /api/tasks/<id> sets done to true', async (t) => {
  const { base } = await start(t);
  const task = await add(base, 'a');
  const res = await patch(base, task.id, { done: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: task.id, title: 'a', done: true });
});

test('PATCH /api/tasks/<id> sets done back to false', async (t) => {
  const { base } = await start(t);
  const task = await add(base, 'a');
  await patch(base, task.id, { done: true });
  const res = await patch(base, task.id, { done: false });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).done, false);
});

test('PATCH /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await patch(base, 99, { done: true })).status, 404);
});

test('PATCH /api/tasks/<id> answers 400 for a non-boolean done', async (t) => {
  const { base } = await start(t);
  const task = await add(base, 'a');
  assert.strictEqual((await patch(base, task.id, { done: 'yes' })).status, 400);
});

test('the done flag survives a restart', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const run = async () => {
    const server = createServer(dataFile);
    await new Promise((r) => server.listen(0, r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const first = await run();
  const task = await add(first.base, 'a');
  await patch(first.base, task.id, { done: true });
  first.server.close();
  const second = await run();
  t.after(() => second.server.close());
  const list = await (await fetch(`${second.base}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: task.id, title: 'a', done: true }]);
});

test('an old data file without done reads as false', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'old' }]));
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const list = await (await fetch(`http://127.0.0.1:${server.address().port}/api/tasks`)).json();
  assert.deepStrictEqual(list, [{ id: 1, title: 'old', done: false }]);
});

test('DELETE /api/tasks/<id> answers 204', async (t) => {
  const { base } = await start(t);
  const task = await add(base, 'a');
  const res = await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE' });
  assert.strictEqual(res.status, 204);
});

test('DELETE /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks/99`, { method: 'DELETE' })).status, 404);
});

test('DELETE keeps the ids of the other tasks', async (t) => {
  const { base } = await start(t);
  const a = await add(base, 'a');
  const b = await add(base, 'b');
  const c = await add(base, 'c');
  await fetch(`${base}/api/tasks/${b.id}`, { method: 'DELETE' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [a.id, c.id]);
});

test('an id of a deleted highest task is not reused, also after a restart', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const run = async () => {
    const server = createServer(dataFile);
    await new Promise((r) => server.listen(0, r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const first = await run();
  await add(first.base, 'a');
  const b = await add(first.base, 'b');
  await fetch(`${first.base}/api/tasks/${b.id}`, { method: 'DELETE' });
  first.server.close();
  const second = await run();
  t.after(() => second.server.close());
  const c = await add(second.base, 'c');
  assert.ok(c.id > b.id);
});

test('a deletion survives a restart', async (t) => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const first = createServer(dataFile);
  await new Promise((r) => first.listen(0, r));
  const base1 = `http://127.0.0.1:${first.address().port}`;
  const task = await add(base1, 'a');
  await fetch(`${base1}/api/tasks/${task.id}`, { method: 'DELETE' });
  first.close();
  const second = createServer(dataFile);
  await new Promise((r) => second.listen(0, r));
  t.after(() => second.close());
  const list = await (await fetch(`http://127.0.0.1:${second.address().port}/api/tasks`)).json();
  assert.deepStrictEqual(list, []);
});

async function seedFilter(base) {
  const a = await add(base, 'a');
  await add(base, 'b');
  const c = await add(base, 'c');
  await patch(base, a.id, { done: true });
  await patch(base, c.id, { done: true });
}

test('GET /api/tasks?done=true lists only done tasks in order', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks?done=true`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['a', 'c']);
});

test('GET /api/tasks?done=false lists only open tasks', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks?done=false`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['b']);
});

test('GET /api/tasks without done lists all tasks', async (t) => {
  const { base } = await start(t);
  await seedFilter(base);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.title), ['a', 'b', 'c']);
});

test('GET /api/tasks?done=maybe answers 400', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=maybe`)).status, 400);
});

test('the page has toggle and delete actions', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /data-action="toggle"/);
  assert.match(html, /data-action="delete"/);
});

test('the page has the three filter elements', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const f of ['all', 'open', 'done']) assert.match(html, new RegExp(`data-filter="${f}"`));
});

test('the page strikes through done tasks', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /line-through/);
});

test('PATCH answers 400 when done is missing or null', async (t) => {
  const { base } = await start(t);
  const task = await add(base, 'a');
  assert.strictEqual((await patch(base, task.id, {})).status, 400);
  assert.strictEqual((await patch(base, task.id, { done: null })).status, 400);
});

test('GET /api/tasks answers 400 for a repeated done parameter', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=true&done=false`)).status, 400);
});
