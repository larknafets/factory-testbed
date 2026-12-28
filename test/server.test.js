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

function addTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Runs the inline script of the served page against a stub DOM and a stub API.
// `page.fail.GET` or `page.fail.POST` replaces the stub's answer to that method;
// with `real` the script talks to the server at `base` instead.
async function openPage(base, titles, { fail = {}, real = false } = {}) {
  const html = await (await fetch(`${base}/`)).text();
  const pending = [];
  const track = (promise) => (pending.push(promise), promise);
  async function settle() {
    let seen;
    do {
      seen = pending.length;
      await Promise.allSettled(pending);
      await new Promise((r) => setImmediate(r));
    } while (pending.length > seen);
  }
  const element = (tag) => ({
    tag, children: [], listeners: {}, value: '', textContent: '',
    append(...nodes) { this.children.push(...nodes); },
    set innerHTML(v) { assert.strictEqual(v, ''); this.children = []; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  const byId = {};
  for (const [, tag, id] of html.matchAll(/<(\w+) id="(\w+)"/g)) byId[id] = element(tag);
  const stored = [...titles];
  const posts = [];
  async function stubFetch(url, options = {}) {
    assert.strictEqual(url, '/api/tasks');
    const failure = fail[options.method ?? 'GET'];
    if (failure) return failure();
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push(body);
      await new Promise((r) => setImmediate(r));
      stored.push(body.title);
    }
    const tasks = stored.map((title, i) => ({ id: i + 1, title }));
    return { ok: true, status: 200, json: async () => tasks };
  }
  async function realFetch(url, options) {
    const res = await fetch(`${base}${url}`, options);
    return { ok: res.ok, status: res.status, json: () => track(res.json()) };
  }
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => byId[id] ?? null, createElement: element },
    fetch: (url, options) => track((real ? realFetch : stubFetch)(url, options)),
  });
  await settle();
  return {
    html,
    posts,
    fail,
    loadError: () => byId.loadError.textContent,
    addError: () => byId.addError.textContent,
    input: byId.title,
    listed: () => byId.list.children.map((c) => [c.tag, c.textContent]),
    async submit() {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      await byId.form.listeners.submit(event);
      await settle();
      return event;
    },
  };
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await addTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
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

test('GET /api/tasks answers an empty array when nothing is stored', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Buy milk', 'Water plants', 'Answer mail']) await addTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Buy milk' },
    { id: 2, title: 'Water plants' },
    { id: 3, title: 'Answer mail' },
  ]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('the page script lists the task titles as li items on load', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base, ['Buy milk', 'Water plants']);
  assert.match(page.html, /<ul id="list">/);
  assert.deepStrictEqual(page.listed(), [['li', 'Buy milk'], ['li', 'Water plants']]);
});

test('the form markup holds the title input and a button', async (t) => {
  const { base } = await start(t);
  const { html } = await openPage(base, []);
  assert.match(html, /<form id="form"><input id="title"[^>]*><button>Add<\/button><\/form>/);
});

test('submit prevents default, POSTs the title, clears the input and reloads the list', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base, ['Buy milk']);
  page.input.value = 'Water plants';
  const event = await page.submit();
  assert.strictEqual(event.defaultPrevented, true);
  assert.deepStrictEqual(page.posts, [{ title: 'Water plants' }]);
  assert.strictEqual(page.input.value, '');
  assert.deepStrictEqual(page.listed(), [['li', 'Buy milk'], ['li', 'Water plants']]);
});

test('POST /api/tasks keeps a multibyte character split across chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Café' }));
  const cut = body.indexOf(Buffer.from('é')) + 1;
  const task = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/tasks`, { method: 'POST' }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve(JSON.parse(text)));
    });
    req.on('error', reject);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 50);
  });
  assert.strictEqual(task.title, 'Café');
});

for (const [name, content] of [
  ['unparsable', '[{"id":1,"title":"Buy'],
  ['not an array', '{}'],
  ['an array holding a non-task', '[null]'],
]) {
  test(`a data file that is ${name} answers 500 and stays untouched`, async (t) => {
    const { base, dataFile } = await start(t);
    fs.writeFileSync(dataFile, content);
    for (const res of [await addTask(base, { title: 'Buy milk' }), await fetch(`${base}/api/tasks`)]) {
      assert.strictEqual(res.status, 500);
      assert.deepStrictEqual(await res.json(), { error: 'task data unreadable' });
    }
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
    assert.strictEqual((await fetch(`${base}/health`)).status, 200);
  });
}

test('a data file that cannot be read answers 500', async (t) => {
  const { base, dataFile } = await start(t);
  fs.mkdirSync(dataFile);
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 500);
});

test('a data folder that cannot be created answers 500 and the server stays up', async (t) => {
  const { base, dataFile } = await start(t);
  // A dangling link: reading finds nothing, creating the folder fails, even as root.
  const folder = path.dirname(dataFile);
  fs.rmdirSync(folder);
  fs.symlinkSync(path.join(`${folder}-missing`, 'gone'), folder);
  const res = await addTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 500);
  assert.deepStrictEqual(await res.json(), { error: 'task not saved' });
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);

  fs.unlinkSync(folder);
  assert.strictEqual((await addTask(base, { title: 'Buy milk' })).status, 201);
});

test('a write that fails halfway keeps the stored tasks', async (t) => {
  const { base, dataFile } = await start(t);
  await addTask(base, { title: 'Buy milk' });
  const write = fs.writeFileSync;
  // A full disk: the file is opened and truncated, part of the data lands, then ENOSPC.
  const full = t.mock.method(fs, 'writeFileSync', (file, data) => {
    write(file, data.slice(0, 5));
    throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
  });
  assert.strictEqual((await addTask(base, { title: 'Water plants' })).status, 500);
  full.mock.restore();
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [{ id: 1, title: 'Buy milk' }]);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dataFile)), ['tasks.json']);
  assert.strictEqual((await addTask(base, { title: 'Water plants' })).status, 201);
});

// What the server answers when the data file is damaged or the task cannot be saved.
const errorAnswer = (status, error) => () => ({ ok: false, status, json: async () => ({ error }) });

const failedAdds = {
  'a 500 answer': errorAnswer(500, 'task not saved'),
  'a 400 answer': errorAnswer(400, 'title required'),
  'a non-JSON error body': () => ({ ok: false, status: 502, json: async () => JSON.parse('<html>') }),
  'a network error': () => Promise.reject(new TypeError('fetch failed')),
};

for (const [name, answer] of Object.entries(failedAdds)) {
  test(`adding a task that gets ${name} keeps the title and the list until a retry works`, async (t) => {
    const { base } = await start(t);
    const page = await openPage(base, ['Buy milk']);
    page.fail.POST = answer;
    page.input.value = 'Water plants';
    await page.submit();
    assert.strictEqual(page.addError(), 'Could not add the task.');
    assert.strictEqual(page.input.value, 'Water plants');
    assert.deepStrictEqual(page.listed(), [['li', 'Buy milk']]);

    delete page.fail.POST;
    await page.submit();
    assert.strictEqual(page.addError(), '');
    assert.strictEqual(page.input.value, '');
    assert.deepStrictEqual(page.listed(), [['li', 'Buy milk'], ['li', 'Water plants']]);
  });
}

const failedLoads = {
  'a 500 answer': errorAnswer(500, 'task data unreadable'),
  'a non-JSON error body': failedAdds['a non-JSON error body'],
  'a network error': failedAdds['a network error'],
  'an unreadable 200 body': () => ({ ok: true, status: 200, json: async () => JSON.parse('[{') }),
};

for (const [name, answer] of Object.entries(failedLoads)) {
  test(`a reload after adding that gets ${name} keeps the list until a later one works`, async (t) => {
    const { base } = await start(t);
    const page = await openPage(base, ['Buy milk']);
    page.fail.GET = answer;
    page.input.value = 'Water plants';
    await page.submit();
    // The task is stored, so the title goes: keeping it would invite a duplicate.
    assert.strictEqual(page.input.value, '');
    assert.strictEqual(page.addError(), '');
    assert.strictEqual(page.loadError(), 'Could not load the tasks.');
    assert.deepStrictEqual(page.listed(), [['li', 'Buy milk']]);

    delete page.fail.GET;
    page.input.value = 'Answer mail';
    await page.submit();
    assert.strictEqual(page.loadError(), '');
    assert.strictEqual(page.listed().length, 3);
  });

  test(`a first load that gets ${name} shows a message`, async (t) => {
    const { base } = await start(t);
    const page = await openPage(base, [], { fail: { GET: answer } });
    assert.strictEqual(page.loadError(), 'Could not load the tasks.');
  });
}

test('with a damaged data file the page reports both failures and keeps the title', async (t) => {
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, '{}');
  const page = await openPage(base, [], { real: true });
  assert.strictEqual(page.loadError(), 'Could not load the tasks.');
  page.input.value = 'Water plants';
  await page.submit();
  assert.strictEqual(page.addError(), 'Could not add the task.');
  assert.strictEqual(page.input.value, 'Water plants');
});
