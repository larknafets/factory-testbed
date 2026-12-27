const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

function tempDataFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
}

async function start(t, dataFile = tempDataFile()) {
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

for (const body of ['not json', 'null', '{"title":{"toString":1}}']) {
  test(`POST /api/tasks with body ${body} answers 400`, async (t) => {
    const { base } = await start(t);
    const res = await fetch(`${base}/api/tasks`, { method: 'POST', body });
    assert.strictEqual(res.status, 400);
  });
}

function addTask(base, title) {
  return fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
}

test('a new task is not done', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, 'Buy milk');
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('a task stored without done counts as not done', async (t) => {
  const dataFile = tempDataFile();
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'Old' }]));
  const { base } = await start(t, dataFile);
  const res = await fetch(`${base}/api/tasks`);
  assert.deepStrictEqual(await res.json(), [{ id: 1, title: 'Old', done: false }]);
});

function patchTask(base, id, body) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', body });
}

for (const done of [true, false]) {
  test(`PATCH /api/tasks/<id> sets done to ${done}`, async (t) => {
    const { base } = await start(t);
    await addTask(base, 'Buy milk');
    const res = await patchTask(base, 1, JSON.stringify({ done }));
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done });
  });
}

test('the done flag survives a restart', async (t) => {
  const dataFile = tempDataFile();
  const first = await start(t, dataFile);
  await addTask(first.base, 'Buy milk');
  await patchTask(first.base, 1, JSON.stringify({ done: true }));
  const second = await start(t, dataFile);
  const res = await fetch(`${second.base}/api/tasks`);
  assert.deepStrictEqual(await res.json(), [{ id: 1, title: 'Buy milk', done: true }]);
});

test('PATCH /api/tasks/<id> with an unknown id answers 404', async (t) => {
  const { base } = await start(t);
  const res = await patchTask(base, 99, JSON.stringify({ done: true }));
  assert.strictEqual(res.status, 404);
});

for (const body of ['{"done":"true"}', '{}', 'null', 'not json']) {
  test(`PATCH /api/tasks/<id> with body ${body} answers 400`, async (t) => {
    const { base } = await start(t);
    await addTask(base, 'Buy milk');
    const res = await patchTask(base, 1, body);
    assert.strictEqual(res.status, 400);
  });
}

async function page(t) {
  const { base } = await start(t);
  return (await fetch(`${base}/`)).text();
}

for (const action of ['toggle', 'delete']) {
  test(`the page gives each task a ${action} control`, async (t) => {
    const html = await page(t);
    assert.match(html, new RegExp(`actionButton\\('${action}'`));
    assert.match(html, /dataset\.action = action/);
  });
}

test('the page shows a done task struck through', async (t) => {
  assert.match(await page(t), /if \(t\.done\) title\.style\.textDecoration = 'line-through'/);
});

test('the page wraps a long title instead of scrolling sideways', async (t) => {
  assert.match(await page(t), /li \{ overflow-wrap: anywhere; \}/);
});

test('the page renders titles as text, not HTML', async (t) => {
  const html = await page(t);
  assert.match(html, /title\.textContent = t\.title/);
  assert.doesNotMatch(html, /innerHTML = [^']|insertAdjacentHTML/);
});

function deleteTask(base, id) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'DELETE' });
}

test('DELETE /api/tasks/<id> answers 204', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  const res = await deleteTask(base, 1);
  assert.strictEqual(res.status, 204);
});

test('DELETE /api/tasks/<id> with an unknown id answers 404', async (t) => {
  const { base } = await start(t);
  const res = await deleteTask(base, 99);
  assert.strictEqual(res.status, 404);
});

test('deleting a task keeps the ids of the others', async (t) => {
  const { base } = await start(t);
  for (const title of ['a', 'b', 'c']) await addTask(base, title);
  await deleteTask(base, 2);
  const res = await fetch(`${base}/api/tasks`);
  assert.deepStrictEqual((await res.json()).map((task) => task.id), [1, 3]);
});

test('the id of a deleted task is not given to a new task', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'a');
  await addTask(base, 'b');
  await deleteTask(base, 2);
  const res = await addTask(base, 'c');
  assert.strictEqual((await res.json()).id, 3);
});

test('a used id stays used after a restart', async (t) => {
  const dataFile = tempDataFile();
  const first = await start(t, dataFile);
  await addTask(first.base, 'a');
  await deleteTask(first.base, 1);
  const second = await start(t, dataFile);
  const res = await addTask(second.base, 'b');
  assert.strictEqual((await res.json()).id, 2);
});

test('a deletion survives a restart', async (t) => {
  const dataFile = tempDataFile();
  const first = await start(t, dataFile);
  await addTask(first.base, 'a');
  await deleteTask(first.base, 1);
  const second = await start(t, dataFile);
  const res = await fetch(`${second.base}/api/tasks`);
  assert.deepStrictEqual(await res.json(), []);
});

test('a task added to a plain-array data file gets the next id', async (t) => {
  const dataFile = tempDataFile();
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 4, title: 'Old' }]));
  const { base } = await start(t, dataFile);
  const res = await addTask(base, 'New');
  assert.strictEqual((await res.json()).id, 5);
});

// Tasks 1 and 3 are done, 2 and 4 are open.
async function startWithMixedTasks(t) {
  const { base } = await start(t);
  for (const title of ['a', 'b', 'c', 'd']) await addTask(base, title);
  for (const id of [3, 1]) await patchTask(base, id, JSON.stringify({ done: true }));
  return { base };
}

for (const [done, ids] of [['true', [1, 3]], ['false', [2, 4]]]) {
  test(`GET /api/tasks?done=${done} lists only the matching tasks in the order added`, async (t) => {
    const { base } = await startWithMixedTasks(t);
    const res = await fetch(`${base}/api/tasks?done=${done}`);
    assert.deepStrictEqual((await res.json()).map((task) => task.id), ids);
  });
}

test('GET /api/tasks without done lists all tasks', async (t) => {
  const { base } = await startWithMixedTasks(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.deepStrictEqual((await res.json()).map((task) => task.id), [1, 2, 3, 4]);
});

for (const query of ['done=yes', 'done=TRUE', 'done=', 'done', 'done=true&done=false']) {
  test(`GET /api/tasks?${query} answers 400`, async (t) => {
    const { base } = await start(t);
    const res = await fetch(`${base}/api/tasks?${query}`);
    assert.strictEqual(res.status, 400);
  });
}

test('the page offers a filter for all, open and done tasks', async (t) => {
  const html = await page(t);
  for (const filter of ['all', 'open', 'done']) assert.match(html, new RegExp(`data-filter="${filter}"`));
});

test('the page lists tasks through the done parameter of the selected filter', async (t) => {
  const html = await page(t);
  assert.match(html, /all: '\/api\/tasks', open: '\/api\/tasks\?done=false', done: '\/api\/tasks\?done=true'/);
  assert.match(html, /filter = button\.dataset\.filter/);
});

const truncated = '{\n  "lastId": 1,\n  "tasks": [\n    {\n      "id": 1,';

async function startWithFile(t, content) {
  const dataFile = tempDataFile();
  fs.writeFileSync(dataFile, content);
  const { base } = await start(t, dataFile);
  return { base, dataFile };
}

test('GET /api/tasks on a truncated data file answers 500', async (t) => {
  const { base, dataFile } = await startWithFile(t, truncated);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), truncated);
});

test('POST /api/tasks on a truncated data file answers 500 and keeps the file', async (t) => {
  const { base, dataFile } = await startWithFile(t, truncated);
  const res = await addTask(base, 'Buy milk');
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), truncated);
});

for (const [method, body] of [['PATCH', '{"done":true}'], ['DELETE', undefined]]) {
  test(`${method} /api/tasks/<id> on a truncated data file answers 500 and keeps the file`, async (t) => {
    const { base, dataFile } = await startWithFile(t, truncated);
    const res = await fetch(`${base}/api/tasks/1`, { method, body });
    assert.strictEqual(res.status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), truncated);
  });
}

test('POST /api/tasks on a 0-byte data file answers 500 and keeps the file', async (t) => {
  const { base, dataFile } = await startWithFile(t, '');
  const res = await addTask(base, 'Buy milk');
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), '');
});

test('the server keeps serving after a failed request', async (t) => {
  const { base } = await startWithFile(t, truncated);
  await addTask(base, 'Buy milk');
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
});

test('adding works again once a truncated data file is repaired', async (t) => {
  const { base, dataFile } = await startWithFile(t, truncated);
  await addTask(base, 'lost');
  fs.writeFileSync(dataFile, JSON.stringify({ lastId: 1, tasks: [] }));
  const res = await addTask(base, 'Buy milk');
  assert.strictEqual((await res.json()).id, 2);
});

test('GET /api/tasks on a missing data file lists no tasks', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.deepStrictEqual(await res.json(), []);
});

test('a failed write answers 500 and keeps the old data', async (t) => {
  const old = JSON.stringify({ lastId: 1, tasks: [{ id: 1, title: 'Old', done: false }] });
  const { base, dataFile } = await startWithFile(t, old);
  // A directory in the way of the temporary file makes the write fail.
  fs.mkdirSync(`${dataFile}.tmp`);
  const res = await addTask(base, 'New');
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), old);
});

test('a temporary file left by a killed process does not break later writes', async (t) => {
  const dataFile = tempDataFile();
  fs.writeFileSync(`${dataFile}.tmp`, truncated);
  const { base } = await start(t, dataFile);
  const res = await addTask(base, 'Buy milk');
  assert.strictEqual(res.status, 201);
});

for (const lastId of [undefined, null, 1]) {
  test(`POST /api/tasks on a data file with lastId ${lastId} below the ids answers 500`, async (t) => {
    const content = JSON.stringify({ lastId, tasks: [{ id: 2, title: 'Old', done: false }] });
    const { base, dataFile } = await startWithFile(t, content);
    const res = await addTask(base, 'New');
    assert.strictEqual(res.status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  });
}
