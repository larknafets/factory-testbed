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

function postTask(base, task) {
  return fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify(task) });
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
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

test('POST /api/tasks keeps a character split across two body chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Büro' }));
  const cut = body.indexOf('ü') + 1; // between the two bytes of "ü"
  const task = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/tasks`, { method: 'POST' }, async (res) => {
      resolve(JSON.parse(Buffer.concat(await res.toArray())));
    });
    req.on('error', reject);
    // Pause only once the first half is on the wire, or both halves can arrive together.
    req.write(body.subarray(0, cut), () => setTimeout(() => req.end(body.subarray(cut)), 50));
  });
  assert.strictEqual(task.title, 'Büro');
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Büro']);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, {});
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) {
    await postTask(base, { title });
  }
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

// Serves the page from the server and runs its inline script against a fake DOM.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const list = {
    children: [],
    append(child) { this.children.push(child); },
    set innerHTML(value) { this.children = []; },
  };
  const form = { addEventListener(type, listener) { this[`on${type}`] = listener; } };
  const elements = { list, form, title: { value: '' } };
  const requests = [];
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => elements[id], createElement: () => ({}) },
    fetch(url, options) {
      // Read the body up front, so that nothing after a request waits on I/O.
      const request = fetch(`${base}${url}`, options).then(async (res) => {
        const body = await res.text();
        return { json: async () => JSON.parse(body) };
      });
      requests.push(request);
      return request;
    },
  });
  // Resolves once all requests are answered and the script has handled them.
  async function settle() {
    let seen;
    do {
      seen = requests.length;
      await Promise.all(requests);
      await new Promise(setImmediate);
    } while (requests.length > seen);
  }
  await settle();
  return {
    html,
    input: elements.title,
    titles: () => list.children.map((li) => li.textContent),
    async submit() {
      await form.onsubmit({ preventDefault() {} });
      await settle();
    },
  };
}

test('GET / lists the task titles', async (t) => {
  const { base } = await start(t);
  await postTask(base, { title: 'Walk dog' });
  await postTask(base, { title: 'Buy milk' });
  const page = await openPage(base);
  assert.deepStrictEqual(page.titles(), ['Walk dog', 'Buy milk']);
});

test('GET / has a form that adds a task', async (t) => {
  const { base } = await start(t);
  const page = await openPage(base);
  assert.match(page.html, /<form id="form"><input id="title"[^>]*><button>Add<\/button><\/form>/);
  page.input.value = 'Buy milk';
  await page.submit();
  const stored = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(stored, [{ id: 1, title: 'Buy milk' }]);
  assert.strictEqual(page.input.value, '');
  assert.deepStrictEqual(page.titles(), ['Buy milk']);
});
