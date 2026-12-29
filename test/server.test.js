const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const { json } = require('node:stream/consumers');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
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

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks keeps a character that is split across two chunks', async (t) => {
  const { base, server } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Bär füttern' }));
  const cut = body.indexOf('ä') + 1; // between the two bytes of "ä"
  // Send the rest only once the server has the first part, so that they cannot arrive as one chunk.
  const firstChunkArrived = new Promise((resolve) => {
    server.once('request', (req) => req.once('data', resolve));
  });
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  const response = new Promise((resolve, reject) => req.on('response', resolve).on('error', reject));
  req.write(body.subarray(0, cut));
  await firstChunkArrived;
  req.end(body.subarray(cut));
  const res = await response;
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(await json(res), { id: 1, title: 'Bär füttern' });
  const list = await fetch(`${base}/api/tasks`);
  assert.deepStrictEqual(await list.json(), [{ id: 1, title: 'Bär füttern' }]);
});

test('POST /api/tasks stores the title without surrounding spaces', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  Buy milk  ' });
  assert.strictEqual((await res.json()).title, 'Buy milk');
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, {});
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
});

for (const body of [
  { title: {} },
  { title: true },
  { title: 7 },
  { title: ['Buy milk'] },
  { title: false },
  { title: 0 },
  { title: null },
  null,
  ['Buy milk'],
  'Buy milk',
]) {
  test(`POST /api/tasks rejects the body ${JSON.stringify(body)} and stores nothing`, async (t) => {
    const { base, dataFile } = await start(t);
    const res = await addTask(base, body);
    assert.strictEqual(res.status, 400);
    assert.ok(!fs.existsSync(dataFile));
  });
}

test('GET /api/tasks answers an empty list before a task is added', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mom']) await addTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mom' },
  ]);
});

async function assertDataFileRefused(base) {
  const list = await fetch(`${base}/api/tasks`);
  assert.strictEqual(list.status, 500);
  const add = await addTask(base, { title: 'Call mom' });
  assert.strictEqual(add.status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
}

test('a data file cut off by a crash answers 500 and is left as it was', async (t) => {
  const { base, dataFile } = await start(t);
  for (const title of ['Walk dog', 'Buy milk']) await addTask(base, { title });
  const damaged = fs.readFileSync(dataFile, 'utf8').slice(0, 20);
  fs.writeFileSync(dataFile, damaged);
  await assertDataFileRefused(base);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), damaged);
});

for (const [name, content] of [['an empty', ''], ['an object as', '{}'], ['null as', 'null']]) {
  test(`${name} data file answers 500 and is left as it was`, async (t) => {
    const { base, dataFile } = await start(t);
    fs.writeFileSync(dataFile, content);
    await assertDataFileRefused(base);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  });
}

for (const content of [
  '[null]',
  '[1]',
  '[{}]',
  '[{"id":1}]',
  '[{"title":"Walk dog"}]',
  '[{"id":"1","title":"Walk dog"}]',
  '[{"id":1.5,"title":"Walk dog"}]',
  '[{"id":1,"title":2}]',
  '[{"id":1,"title":"Walk dog"},null]',
]) {
  test(`a data file holding ${content} answers 500 and is left as it was`, async (t) => {
    const { base, dataFile } = await start(t);
    fs.writeFileSync(dataFile, content);
    await assertDataFileRefused(base);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  });
}

test('a data file that cannot be read answers 500 and is left as it was', async (t) => {
  const { base, dataFile } = await start(t);
  // A directory in place of the file fails with EISDIR, also when the tests run as root.
  fs.mkdirSync(dataFile);
  await assertDataFileRefused(base);
  assert.ok(fs.statSync(dataFile).isDirectory());
});

test('a data file that cannot be written answers 500 and the server keeps running', async (t) => {
  const { base, dataFile } = await start(t);
  // A link into a missing directory reads as "no file yet" but cannot be written, also as root.
  fs.symlinkSync(path.join(path.dirname(dataFile), 'missing', 'tasks.json'), dataFile);
  const add = await addTask(base, { title: 'Call mom' });
  assert.strictEqual(add.status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

test('a data directory that cannot be created answers 500 and the server keeps running', async (t) => {
  const { base, dataFile } = await start(t);
  // The data directory is a link to nowhere: no file to read, and mkdir fails, also as root.
  const dataDir = path.dirname(dataFile);
  fs.rmdirSync(dataDir);
  fs.symlinkSync(path.join(`${dataDir}-missing`, 'data'), dataDir);
  const add = await addTask(base, { title: 'Call mom' });
  assert.strictEqual(add.status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('a page file that cannot be read answers 500 and the server keeps running', async (t) => {
  // A copy of the server with no index.html next to it, as during a half-finished deploy.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
  fs.copyFileSync(require.resolve('../server'), path.join(dir, 'server.js'));
  const server = require(path.join(dir, 'server.js')).createServer(path.join(dir, 'tasks.json'));
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.strictEqual((await fetch(`${base}/`)).status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

// Runs the page script against the real server, with just enough DOM for it.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const element = () => ({
    value: '',
    textContent: '',
    children: [],
    listeners: {},
    append(...nodes) { this.children.push(...nodes); },
    set innerHTML(value) { if (value === '') this.children = []; },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  });
  const byId = {};
  for (const [, id] of html.matchAll(/\sid="([^"]+)"/g)) byId[id] = element();
  // The script ends in load(), so its completion value is the promise of the first load.
  const loaded = vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => byId[id] ?? null, createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  const titles = () => byId.list.children.map((li) => li.textContent);
  const inputValue = () => byId.title.value;
  // Types the title and submits the form; tells whether the script kept the browser from reloading.
  const submit = async (title) => {
    let prevented = false;
    byId.title.value = title;
    await byId.form.listeners.submit({ preventDefault: () => (prevented = true) });
    return prevented;
  };
  return { html, loaded, titles, inputValue, submit };
}

// The page loads tasks without telling anyone when it is done, so wait for the list.
async function assertListed(page, expected) {
  const deadline = Date.now() + 2000;
  while (page.titles().length < expected.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(page.titles(), expected);
}

test('the page at / shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk']) await addTask(base, { title });
  const page = await openPage(base);
  assert.match(page.html, /<ul id="list">/);
  await assertListed(page, ['Walk dog', 'Buy milk']);
});

test('the page at / has a form that adds a task', async (t) => {
  const { base } = await start(t);
  await addTask(base, { title: 'Walk dog' });
  const page = await openPage(base);
  assert.match(page.html, /<form id="form"><input id="title"[^>]*><button>Add<\/button><\/form>/);
  // Submit only after the initial load, so that only a reload can show the new task.
  await assertListed(page, ['Walk dog']);
  const prevented = await page.submit('Buy milk');
  assert.ok(prevented, 'the browser must not reload the page on submit');
  await assertListed(page, ['Walk dog', 'Buy milk']);
  assert.strictEqual(page.inputValue(), '');
});

test('the page keeps the typed title when the task is not added', async (t) => {
  const { base, dataFile } = await start(t);
  await addTask(base, { title: 'Walk dog' });
  const page = await openPage(base);
  await assertListed(page, ['Walk dog']);
  fs.writeFileSync(dataFile, '');
  await page.submit('Buy milk');
  assert.strictEqual(page.inputValue(), 'Buy milk');
});

test('the page does not fail when the list cannot be loaded', async (t) => {
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, '');
  const page = await openPage(base);
  assert.strictEqual(typeof page.loaded?.then, 'function');
  await page.loaded;
  assert.deepStrictEqual(page.titles(), []);
});
