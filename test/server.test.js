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
  return { server, dataFile, base: `http://127.0.0.1:${server.address().port}` };
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

function postTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

// Sends the second part only once the server has received the first, so it really reads two chunks.
function postInTwoChunks(server, base, first, second) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    server.once('request', (incoming) => incoming.once('data', () => req.end(second)));
    req.write(first);
  });
}

// 2, 3 and 4 bytes in UTF-8.
for (const char of ['ü', '€', '🥛']) {
  test(`POST /api/tasks keeps ${char} intact when a chunk boundary splits it`, async (t) => {
    const { server, base } = await start(t);
    const title = `M${char}ll`;
    const body = Buffer.from(JSON.stringify({ title }));
    const inside = body.indexOf(char) + 1;
    const status = await postInTwoChunks(server, base, body.subarray(0, inside), body.subarray(inside));
    assert.strictEqual(status, 201);
    const res = await fetch(`${base}/api/tasks`);
    assert.deepStrictEqual(await res.json(), [{ id: 1, title }]);
  });
}

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, {});
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks answers 413 to a body over 1 MB and stores nothing', async (t) => {
  const { base, dataFile } = await start(t);
  const res = await postTask(base, { title: 'x'.repeat(1_000_000) });
  assert.strictEqual(res.status, 413);
  assert.strictEqual(fs.existsSync(dataFile), false);
});

for (const content of ['[{"id":1,"title":"Walk', '{}']) {
  test(`POST /api/tasks does not overwrite a data file holding ${content}`, async (t) => {
    const { base, dataFile } = await start(t);
    fs.writeFileSync(dataFile, content);
    const res = await postTask(base, { title: 'Buy milk' });
    assert.strictEqual(res.status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  });
}

test('GET /api/tasks answers 500 when the data file is corrupt', async (t) => {
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, 'not json');
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 500);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) await postTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

// Just enough DOM to run the page's own script against the real server.
function fakeElement(tag) {
  return {
    tag,
    children: [],
    listeners: {},
    textContent: '',
    value: '',
    set innerHTML(html) {
      assert.strictEqual(html, '', 'the fake DOM only supports clearing');
      this.children = [];
    },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  };
}

async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const elements = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) elements[id] = fakeElement(tag);
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => elements[id] ?? null, createElement: fakeElement },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { html, elements };
}

// The page does not signal when it has finished rendering, so poll for it.
async function assertListed(list, titles) {
  const listed = () => list.children.map((li) => li.textContent);
  for (let i = 0; i < 100 && listed().length !== titles.length; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(listed(), titles);
}

test('the page at / shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  await postTask(base, { title: 'Walk dog' });
  await postTask(base, { title: 'Buy milk' });
  const { elements } = await openPage(base);
  assert.strictEqual(elements.list.tag, 'ul');
  await assertListed(elements.list, ['Walk dog', 'Buy milk']);
  assert.deepStrictEqual(elements.list.children.map((c) => c.tag), ['li', 'li']);
});

// Polls too, so the check cannot race a POST the page did not await.
async function assertStored(base, titles) {
  const stored = async () => (await (await fetch(`${base}/api/tasks`)).json()).map((task) => task.title);
  let actual = await stored();
  for (let i = 0; i < 100 && actual.length !== titles.length; i++) {
    await new Promise((r) => setTimeout(r, 10));
    actual = await stored();
  }
  assert.deepStrictEqual(actual, titles);
}

test('the form on the page adds a task and lists it', async (t) => {
  const { base } = await start(t);
  await postTask(base, { title: 'Walk dog' });
  const { html, elements } = await openPage(base);
  await assertListed(elements.list, ['Walk dog']);
  assert.match(html, /<form id="form">.*<input id="title"[^>]*>.*<button>.*<\/form>/);

  elements.title.value = 'Buy milk';
  let prevented = false;
  await elements.form.listeners.submit({ preventDefault: () => (prevented = true) });

  assert.ok(prevented, 'the browser must not reload the page on submit');
  assert.strictEqual(elements.title.value, '');
  await assertListed(elements.list, ['Walk dog', 'Buy milk']);
  await assertStored(base, ['Walk dog', 'Buy milk']);
});

test('the form keeps the typed text when the server rejects it', async (t) => {
  const { base } = await start(t);
  const { elements } = await openPage(base);
  elements.title.value = '   ';
  await elements.form.listeners.submit({ preventDefault() {} });
  assert.strictEqual(elements.title.value, '   ');
});
