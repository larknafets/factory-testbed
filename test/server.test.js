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
  return { base: `http://127.0.0.1:${server.address().port}` };
}

const post = (base, body) => fetch(`${base}/api/tasks`, { method: 'POST', body });
const listTasks = async (base) => (await fetch(`${base}/api/tasks`)).json();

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

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await post(base, JSON.stringify({ title: 'Buy milk' }));
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

for (const [name, body] of [
  ['a missing title', '{}'],
  ['an empty body', ''],
  ['an unreadable body', '{not json'],
]) {
  test(`POST /api/tasks rejects ${name}`, async (t) => {
    const { base } = await start(t);
    const res = await post(base, body);
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await listTasks(base), []);
  });
}

test('GET /api/tasks answers all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) {
    await post(base, JSON.stringify({ title }));
  }
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

// The pause between writes makes the server read every chunk on its own.
async function postInChunks(base, chunks) {
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  const status = new Promise((resolve, reject) => {
    req.on('response', (res) => resolve(res.resume().statusCode));
    req.on('error', reject);
  });
  for (const chunk of chunks) {
    req.write(chunk);
    await new Promise((r) => setTimeout(r, 50));
  }
  req.end();
  return status;
}

test('POST /api/tasks keeps a character split across two chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Café für Zoë' }));
  const split = body.indexOf('é') + 1;
  assert.strictEqual(await postInChunks(base, [body.subarray(0, split), body.subarray(split)]), 201);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Café für Zoë' }]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

// Just enough of a DOM to run the page's own script against the real server.
function element(tag) {
  const listeners = {};
  return {
    tag,
    children: [],
    textContent: '',
    value: '',
    set innerHTML(html) {
      assert.strictEqual(html, '', 'the fake DOM can only clear innerHTML');
      this.children = [];
    },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, listener) { listeners[type] = listener; },
    dispatch(type, event) { return listeners[type](event); },
  };
}

async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const byId = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) byId[id] = element(tag);
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => byId[id] ?? null, createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { html, byId };
}

// The script does not hand out its promises, so wait for the list to catch up.
async function assertShows(list, titles) {
  const shown = () => list.children.map((li) => li.textContent);
  for (let i = 0; i < 200 && shown().join('\n') !== titles.join('\n'); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(shown(), titles);
}

test('the page at / shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  await post(base, JSON.stringify({ title: 'Walk dog' }));
  await post(base, JSON.stringify({ title: '<b>Buy milk</b>' }));
  const { byId } = await openPage(base);
  assert.strictEqual(byId.list.tag, 'ul');
  await assertShows(byId.list, ['Walk dog', '<b>Buy milk</b>']);
  assert.deepStrictEqual(byId.list.children.map((c) => c.tag), ['li', 'li']);
});

test('the form on the page at / adds a task', async (t) => {
  const { base } = await start(t);
  const { html, byId } = await openPage(base);
  const form = html.match(/<form id="form">([\s\S]*?)<\/form>/)[1];
  assert.match(form, /<input id="title"/);
  assert.match(form, /<button(?![^>]*\stype\s*=\s*["']?(?:button|reset)\b)[^>]*>/i);

  byId.title.value = 'Buy milk';
  let prevented = false;
  await byId.form.dispatch('submit', { preventDefault: () => (prevented = true) });

  assert.ok(prevented, 'the browser must not navigate away');
  assert.strictEqual(byId.title.value, '');
  await assertShows(byId.list, ['Buy milk']);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk' }]);
});
