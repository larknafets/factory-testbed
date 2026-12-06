const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { start, post } = require('./helpers');

// Runs the inline page script against a minimal fake DOM, with fetch
// resolving relative URLs against the real test server.
function runPage(html, base, requests) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const listeners = {};
  const list = {
    children: [],
    set innerHTML(v) { this.children = []; },
    append(el) { this.children.push(el); },
  };
  const input = { value: '' };
  const form = { addEventListener: (type, fn) => (listeners[type] = fn) };
  const elements = { list, title: input, form };
  const document = {
    getElementById: (id) => elements[id],
    createElement: () => ({ textContent: '' }),
  };
  const pending = new Set();
  const track = (promise) => {
    pending.add(promise);
    promise.finally(() => pending.delete(promise)).catch(() => {});
    return promise;
  };
  const fetchFn = (url, opts = {}) => {
    requests.push({ url, ...opts });
    return track(fetch(new URL(url, base), opts).then((res) => ({
      ok: res.ok,
      status: res.status,
      json: () => track(res.json()),
    })));
  };
  // Resolves once every request (and body read) the page started has finished.
  const settle = async () => {
    while (pending.size) {
      await Promise.allSettled([...pending]);
      await new Promise((r) => setImmediate(r));
    }
  };
  vm.runInNewContext(script, { document, fetch: fetchFn });
  return {
    titles: () => list.children.map((li) => li.textContent),
    input,
    settle,
    submit: () => listeners.submit({ preventDefault() {} }),
  };
}

test('GET / serves a page with a task list and a form wired to /api/tasks', async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /<ul id="list">/);
  assert.match(html, /<form id="form">/);
  assert.match(html, /\/api\/tasks/);
});

test('the page lists the titles of all stored tasks', async (t) => {
  const base = await start(t);
  await post(base, JSON.stringify({ title: 'Buy milk' }));
  await post(base, JSON.stringify({ title: 'Walk dog' }));
  const html = await (await fetch(`${base}/`)).text();
  const page = runPage(html, base, []);
  await page.settle();
  assert.deepStrictEqual(page.titles(), ['Buy milk', 'Walk dog']);
});

async function submitTitle(t, title) {
  const base = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  const requests = [];
  const page = runPage(html, base, requests);
  await page.settle();
  page.input.value = title;
  await page.submit();
  await page.settle();
  return { base, page, requests };
}

test('submitting the form POSTs to /api/tasks', async (t) => {
  const { requests } = await submitTitle(t, 'Buy milk');
  const sent = requests.find((r) => r.method === 'POST');
  assert.strictEqual(sent.url, '/api/tasks');
  assert.deepStrictEqual(JSON.parse(sent.body), { title: 'Buy milk' });
});

test('submitting the form sends a JSON Content-Type header', async (t) => {
  const { requests } = await submitTitle(t, 'Buy milk');
  const sent = requests.find((r) => r.method === 'POST');
  assert.strictEqual(sent.headers['Content-Type'], 'application/json');
});

test('submitting the form lists the new task', async (t) => {
  const { page } = await submitTitle(t, 'Buy milk');
  assert.deepStrictEqual(page.titles(), ['Buy milk']);
});

test('submitting the form clears the input', async (t) => {
  const { page } = await submitTitle(t, 'Buy milk');
  assert.strictEqual(page.input.value, '');
});

test('submitting the form stores the task', async (t) => {
  const { base } = await submitTitle(t, 'Buy milk');
  const stored = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(stored.map((x) => x.title), ['Buy milk']);
});

test('a rejected submit keeps the input and the list unchanged', async (t) => {
  const { page } = await submitTitle(t, '   ');
  assert.strictEqual(page.input.value, '   ');
  assert.deepStrictEqual(page.titles(), []);
});
