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

const json = { 'Content-Type': 'application/json' };
async function add(base, title) {
  return (await fetch(`${base}/api/tasks`, { method: 'POST', headers: json, body: JSON.stringify({ title }) })).json();
}
function patch(base, id, body) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', headers: json, body: typeof body === 'string' ? body : JSON.stringify(body) });
}
async function startAt(t, dataFile) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  const close = () => new Promise((r) => server.close(r));
  t.after(() => server.listening && close());
  return { base: `http://127.0.0.1:${server.address().port}`, close };
}
function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
}

test('a new task has done false', async (t) => {
  const { base } = await start(t);
  assert.deepStrictEqual(await add(base, 'A'), { id: 1, title: 'A', done: false });
});

test('PATCH /api/tasks/<id> sets done and answers the task', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  const res = await patch(base, 1, { done: true });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'A', done: true });
  const back = await patch(base, 1, { done: false });
  assert.strictEqual((await back.json()).done, false);
});

test('PATCH /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await patch(base, 42, { done: true })).status, 404);
});

test('PATCH /api/tasks/<id> answers 400 for a done that is not a boolean', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  assert.strictEqual((await patch(base, 1, { done: 'yes' })).status, 400);
});

test('PATCH /api/tasks/<id> answers 400 for a body that is not JSON', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  assert.strictEqual((await patch(base, 1, 'nope')).status, 400);
});

test('a done flag survives a restart', async (t) => {
  const file = tmpFile();
  const first = await startAt(t, file);
  await add(first.base, 'A');
  await patch(first.base, 1, { done: true });
  await first.close();
  const second = await startAt(t, file);
  assert.deepStrictEqual(await (await fetch(`${second.base}/api/tasks`)).json(), [{ id: 1, title: 'A', done: true }]);
});

test('a legacy data file without done reads as done false', async (t) => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify([{ id: 3, title: 'Old' }]));
  const { base } = await startAt(t, file);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 3, title: 'Old', done: false }]);
  assert.strictEqual((await add(base, 'New')).id, 4);
});

test('DELETE /api/tasks/<id> answers 204 and keeps the other ids', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  await add(base, 'B');
  const res = await fetch(`${base}/api/tasks/1`, { method: 'DELETE' });
  assert.strictEqual(res.status, 204);
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [2]);
});

test('DELETE /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks/9`, { method: 'DELETE' })).status, 404);
});

test('an id of a deleted highest task is not given again', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  await add(base, 'B');
  await fetch(`${base}/api/tasks/2`, { method: 'DELETE' });
  assert.strictEqual((await add(base, 'C')).id, 3);
});

test('a deletion and the id counter survive a restart', async (t) => {
  const file = tmpFile();
  const first = await startAt(t, file);
  await add(first.base, 'A');
  await add(first.base, 'B');
  await fetch(`${first.base}/api/tasks/2`, { method: 'DELETE' });
  await first.close();
  const second = await startAt(t, file);
  const list = await (await fetch(`${second.base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [1]);
  assert.strictEqual((await add(second.base, 'C')).id, 3);
});

test('GET /api/tasks?done=true and done=false filter in order', async (t) => {
  const { base } = await start(t);
  await add(base, 'A');
  await add(base, 'B');
  await add(base, 'C');
  await patch(base, 1, { done: true });
  await patch(base, 3, { done: true });
  const titles = async (q) => (await (await fetch(`${base}/api/tasks${q}`)).json()).map((x) => x.title);
  assert.deepStrictEqual(await titles('?done=true'), ['A', 'C']);
  assert.deepStrictEqual(await titles('?done=false'), ['B']);
  assert.deepStrictEqual(await titles(''), ['A', 'B', 'C']);
});

test('GET /api/tasks answers 400 for another done value', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=maybe`)).status, 400);
});

test('GET /api/tasks answers 400 for an empty done value', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await fetch(`${base}/api/tasks?done=`)).status, 400);
});

test('GET / has the toggle, delete and filter controls', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const needle of ['data-action="toggle"', 'data-action="delete"', 'data-filter="all"', 'data-filter="open"', 'data-filter="done"', 'line-through']) {
    assert.ok(html.includes(needle), needle);
  }
});
