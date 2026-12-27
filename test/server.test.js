const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

function newDataFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
}

async function start(t, dataFile = newDataFile()) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}` };
}

function addTask(base, title) {
  return fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
}

function patchTask(base, id, body) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'PATCH', body });
}

function deleteTask(base, id) {
  return fetch(`${base}/api/tasks/${id}`, { method: 'DELETE' });
}

async function listTasks(base) {
  return (await fetch(`${base}/api/tasks`)).json();
}

// Tasks 1 and 3 are done, tasks 2 and 4 are open.
async function addMixedTasks(base) {
  for (const title of ['Buy milk', 'Buy bread', 'Buy eggs', 'Buy salt']) await addTask(base, title);
  await patchTask(base, 3, '{"done": true}');
  await patchTask(base, 1, '{"done": true}');
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

test('GET /health ignores a query', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health?probe=1`);
  assert.strictEqual(res.status, 200);
});

for (const rawPath of ['//', '//?done=true', '/%', 'http://']) {
  test(`GET with the raw path ${rawPath} answers 404`, async (t) => {
    const { base } = await start(t);
    // fetch would normalize the path, http.get sends it as it is.
    const status = await new Promise((resolve, reject) => {
      http.get(base, { path: rawPath, agent: false }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.strictEqual(status, 404);
  });
}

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

test('POST /api/tasks answers a new task as not done', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, 'Buy milk');
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
});

test('GET /api/tasks lists a stored task without the flag as not done', async (t) => {
  const dataFile = newDataFile();
  fs.writeFileSync(dataFile, JSON.stringify([{ id: 1, title: 'Buy milk' }]));
  const { base } = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk', done: false }]);
});

test('PATCH /api/tasks/<id> marks only that task as done', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  await addTask(base, 'Buy bread');
  const res = await patchTask(base, 1, '{"done": true}');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: true });
  assert.deepStrictEqual(await listTasks(base), [
    { id: 1, title: 'Buy milk', done: true },
    { id: 2, title: 'Buy bread', done: false },
  ]);
});

test('PATCH /api/tasks/<id> opens a done task again', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  await patchTask(base, 1, '{"done": true}');
  const res = await patchTask(base, 1, '{"done": false}');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk', done: false });
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk', done: false }]);
});

test('the done flag survives a restart of the server', async (t) => {
  const dataFile = newDataFile();
  const before = await start(t, dataFile);
  await addTask(before.base, 'Buy milk');
  await patchTask(before.base, 1, '{"done": true}');
  const after = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(after.base), [{ id: 1, title: 'Buy milk', done: true }]);
});

test('PATCH /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  const res = await patchTask(base, 2, '{"done": true}');
  assert.strictEqual(res.status, 404);
});

for (const [name, body] of [
  ['a string', '{"done": "true"}'],
  ['a number', '{"done": 1}'],
  ['null', '{"done": null}'],
  ['missing', '{}'],
  ['in a body that is null', 'null'],
  ['in a body that is an array', '[true]'],
  ['in invalid JSON', '{"done": tru'],
  ['in an empty body', ''],
]) {
  test(`PATCH /api/tasks/<id> rejects a done that is ${name}`, async (t) => {
    const { base } = await start(t);
    await addTask(base, 'Buy milk');
    await patchTask(base, 1, '{"done": true}');
    const res = await patchTask(base, 1, body);
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk', done: true }]);
  });
}

test('DELETE /api/tasks/<id> removes only that task and keeps the other ids', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  await addTask(base, 'Buy bread');
  await addTask(base, 'Buy eggs');
  const res = await deleteTask(base, 2);
  assert.strictEqual(res.status, 204);
  assert.strictEqual(await res.text(), '');
  assert.deepStrictEqual(await listTasks(base), [
    { id: 1, title: 'Buy milk', done: false },
    { id: 3, title: 'Buy eggs', done: false },
  ]);
});

test('DELETE /api/tasks/<id> answers 404 for an unknown id', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  const res = await deleteTask(base, 2);
  assert.strictEqual(res.status, 404);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk', done: false }]);
});

test('POST /api/tasks does not reuse the id of the deleted highest task', async (t) => {
  const { base } = await start(t);
  await addTask(base, 'Buy milk');
  await addTask(base, 'Buy bread');
  await deleteTask(base, 2);
  const res = await addTask(base, 'Buy eggs');
  assert.deepStrictEqual(await res.json(), { id: 3, title: 'Buy eggs', done: false });
});

test('a used id is not reused after deleting the last remaining task and a restart', async (t) => {
  const dataFile = newDataFile();
  const before = await start(t, dataFile);
  await addTask(before.base, 'Buy milk');
  await deleteTask(before.base, 1);
  const after = await start(t, dataFile);
  const res = await addTask(after.base, 'Buy bread');
  assert.deepStrictEqual(await res.json(), { id: 2, title: 'Buy bread', done: false });
});

test('a deletion survives a restart of the server', async (t) => {
  const dataFile = newDataFile();
  const before = await start(t, dataFile);
  await addTask(before.base, 'Buy milk');
  await addTask(before.base, 'Buy bread');
  await deleteTask(before.base, 1);
  const after = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(after.base), [{ id: 2, title: 'Buy bread', done: false }]);
});

const previousFormat = JSON.stringify([
  { id: 7, title: 'Buy milk', done: true },
  { id: 3, title: 'Buy bread', done: false },
]);

test('GET /api/tasks lists all tasks of a data file in the previous format', async (t) => {
  const dataFile = newDataFile();
  fs.writeFileSync(dataFile, previousFormat);
  const { base } = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(base), [
    { id: 7, title: 'Buy milk', done: true },
    { id: 3, title: 'Buy bread', done: false },
  ]);
});

test('POST /api/tasks continues above the highest id of a file in the previous format', async (t) => {
  const dataFile = newDataFile();
  fs.writeFileSync(dataFile, previousFormat);
  const { base } = await start(t, dataFile);
  const res = await addTask(base, 'Buy eggs');
  assert.strictEqual((await res.json()).id, 8);
  assert.deepStrictEqual((await listTasks(base)).map((task) => task.id), [7, 3, 8]);
});

test('POST /api/tasks does not reuse an id deleted from a file in the previous format', async (t) => {
  const dataFile = newDataFile();
  fs.writeFileSync(dataFile, previousFormat);
  const { base } = await start(t, dataFile);
  await deleteTask(base, 7);
  const res = await addTask(base, 'Buy eggs');
  assert.strictEqual((await res.json()).id, 8);
});

test('GET /api/tasks?done=true lists only the done tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  await addMixedTasks(base);
  const res = await fetch(`${base}/api/tasks?done=true`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Buy milk', done: true },
    { id: 3, title: 'Buy eggs', done: true },
  ]);
});

test('GET /api/tasks?done=false lists only the open tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  await addMixedTasks(base);
  const res = await fetch(`${base}/api/tasks?done=false`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 2, title: 'Buy bread', done: false },
    { id: 4, title: 'Buy salt', done: false },
  ]);
});

test('GET /api/tasks without the parameter lists done and open tasks', async (t) => {
  const { base } = await start(t);
  await addMixedTasks(base);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((task) => task.id), [1, 2, 3, 4]);
});

for (const query of ['done=', 'done', 'done=1', 'done=TRUE', 'done=open', 'done=true&done=no', 'done=true&done=false', 'done=true&done=true']) {
  test(`GET /api/tasks?${query} answers 400`, async (t) => {
    const { base } = await start(t);
    const res = await fetch(`${base}/api/tasks?${query}`);
    assert.strictEqual(res.status, 400);
  });
}

test('GET / serves a filter that uses the done parameter of the list route', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const name of ['all', 'open', 'done']) {
    assert.match(html, new RegExp(`<input type="radio" name="filter" data-filter="${name}"`));
  }
  assert.match(html, /\{ all: '\/api\/tasks', open: '\/api\/tasks\?done=false', done: '\/api\/tasks\?done=true' \}/);
  assert.match(html, /await fetch\(listUrls\[filter\]\)/);
  assert.match(html, /filter = option\.dataset\.filter;\s*load\(\);/);
});

test('GET / serves a page that reloads with the chosen filter after add, toggle and delete', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.match(html, new RegExp(`method: '${method}'[^\\n]*\\n(\\s*input\\.value = '';)?\\s*load\\(\\);`));
  }
  // Only the initial value and the filter itself set `filter`, so a reload keeps it.
  assert.strictEqual(html.match(/\bfilter = /g).length, 2);
});

test('GET / serves a page that ignores a list answer overtaken by a newer request', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(
    html,
    /const request = \+\+lastRequest;\s*const tasks = await [^\n]+;\s*(\/\/[^\n]*\s*)?if \(request !== lastRequest\) return;/,
  );
});

test('GET / serves a toggle per task that uses the PATCH route', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<template id="task">[^]*<input type="checkbox" data-action="toggle">[^]*<\/template>/);
  assert.match(html, /fetch\(`\/api\/tasks\/\$\{t\.id\}`, \{\s*method: 'PATCH'/);
});

test('GET / serves a delete button per task that uses the DELETE route', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<template id="task">[^]*<button type="button" data-action="delete">[^]*<\/template>/);
  assert.match(
    html,
    /'\[data-action="delete"\]'\)\.addEventListener\('click', async \(\) => \{\s*await fetch\(`\/api\/tasks\/\$\{t\.id\}`, \{ method: 'DELETE' \}\);\s*load\(\);/,
  );
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('GET / serves a page that strikes through only done tasks', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<style>\s*\.done \.title \{ text-decoration: line-through; \}\s*<\/style>/);
  assert.match(html, /li\.classList\.toggle\('done', t\.done\)/);
});
