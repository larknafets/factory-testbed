const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { once } = require('node:events');
const { json } = require('node:stream/consumers');
const { setTimeout: sleep } = require('node:timers/promises');
const { start, postTask, addTasks } = require('../test-support/app');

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
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

test('POST /api/tasks rejects an empty title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title: '  ' }) });
  assert.strictEqual(res.status, 400);
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({}) });
  assert.strictEqual(res.status, 400);
});

test('GET /api/tasks lists all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  await addTasks(base, ['Walk dog', 'Buy milk', 'Call mum']);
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

test('POST /api/tasks keeps a character that is split across two chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Käse 🧀' }));
  // Cut inside the two bytes of "ä" and inside the four bytes of the emoji.
  const cuts = [body.indexOf('ä') + 1, body.indexOf('🧀') + 2];
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  const answered = once(req, 'response');
  req.write(body.subarray(0, cuts[0]));
  await sleep(50);
  req.write(body.subarray(cuts[0], cuts[1]));
  await sleep(50);
  req.end(body.subarray(cuts[1]));
  const [res] = await answered;
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(await json(res), { id: 1, title: 'Käse 🧀' });
});

for (const title of [5, 0, true, {}, ['Buy milk']]) {
  test(`POST /api/tasks rejects the title ${JSON.stringify(title)}, which is not text`, async (t) => {
    const { base } = await start(t);
    assert.strictEqual((await postTask(base, title)).status, 400);
    assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
  });
}

test('POST /api/tasks answers 413 to a body above the limit and stores nothing', async (t) => {
  const { base } = await start(t);
  // Fewer characters than the limit, but more bytes.
  assert.strictEqual((await postTask(base, 'ä'.repeat(600_000))).status, 413);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
  assert.strictEqual((await postTask(base, 'x'.repeat(100_000))).status, 201);
});
