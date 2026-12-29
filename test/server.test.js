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
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile };
}

function postTask(base, title) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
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
  const res = await postTask(base, 'Buy milk');
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

for (const [name, body] of [
  ['a missing title', '{}'],
  ['a blank title', JSON.stringify({ title: '  ' })],
  ['an unreadable body', 'not json'],
]) {
  test(`POST /api/tasks rejects ${name}`, async (t) => {
    const { base } = await start(t);
    const res = await fetch(`${base}/api/tasks`, { method: 'POST', body });
    assert.strictEqual(res.status, 400);
  });
}

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) {
    assert.strictEqual((await postTask(base, title)).status, 201);
  }
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

// Runs the page's own script against the server, with only the DOM it touches.
function openPage(base, html) {
  let submit;
  const list = {
    items: [],
    set innerHTML(value) { this.items = []; },
    append(li) { this.items.push(li.textContent); },
  };
  const input = { value: '' };
  const form = { addEventListener: (type, handler) => { if (type === 'submit') submit = handler; } };
  vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], {
    document: { getElementById: (id) => ({ form, title: input, list })[id], createElement: () => ({}) },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  async function submitForm() {
    const event = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    await submit(event);
    return event;
  }
  return { list, input, submit: submitForm };
}

async function waitForTitles(list, titles) {
  for (let i = 0; i < 100 && list.items.join() !== titles.join(); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.deepStrictEqual(list.items, titles);
}

test('the page at / lists the titles', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await postTask(base, 'Walk dog')).status, 201);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<ul id="list">/);
  const page = openPage(base, html);
  await waitForTitles(page.list, ['Walk dog']);
});

test('the form on the page at / adds a task', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await postTask(base, 'Walk dog')).status, 201);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<form id="form">.*<input id="title".*<button>.*<\/form>/);
  const page = openPage(base, html);
  await waitForTitles(page.list, ['Walk dog']);
  page.input.value = 'Buy milk';
  const event = await page.submit();
  assert.strictEqual(event.defaultPrevented, true, 'submit must not reload the page');
  await waitForTitles(page.list, ['Walk dog', 'Buy milk']);
});

for (const [name, content] of [['unreadable', '[{"id":1,'], ['not a list', '{}']]) {
  test(`a data file that is ${name} answers 500 and is not overwritten`, async (t) => {
    const { base, dataFile } = await start(t);
    fs.writeFileSync(dataFile, content);
    assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
    assert.strictEqual((await postTask(base, 'Buy milk')).status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
    assert.strictEqual((await fetch(`${base}/health`)).status, 200);
  });
}

test('POST /api/tasks answers 413 to a body over the size limit', async (t) => {
  const { base } = await start(t);
  assert.strictEqual((await postTask(base, 'x'.repeat(20000))).status, 413);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

test('POST /api/tasks keeps characters split across chunks', async (t) => {
  const { base } = await start(t);
  const bytes = Buffer.from(JSON.stringify({ title: 'Käse' }));
  const cut = bytes.indexOf(0xc3) + 1;
  const title = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/tasks`, { method: 'POST' }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(JSON.parse(data).title));
    });
    req.on('error', reject);
    req.write(bytes.subarray(0, cut));
    setTimeout(() => req.end(bytes.subarray(cut)), 50);
  });
  assert.strictEqual(title, 'Käse');
});

for (const title of [123, true, { a: 1 }, ['a']]) {
  test(`POST /api/tasks rejects the title ${JSON.stringify(title)}`, async (t) => {
    const { base } = await start(t);
    assert.strictEqual((await postTask(base, title)).status, 400);
  });
}

test('the form keeps the text when the task is rejected', async (t) => {
  const { base } = await start(t);
  const page = openPage(base, await (await fetch(`${base}/`)).text());
  page.input.value = '   ';
  await page.submit();
  assert.strictEqual(page.input.value, '   ');
});

test('the page wraps long titles', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/`)).text(), /li \{ overflow-wrap: anywhere; \}/);
});
