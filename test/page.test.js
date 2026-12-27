const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const { start, addTasks } = require('../test-support/server');

// Loads the page at `/` and runs its script against a minimal fake DOM.
// Only elements with an id in the served HTML exist; fetch goes to the real server.
async function openPage(base) {
  const html = await (await fetch(`${base}/`)).text();
  const element = (tag) => ({
    tag,
    children: [],
    listeners: {},
    value: '',
    textContent: '',
    set innerHTML(v) {
      assert.strictEqual(v, '', 'the fake DOM only supports clearing');
      this.children = [];
    },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  const byId = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*?\sid="([^"]+)"/g)) byId[id] = element(tag);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, {
    document: { getElementById: (id) => byId[id] ?? null, createElement: element },
    fetch: (url, options) => fetch(new URL(url, base), options),
  });
  return { html, byId };
}

async function eventually(check) {
  for (let i = 0; i < 100; i++) {
    try { return await check(); } catch { await sleep(10); }
  }
  return check();
}

const shownTitles = ({ byId }) => byId.list.children.map((li) => li.textContent);

test('the page at / shows the task titles as a list', async (t) => {
  const { base } = await start(t);
  await addTasks(base, ['Walk dog', 'Buy milk']);
  const page = await openPage(base);
  assert.strictEqual(page.byId.list.tag, 'ul');
  await eventually(() => assert.deepStrictEqual(shownTitles(page), ['Walk dog', 'Buy milk']));
  assert.deepStrictEqual(page.byId.list.children.map((c) => c.tag), ['li', 'li']);
});

test('submitting the form on the page at / adds a task', async (t) => {
  const { base } = await start(t);
  await addTasks(base, ['Walk dog']);
  const page = await openPage(base);
  await eventually(() => assert.deepStrictEqual(shownTitles(page), ['Walk dog']));

  // The input and a submit button must be inside the form, so a visitor can submit it.
  const form = page.html.match(/<form[^>]*\sid="form"[^>]*>([\s\S]*?)<\/form>/)[1];
  assert.match(form, /<input[^>]*\sid="title"/);
  assert.match(form, /<button(?![^>]*type="(button|reset)")[^>]*>/);

  page.byId.title.value = 'Buy milk';
  let prevented = false;
  await page.byId.form.listeners.submit({ preventDefault: () => { prevented = true; } });

  assert.ok(prevented, 'the browser must not navigate away');
  const stored = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(stored.map((task) => task.title), ['Walk dog', 'Buy milk']);
  await eventually(() => assert.deepStrictEqual(shownTitles(page), ['Walk dog', 'Buy milk']));
});

test('the form on the page at / keeps the text when the server rejects it', async (t) => {
  const { base } = await start(t);
  await addTasks(base, ['Walk dog']);
  const page = await openPage(base);
  await eventually(() => assert.deepStrictEqual(shownTitles(page), ['Walk dog'])); // first load done
  page.byId.title.value = '   ';
  await page.byId.form.listeners.submit({ preventDefault: () => {} });
  assert.strictEqual(page.byId.title.value, '   ');
});

test('a long title without spaces wraps on the page at /', async (t) => {
  const { base } = await start(t);
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /li\s*\{[^}]*overflow-wrap:\s*anywhere/);
});
