const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const { start, addTasks } = require('../test-support/server');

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

for (const [name, body] of [
  ['a missing title', '{}'],
  ['a blank title', JSON.stringify({ title: '  ' })],
  ['a body that is not valid JSON', '{"title":'],
  ['a title that is an object', '{"title":{}}'],
  ['a title that is a number', '{"title":5}'],
  ['a title that is a list', '{"title":["a"]}'],
]) {
  test(`POST /api/tasks rejects ${name}`, async (t) => {
    const { base } = await start(t);
    const res = await fetch(`${base}/api/tasks`, { method: 'POST', body });
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
  });
}

test('POST /api/tasks keeps a character that is split across two chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Café' }));
  const split = body.indexOf('é') + 1; // between the two bytes of é
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  const response = new Promise((resolve, reject) => req.on('response', resolve).on('error', reject));
  req.write(body.subarray(0, split));
  await sleep(50); // let the server read the first chunk on its own
  req.end(body.subarray(split));
  (await response).resume();
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((task) => task.title), ['Café']);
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

test('POST /api/tasks rejects a body above the size limit', async (t) => {
  const { base } = await start(t);
  const body = JSON.stringify({ title: 'x'.repeat(70_000) });
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body });
  assert.strictEqual(res.status, 413);
  assert.deepStrictEqual(await (await fetch(`${base}/api/tasks`)).json(), []);
});

for (const [name, content] of [
  ['is cut off', '[{"id":1,"title":"Buy'],
  ['does not hold a list', '{}'],
]) {
  for (const method of ['GET', 'POST']) {
    test(`${method} /api/tasks answers 500 and keeps a data file that ${name}`, async (t) => {
      const { base, dataFile } = await start(t);
      fs.writeFileSync(dataFile, content);
      const body = method === 'POST' ? JSON.stringify({ title: 'Buy milk' }) : undefined;
      const res = await fetch(`${base}/api/tasks`, { method, body });
      assert.strictEqual(res.status, 500);
      assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
    });
  }
}

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});
