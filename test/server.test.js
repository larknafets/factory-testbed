const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, server, dataFile };
}

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify(body) });
}

// Runs the served page script against a fake document with the three elements it uses.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const list = {
    children: [],
    set innerHTML(value) { this.children = []; },
    append(child) { this.children.push(child); },
  };
  const form = { addEventListener(type, listener) { this[`on${type}`] = listener; } };
  const input = { value: '' };
  const elements = { form, title: input, list };
  vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], {
    document: { getElementById: (id) => elements[id], createElement: () => ({}) },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { form, input, titles: () => list.children.map((li) => li.textContent) };
}

// The page does not tell when it has finished listing, so wait for the titles.
async function assertListed(page, expected) {
  for (let i = 0; i < 100 && page.titles().join() !== expected.join(); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(page.titles(), expected);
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
  const res = await addTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) {
    await addTask(base, { title });
  }
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

test('POST /api/tasks keeps a character that arrives split over two chunks', async (t) => {
  const { base, server } = await start(t);
  const body = Buffer.from('{"title":"Café"}');
  const split = body.indexOf('é') + 1;
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  // Send the rest only once the server has read the first part, so the two cannot merge.
  server.once('request', (incoming) => incoming.once('data', () => req.end(body.subarray(split))));
  const response = new Promise((resolve, reject) => req.on('response', resolve).on('error', reject));
  req.write(body.subarray(0, split));
  const res = await response;
  res.setEncoding('utf8');
  let answer = '';
  for await (const chunk of res) answer += chunk;
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(JSON.parse(answer), { id: 1, title: 'Café' });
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

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('GET / has a form that adds a task and a list', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<form id="form">.*<input id="title".*<button>Add<\/button><\/form>/);
  assert.match(html, /<ul id="list"><\/ul>/);
});

test('the page lists the stored tasks and the one added through the form', async (t) => {
  const { base } = await start(t);
  await addTask(base, { title: 'Walk dog' });
  const page = await openPage(base);
  await assertListed(page, ['Walk dog']);

  page.input.value = 'Buy milk';
  let defaultPrevented = false;
  await page.form.onsubmit({ preventDefault: () => { defaultPrevented = true; } });

  assert.ok(defaultPrevented, 'the browser must not reload the page on submit');
  await assertListed(page, ['Walk dog', 'Buy milk']);
});

test('a damaged data file answers 500 and is not overwritten', async (t) => {
  const { base, dataFile } = await start(t);
  for (const damaged of ['[{"id":1,"title":"Walk', '{}']) {
    fs.writeFileSync(dataFile, damaged);
    assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
    assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), damaged);
  }
});

test('POST /api/tasks answers 500 when the task cannot be written and keeps serving', async (t) => {
  const { base, dataFile } = await start(t);
  const dir = path.dirname(dataFile);
  fs.chmodSync(dir, 0o500);
  t.after(() => fs.chmodSync(dir, 0o700));
  assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 500);
  fs.chmodSync(dir, 0o700);
  assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 201);
});

test('POST /api/tasks answers 413 to a body over 1 MiB and stores nothing', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: 'a'.repeat(1024 * 1024) });
  assert.strictEqual(res.status, 413);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('the page keeps the typed title when adding it fails', async (t) => {
  const { base, dataFile } = await start(t);
  await addTask(base, { title: 'Walk dog' });
  const page = await openPage(base);
  await assertListed(page, ['Walk dog']);
  fs.writeFileSync(dataFile, 'damaged');
  page.input.value = 'Buy milk';
  await page.form.onsubmit({ preventDefault() {} });
  assert.strictEqual(page.input.value, 'Buy milk');
});

test('the page labels the input and wraps long titles', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<input id="title" aria-label="New task"/);
  assert.match(html, /li \{ overflow-wrap: anywhere; \}/);
});

test('the page copes with a list that cannot be read', async (t) => {
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, 'damaged');
  const errors = [];
  const onError = (err) => errors.push(err);
  process.on('unhandledRejection', onError);
  t.after(() => process.off('unhandledRejection', onError));
  const page = await openPage(base);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(page.titles(), []);
});
