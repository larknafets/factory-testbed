// Runs the script of the served page against the real server and acts like a visitor. The DOM is a
// small stub built from the served markup; whatever it does not support throws.
// It lives in this file because `node --test` runs every file below `test/` as a test file.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../server');

// Reading or setting anything that `target` does not have throws. `await` looks for `then`.
function strict(target, name) {
  const check = (key) => {
    if (typeof key === 'string' && key !== 'then' && !(key in target)) {
      throw new Error(`the DOM stub has no ${name}.${key}`);
    }
  };
  return new Proxy(target, {
    get(_, key, receiver) {
      check(key);
      return Reflect.get(target, key, receiver);
    },
    set(_, key, value, receiver) {
      check(key);
      if (!Reflect.set(target, key, value, receiver)) throw new Error(`${name}.${key} is read-only`);
      return true;
    },
  });
}

function matchesCompound(element, compound) {
  const simple = /([a-z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(["']?)([^"'\]]*)\5)?\]/gy;
  const parts = [...compound.matchAll(simple)];
  if (!compound || parts.map(([text]) => text).join('') !== compound) {
    throw new Error(`the DOM stub does not support the selector ${compound}`);
  }
  return parts.every(([, tag, id, className, attribute, , value]) => {
    if (tag) return element._tag === tag;
    if (id) return element.id === id;
    if (className) return element.classList.contains(className);
    return attribute in element._attributes && (value === undefined || element._attributes[attribute] === value);
  });
}

// Supports lists of compound selectors with the descendant combinator.
function matches(element, selectors) {
  return selectors.split(',').some((selector) => {
    const compounds = selector.trim().split(/\s+/);
    if (!matchesCompound(element, compounds.pop())) return false;
    for (let outer = element._parent; outer instanceof Element && compounds.length; outer = outer._parent) {
      if (matchesCompound(outer, compounds.at(-1))) compounds.pop();
    }
    return compounds.length === 0;
  });
}

function descendants(node) {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

// The document, the content of a template and, as `Element`, every element. Text is a plain string.
class Container {
  _parent = null;
  _nodes = [];
  constructor(name) { return strict(this, name); }
  get children() { return this._nodes.filter((node) => node instanceof Element); }
  get firstElementChild() { return this.children[0] ?? null; }
  querySelectorAll(selectors) { return descendants(this).filter((element) => matches(element, selectors)); }
  querySelector(selectors) { return this.querySelectorAll(selectors)[0] ?? null; }
  append(...added) {
    for (const node of added) {
      if (node instanceof Element) {
        node.remove();
        node._parent = this;
        this._nodes.push(node);
      } else if (node instanceof Container) this.append(...node._nodes);
      else this._nodes.push(String(node));
    }
  }
  replaceChildren(...added) {
    for (const child of this.children) child.remove();
    this._nodes = [];
    this.append(...added);
  }
  cloneNode(deep = false) {
    const copy = this._copy();
    if (deep) copy.append(...this._nodes.map((node) => (node instanceof Element ? node.cloneNode(true) : node)));
    return copy;
  }
  _copy() { return new Container('fragment'); }
}

class Document extends Container {
  constructor() { super('document'); }
  getElementById(id) { return descendants(this).find((element) => element.id === id) ?? null; }
}

class Element extends Container {
  _tag = '';
  _attributes = {};
  _listeners = [];
  constructor(tag, attributes) {
    super(`<${tag}>`);
    this._tag = tag;
    this._attributes = { ...attributes };
  }
  _copy() { return createElement(this._tag, this._attributes); }
  get id() { return this._attributes.id ?? ''; }
  get className() { return this._attributes.class ?? ''; }
  set className(value) { this._attributes.class = String(value); }
  get classList() {
    const names = new Set(this.className.split(/\s+/).filter(Boolean));
    const toggle = (name, on = !names.has(name)) => {
      if (on) names.add(name); else names.delete(name);
      this.className = [...names].join(' ');
      return Boolean(on);
    };
    return strict({
      contains: (name) => names.has(name),
      add: (name) => { toggle(name, true); },
      remove: (name) => { toggle(name, false); },
      toggle,
    }, 'classList');
  }
  get dataset() {
    const data = Object.entries(this._attributes).filter(([name]) => name.startsWith('data-'));
    const camelCase = (name) => name.slice(5).replace(/-(.)/g, (_, letter) => letter.toUpperCase());
    return strict(Object.freeze(Object.fromEntries(data.map(([name, value]) => [camelCase(name), value]))), 'dataset');
  }
  get textContent() {
    return this._nodes.map((node) => (node instanceof Element ? node.textContent : node)).join('');
  }
  set textContent(text) { this.replaceChildren(text); }
  set innerHTML(html) {
    if (html !== '') throw new Error('the DOM stub can only clear innerHTML');
    this.replaceChildren();
  }
  remove() {
    if (this._parent) this._parent._nodes = this._parent._nodes.filter((node) => node !== this);
    this._parent = null;
  }
  addEventListener(type, listener, ...options) {
    if (options.length) throw new Error('the DOM stub does not support listener options');
    this._listeners.push({ type, listener });
  }
}

class Input extends Element {
  _checked = false;
  _value = '';
  constructor(tag, attributes) {
    super(tag, attributes);
    this._checked = 'checked' in attributes;
    this._value = attributes.value ?? '';
  }
  get checked() { return this._checked; }
  set checked(value) { this._checked = Boolean(value); }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
}

class Template extends Element {
  _content = new Container('template.content');
  get content() { return this._content; }
}

function createElement(tag, attributes) {
  return new ({ input: Input, template: Template }[tag] ?? Element)(tag, attributes);
}

// Builds the document and, like a browser, runs a script as soon as its end tag is read.
function parse(html, runScript) {
  const document = new Document();
  const open = [{ tag: '', container: document }];
  const token = /<!--[^]*?-->|<!doctype[^>]*>|<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>|[^<]+/giy;
  let end = 0;
  for (let match; (match = token.exec(html)); end = token.lastIndex) {
    const [text, slash, tag, source] = match;
    const { container } = open.at(-1);
    if (slash) {
      assert.strictEqual(tag, open.pop().tag, 'the end tags of the page match its start tags');
    } else if (tag) {
      const attributes = [...source.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)];
      const element = createElement(tag, Object.fromEntries(attributes.map(([, name, a, b, c]) => [name, a ?? b ?? c ?? ''])));
      container.append(element);
      if (tag === 'script' || tag === 'style') {
        const close = html.indexOf(`</${tag}>`, token.lastIndex);
        assert.notStrictEqual(close, -1, `the page closes its <${tag}>`);
        element.append(html.slice(token.lastIndex, close));
        token.lastIndex = close + `</${tag}>`.length;
        if (tag === 'script') {
          assert.strictEqual(source, '', 'the DOM stub only runs scripts without attributes');
          runScript(element.textContent, document);
        }
      } else if (!['meta', 'link', 'input', 'br', 'hr', 'img'].includes(tag)) {
        open.push({ tag, container: element instanceof Template ? element.content : element });
      }
    } else if (!text.startsWith('<')) container.append(text);
  }
  assert.strictEqual(end, html.length, `the page can be parsed at ${html.slice(end, end + 40)}`);
  assert.strictEqual(open.length, 1, 'the page closes all elements');
  return document;
}

function dispatch(target, type) {
  const event = { type, target, currentTarget: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  for (let element = target; element instanceof Element; element = element._parent) {
    event.currentTarget = element;
    for (const { type: listened, listener } of [...element._listeners]) {
      if (listened === type) listener.call(element, strict(event, 'event'));
    }
  }
  return !event.defaultPrevented;
}

function above(element, tag) {
  while (element instanceof Element && element._tag !== tag) element = element._parent;
  return element instanceof Element ? element : null;
}

function assertUsable(element) {
  assert.ok(element, 'the page shows the control');
  for (let node = element; node instanceof Element; node = node._parent) {
    for (const name of ['disabled', 'hidden']) assert.ok(!(name in node._attributes), `<${node._tag}> is not ${name}`);
  }
}

// What a browser does on a click on a checkbox, a radio button or a button.
function click(document, element) {
  assertUsable(element);
  const { type = 'submit', name } = element._attributes;
  if (element._tag === 'button') {
    const form = above(element, 'form');
    if (dispatch(element, 'click') && type === 'submit' && form) {
      assert.ok(!dispatch(form, 'submit'), 'the page prevents that the browser sends the form and reloads');
    }
    return;
  }
  assert.ok(element._tag === 'input' && ['checkbox', 'radio'].includes(type), `<${element._tag} type="${type}"> can be checked`);
  const before = element.checked;
  if (type === 'radio' && name) {
    for (const other of document.querySelectorAll(`[type="radio"][name="${name}"]`)) other.checked = false;
  }
  element.checked = type === 'radio' || !before;
  assert.ok(dispatch(element, 'click'), 'the page lets a click change the control');
  if (element.checked === before) return;
  dispatch(element, 'input');
  dispatch(element, 'change');
}

// Serves `tasks` and opens the page. Every action of the visitor waits until the page is idle.
// An error in a listener that runs later is an unhandled rejection, which fails the test.
async function openPage(t, tasks) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  fs.writeFileSync(dataFile, JSON.stringify({ lastId: tasks.length, tasks }));
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const requests = [];
  let pending = [];
  let held;

  async function request(url, options) {
    const res = await fetch(new URL(url, base), options);
    const text = await res.text();
    return strict({ ok: res.ok, status: res.status, text: async () => text, json: async () => JSON.parse(text) }, 'response');
  }

  function pageFetch(url, options = {}) {
    requests.push(`${options.method ?? 'GET'} ${url}`);
    const answer = request(url, options);
    pending.push(answer);
    if (!held) return answer;
    const release = held;
    held = undefined;
    return release.then(() => answer);
  }

  async function idle() {
    for (let round = 0; round < 20; round += 1) {
      const current = pending;
      pending = [];
      await Promise.all(current);
      // The page handles the answers in microtasks, which all run before this.
      await new Promise((r) => setImmediate(r));
      if (!pending.length) return;
    }
    throw new Error('the page does not stop sending requests');
  }

  const html = await (await fetch(base)).text();
  const document = parse(html, (script, readSoFar) => {
    vm.runInNewContext(script, { document: readSoFar, fetch: pageFetch }, { filename: 'index.html', timeout: 5000 });
  });
  await idle();

  const rows = () => document.querySelectorAll('li');
  const titleOf = (row) => row.querySelector('.title').textContent;
  const inRow = (title, selector) => rows().find((row) => titleOf(row) === title).querySelector(selector);
  const act = (element) => {
    click(document, element);
    return idle();
  };
  return {
    requests,
    rows: () => rows().map((row) => ({
      title: titleOf(row),
      checked: row.querySelector('[data-action="toggle"]').checked,
      done: row.classList.contains('done'),
    })),
    titles: () => rows().map(titleOf),
    // The last `text-decoration` in the style sheet that applies to the title, without specificity.
    decoration(title) {
      const css = document.querySelector('style').textContent.replace(/\/\*[^]*?\*\//g, '');
      return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .map(([, selectors, body]) => [selectors, body.match(/(?:^|[;\s])text-decoration(?:-line)?\s*:\s*([^;]+)/)?.[1].trim()])
        .filter(([selectors, value]) => value && matches(inRow(title, '.title'), selectors))
        .at(-1)?.[1] ?? 'none';
    },
    chosenFilters: () => document.querySelectorAll('[data-filter]')
      .filter((option) => option.checked).map((option) => option.dataset.filter),
    choose: (filter) => act(document.querySelector(`[data-filter="${filter}"]`)),
    toggle: (title) => act(inRow(title, '[data-action="toggle"]')),
    delete: (title) => act(inRow(title, '[data-action="delete"]')),
    enteredTitle: () => document.querySelector('form input').value,
    add(title) {
      const input = document.querySelector('form input');
      assertUsable(input);
      input.value = title;
      return act(document.querySelector('form button'));
    },
    // The page gets the answer to its next request only after calling the returned function.
    holdNextAnswer() {
      let release;
      held = new Promise((r) => { release = r; });
      return () => {
        release();
        return idle();
      };
    },
    storedTasks: async () => (await fetch(`${base}/api/tasks`)).json(),
  };
}

const milk = { id: 1, title: 'Buy milk', done: true };
const bread = { id: 2, title: 'Buy bread', done: false };
const eggs = { id: 3, title: 'Buy eggs', done: true };
const salt = { id: 4, title: 'Buy salt', done: false };
const mixedTasks = [milk, bread, eggs, salt];

test('the page shows every task with its title and flag when it is opened', async (t) => {
  const page = await openPage(t, mixedTasks);
  assert.deepStrictEqual(page.rows(), [
    { title: 'Buy milk', checked: true, done: true },
    { title: 'Buy bread', checked: false, done: false },
    { title: 'Buy eggs', checked: true, done: true },
    { title: 'Buy salt', checked: false, done: false },
  ]);
});

test('the page strikes through only done tasks', async (t) => {
  const page = await openPage(t, [milk, bread]);
  assert.match(page.decoration('Buy milk'), /\bline-through\b/);
  assert.doesNotMatch(page.decoration('Buy bread'), /\bline-through\b/);
});

test('the page starts with the filter for all tasks', async (t) => {
  const page = await openPage(t, mixedTasks);
  assert.deepStrictEqual(page.chosenFilters(), ['all']);
});

for (const [filter, before, url, titles] of [
  ['open', 'all', '/api/tasks?done=false', ['Buy bread', 'Buy salt']],
  ['done', 'all', '/api/tasks?done=true', ['Buy milk', 'Buy eggs']],
  ['all', 'open', '/api/tasks', ['Buy milk', 'Buy bread', 'Buy eggs', 'Buy salt']],
]) {
  test(`choosing the filter ${filter} shows the tasks that GET ${url} lists`, async (t) => {
    const page = await openPage(t, mixedTasks);
    await page.choose(before);
    await page.choose(filter);
    assert.deepStrictEqual(page.chosenFilters(), [filter]);
    assert.strictEqual(page.requests.at(-1), `GET ${url}`);
    assert.deepStrictEqual(page.titles(), titles);
  });
}

test('the page ignores a list answer overtaken by a newer request', async (t) => {
  const page = await openPage(t, mixedTasks);
  const releaseOpenTasks = page.holdNextAnswer();
  await page.choose('open');
  await page.choose('done');
  await releaseOpenTasks();
  assert.deepStrictEqual(page.titles(), ['Buy milk', 'Buy eggs']);
});

test('checking the toggle of an open task marks only that task as done', async (t) => {
  const page = await openPage(t, [bread, salt]);
  await page.toggle('Buy salt');
  assert.deepStrictEqual(page.rows(), [
    { title: 'Buy bread', checked: false, done: false },
    { title: 'Buy salt', checked: true, done: true },
  ]);
  assert.deepStrictEqual(await page.storedTasks(), [bread, { ...salt, done: true }]);
});

test('unchecking the toggle of a done task opens only that task again', async (t) => {
  const page = await openPage(t, [milk, eggs]);
  await page.toggle('Buy eggs');
  assert.deepStrictEqual(page.rows(), [
    { title: 'Buy milk', checked: true, done: true },
    { title: 'Buy eggs', checked: false, done: false },
  ]);
  assert.deepStrictEqual(await page.storedTasks(), [milk, { ...eggs, done: false }]);
});

test('the delete button of a task removes only that task', async (t) => {
  const page = await openPage(t, [milk, bread, eggs]);
  await page.delete('Buy bread');
  assert.deepStrictEqual(page.titles(), ['Buy milk', 'Buy eggs']);
  assert.deepStrictEqual(await page.storedTasks(), [milk, eggs]);
});

test('the form adds the entered title as an open task and empties the field', async (t) => {
  const page = await openPage(t, [milk]);
  await page.add('Buy bread');
  assert.deepStrictEqual(page.titles(), ['Buy milk', 'Buy bread']);
  assert.deepStrictEqual(await page.storedTasks(), [milk, bread]);
  assert.strictEqual(page.enteredTitle(), '');
});

for (const [action, filter, url, act, titles] of [
  ['checking a toggle', 'open', '/api/tasks?done=false', (page) => page.toggle('Buy bread'), ['Buy salt']],
  ['unchecking a toggle', 'done', '/api/tasks?done=true', (page) => page.toggle('Buy milk'), ['Buy eggs']],
  ['deleting a task', 'open', '/api/tasks?done=false', (page) => page.delete('Buy bread'), ['Buy salt']],
  ['adding a task', 'done', '/api/tasks?done=true', (page) => page.add('Buy tea'), ['Buy milk', 'Buy eggs']],
]) {
  test(`${action} keeps the filter ${filter}`, async (t) => {
    const page = await openPage(t, mixedTasks);
    await page.choose(filter);
    await act(page);
    assert.deepStrictEqual(page.chosenFilters(), [filter]);
    assert.strictEqual(page.requests.at(-1), `GET ${url}`);
    assert.deepStrictEqual(page.titles(), titles);
  });
}
