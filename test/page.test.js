const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];

function element() {
  const listeners = {};
  return {
    children: [],
    dataset: {},
    style: {},
    value: '',
    textContent: '',
    set innerHTML(v) { this.children = []; },
    append(...nodes) { this.children.push(...nodes); },
    setAttribute() {},
    addEventListener(type, fn) { listeners[type] = fn; },
    fire(type) { return listeners[type]({ preventDefault() {} }); },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

// Runs the page's script. Every fetch stays pending until the test answers it.
function openPage() {
  const filters = ['all', 'open', 'done'].map((name) => Object.assign(element(), { dataset: { filter: name } }));
  const byId = { list: element(), form: element(), title: element(), error: element() };
  const requests = [];
  vm.runInNewContext(script, {
    document: {
      querySelectorAll: () => filters,
      getElementById: (id) => byId[id],
      createElement: element,
    },
    fetch: (url, options) => new Promise((resolve, reject) => {
      requests.push({
        url,
        options,
        async answer(body, status = 200) {
          resolve({ ok: status < 300, status, json: async () => body });
          await settle();
        },
        // The server cannot be reached.
        async fail() {
          reject(new TypeError('fetch failed'));
          await settle();
        },
      });
    }),
  });
  const rows = () => byId.list.children.filter((c) => typeof c !== 'string');
  return {
    requests,
    form: byId.form,
    input: byId.title,
    error: () => byId.error.textContent,
    filter: (name) => filters.find((f) => f.dataset.filter === name).fire('click'),
    titles: () => rows().map((li) => li.children[0].textContent),
    control: (action) => rows()[0].children.find((c) => c.dataset?.action === action),
  };
}

const openTask = { id: 1, title: 'open one', done: false };
const doneTask = { id: 2, title: 'done one', done: true };

test('an older list response does not overwrite the selected filter', async () => {
  const page = openPage();
  page.filter('open');
  page.filter('done');
  const [all, open, done] = page.requests;
  await done.answer([doneTask]);
  await open.answer([openTask]);
  await all.answer([openTask, doneTask]);
  assert.deepStrictEqual(page.titles(), ['done one']);
});

const changes = {
  adding: (page) => page.form.fire('submit'),
  toggling: (page) => page.control('toggle').fire('click'),
  deleting: (page) => page.control('delete').fire('click'),
};

for (const [name, change] of Object.entries(changes)) {
  test(`the reload after ${name} does not overwrite a filter selected meanwhile`, async () => {
    const page = openPage();
    await page.requests[0].answer([openTask]);
    change(page);
    await page.requests[1].answer({});
    const reload = page.requests[2];
    page.filter('done');
    await page.requests[3].answer([doneTask]);
    await reload.answer([openTask]);
    assert.deepStrictEqual(page.titles(), ['done one']);
  });

  test(`${name} while another filter is selected reloads that filter`, async () => {
    const page = openPage();
    await page.requests[0].answer([openTask]);
    change(page);
    page.filter('done');
    await page.requests[1].answer({});
    const [, , clicked, reload] = page.requests;
    assert.strictEqual(reload.url, '/api/tasks?done=true');
    await reload.answer([doneTask]);
    await clicked.answer([openTask]);
    assert.deepStrictEqual(page.titles(), ['done one']);
  });
}

for (const [task, done] of [[openTask, true], [doneTask, false]]) {
  test(`the toggle control sets done to ${done} and reloads the list`, async () => {
    const page = openPage();
    await page.requests[0].answer([task]);
    page.control('toggle').fire('click');
    const patch = page.requests[1];
    assert.strictEqual(patch.url, `/api/tasks/${task.id}`);
    assert.strictEqual(patch.options.method, 'PATCH');
    assert.deepStrictEqual(JSON.parse(patch.options.body), { done });
    assert.strictEqual(page.control('toggle').textContent, task.done ? 'Reopen' : 'Done');
    await patch.answer({});
    assert.strictEqual(page.requests[2].url, '/api/tasks');
  });
}

test('the delete control deletes its task and reloads the list', async () => {
  const page = openPage();
  await page.requests[0].answer([openTask]);
  assert.strictEqual(page.control('delete').textContent, 'Delete');
  page.control('delete').fire('click');
  const remove = page.requests[1];
  assert.strictEqual(remove.url, '/api/tasks/1');
  assert.strictEqual(remove.options.method, 'DELETE');
  await remove.answer({});
  assert.strictEqual(page.requests[2].url, '/api/tasks');
});

const failures = {
  'an error answer': (request) => request.answer({ error: 'internal error' }, 500),
  'no answer': (request) => request.fail(),
};

for (const [name, fail] of Object.entries(failures)) {
  test(`loading the list with ${name} shows a message instead of old tasks`, async () => {
    const page = openPage();
    await page.requests[0].answer([openTask]);
    page.filter('done');
    await fail(page.requests[1]);
    assert.deepStrictEqual(page.titles(), []);
    assert.strictEqual(page.error(), 'Could not load the tasks.');
    page.filter('all');
    assert.strictEqual(page.error(), '');
  });

  test(`adding with ${name} shows a message and keeps the input`, async () => {
    const page = openPage();
    await page.requests[0].answer([]);
    page.input.value = 'Buy milk';
    page.form.fire('submit');
    await fail(page.requests[1]);
    await page.requests[2].answer([]);
    assert.strictEqual(page.input.value, 'Buy milk');
    assert.strictEqual(page.error(), 'Could not save the change.');
  });

  for (const action of ['toggle', 'delete']) {
    test(`the ${action} control with ${name} shows a message and reloads the list`, async () => {
      const page = openPage();
      await page.requests[0].answer([openTask]);
      page.control(action).fire('click');
      await fail(page.requests[1]);
      await page.requests[2].answer([openTask]);
      assert.deepStrictEqual(page.titles(), ['open one']);
      assert.strictEqual(page.error(), 'Could not save the change.');
    });
  }
}

test('a failed out-of-date list request shows no message', async () => {
  const page = openPage();
  page.filter('done');
  const [all, done] = page.requests;
  await done.answer([doneTask]);
  await all.fail();
  assert.deepStrictEqual(page.titles(), ['done one']);
  assert.strictEqual(page.error(), '');
});
