const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const { newDataFile, start, postTask } = require('../test-support/server');

// Just enough DOM for the page script. Only ids present in the served markup exist.
function createElement(tag) {
  const listeners = {};
  let text = '';
  return {
    tag,
    value: '',
    children: [],
    get textContent() { return text; },
    set textContent(v) { text = String(v); this.children = []; },
    set innerHTML(v) {
      assert.strictEqual(v, '', 'the fake DOM only supports clearing innerHTML');
      this.textContent = '';
    },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(type, fn) { listeners[type] = fn; },
    dispatch(type, event) { return listeners[type]?.(event); },
  };
}

// Serves the page, runs its script against the fake DOM and the real API.
async function openPage(t, titles = [], { dataFile = newDataFile(), afterAnswer } = {}) {
  const { base } = await start(t, dataFile);
  for (const title of titles) await postTask(base, { title });

  const html = await (await fetch(`${base}/`)).text();
  const elements = {};
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) elements[id] = createElement(tag);
  const document = { getElementById: (id) => elements[id] ?? null, createElement };
  const [, script] = html.match(/<script>([\s\S]*?)<\/script>/);
  const answers = []; // what the server answered to the page
  async function pageFetch(url, options) {
    const res = await fetch(new URL(url, base), options);
    answers.push(`${options?.method ?? 'GET'} ${res.status}`);
    afterAnswer?.(answers.at(-1));
    return res;
  }
  vm.runInNewContext(script, { document, fetch: pageFetch });

  const items = () => elements.list.children.map((c) => [c.tag, c.textContent]);
  return { base, html, elements, items, answers };
}

// The page script does not expose its pending work, so wait for the visible result.
async function eventually(check) {
  for (let i = 0; i < 200; i++) {
    try { return check(); } catch { await sleep(10); }
  }
  return check();
}

async function failedListLoad(answers) {
  await eventually(() => assert.ok(answers.includes('GET 500')));
  await sleep(50); // an error thrown by the page script fails the test meanwhile
}

test('the page shows the stored titles as a list', async (t) => {
  const { elements, items } = await openPage(t, ['Walk dog', '<b>Buy milk</b>']);
  assert.strictEqual(elements.list.tag, 'ul');
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog'], ['li', '<b>Buy milk</b>']]));
});

test('submitting the form on the page adds a task', async (t) => {
  const { base, html, elements, items } = await openPage(t, ['Walk dog']);
  const [, form] = html.match(/<form id="form">([\s\S]*?)<\/form>/);
  assert.match(form, /<input id="title"/);
  // a button submits its form unless its type says otherwise
  assert.match(form, /<button(?![^>]*\stype="(button|reset)")[\s>]/);
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog']]));

  elements.title.value = 'Buy milk';
  let prevented = false;
  await elements.form.dispatch('submit', { preventDefault: () => (prevented = true) });

  assert.ok(prevented, 'the browser must not reload the page');
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog'], ['li', 'Buy milk']]));
  assert.strictEqual(elements.title.value, '');
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
  ]);
});

async function submit(elements, title) {
  elements.title.value = title;
  await elements.form.dispatch('submit', { preventDefault: () => {} });
}

test('a failed add keeps the typed task, and a retry adds it', async (t) => {
  const dataFile = newDataFile();
  const { elements, items } = await openPage(t, ['Walk dog'], { dataFile });
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog']]));

  fs.chmodSync(dataFile, 0o444); // the server answers 500
  await submit(elements, 'Buy milk');
  assert.strictEqual(elements.title.value, 'Buy milk');
  assert.deepStrictEqual(items(), [['li', 'Walk dog']]);

  fs.chmodSync(dataFile, 0o644);
  await submit(elements, elements.title.value);
  assert.strictEqual(elements.title.value, '');
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog'], ['li', 'Buy milk']]));
});

test('an add the server rejects with 400 keeps what was typed', async (t) => {
  const { elements, answers } = await openPage(t);
  await submit(elements, '   '); // passes "required", blank for the server
  assert.ok(answers.includes('POST 400'));
  assert.strictEqual(elements.title.value, '   ');
});

test('a list that fails to reload after an add keeps the shown tasks', async (t) => {
  const dataFile = newDataFile();
  const afterAnswer = (answer) => {
    if (answer === 'POST 201') fs.writeFileSync(dataFile, 'broken');
  };
  const { elements, items, answers } = await openPage(t, ['Walk dog'], { dataFile, afterAnswer });
  await eventually(() => assert.deepStrictEqual(items(), [['li', 'Walk dog']]));

  await submit(elements, 'Buy milk');
  await failedListLoad(answers);
  assert.deepStrictEqual(items(), [['li', 'Walk dog']]);
});

test('a list that fails to load when the page opens raises no error', async (t) => {
  const dataFile = newDataFile();
  fs.writeFileSync(dataFile, 'broken');
  const { items, answers } = await openPage(t, [], { dataFile });
  await failedListLoad(answers);
  assert.deepStrictEqual(items(), []);
});

test('the page wraps a long title without spaces', async (t) => {
  const { html, items } = await openPage(t, ['a'.repeat(120)]);
  await eventually(() => assert.strictEqual(items().length, 1));
  assert.match(html, /li \{ overflow-wrap: anywhere; \}/);
});
