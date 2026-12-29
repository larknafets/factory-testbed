const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const { newDataFile, start, postTask } = require('../test-support/server');

async function listTasks(base) {
  return (await fetch(`${base}/api/tasks`)).json();
}

test('GET /health answers ok', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok' });
});

test('POST /api/tasks answers 201 with the stored task', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 201);
  assert.deepStrictEqual(await res.json(), { id: 1, title: 'Buy milk' });
});

test('POST /api/tasks rejects a missing title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, {});
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await listTasks(base), []);
});

test('POST /api/tasks rejects a blank title', async (t) => {
  const { base } = await start(t);
  const res = await postTask(base, { title: '  ' });
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await listTasks(base), []);
});

test('GET /api/tasks answers 200 with all tasks in the order they were added', async (t) => {
  const { base } = await start(t);
  for (const title of ['Walk dog', 'Buy milk', 'Call mum']) await postTask(base, { title });
  const res = await fetch(`${base}/api/tasks`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), [
    { id: 1, title: 'Walk dog' },
    { id: 2, title: 'Buy milk' },
    { id: 3, title: 'Call mum' },
  ]);
});

test('stored tasks stay available after a restart', async (t) => {
  const dataFile = newDataFile();
  const first = await start(t, dataFile);
  await postTask(first.base, { title: 'Buy milk' });
  first.server.closeAllConnections();
  await new Promise((r) => first.server.close(r));
  const second = await start(t, dataFile);
  assert.deepStrictEqual(await listTasks(second.base), [{ id: 1, title: 'Buy milk' }]);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

for (const [name, content] of [['unparsable', '[{"id":1,'], ['not a list', '{"id":1}']]) {
  test(`a data file that is ${name} answers 500 and stays untouched`, async (t) => {
    const dataFile = newDataFile();
    fs.writeFileSync(dataFile, content);
    const { base } = await start(t, dataFile);
    assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
    assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
    assert.strictEqual((await fetch(`${base}/health`)).status, 200);
  });
}

test('a data file that cannot be read answers 500', async (t) => {
  const dataFile = newDataFile();
  fs.mkdirSync(dataFile); // reading a directory fails with an error other than "not found"
  const { base } = await start(t, dataFile);
  assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
  assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

test('POST /api/tasks rejects a title that is not a string', async (t) => {
  const { base } = await start(t);
  for (const title of [{}, ['Buy milk'], 42, true, null]) {
    const res = await postTask(base, { title });
    assert.strictEqual(res.status, 400, `title ${JSON.stringify(title)}`);
  }
  assert.deepStrictEqual(await listTasks(base), []);
});

test('POST /api/tasks rejects a body that is not an object with a title', async (t) => {
  const { base } = await start(t);
  for (const body of [null, ['Buy milk'], 42, 'Buy milk']) {
    const res = await postTask(base, body);
    assert.strictEqual(res.status, 400, `body ${JSON.stringify(body)}`);
  }
  assert.deepStrictEqual(await listTasks(base), []);
});

test('POST /api/tasks keeps a character that is split across two chunks', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Käse kaufen' }));
  const middle = body.indexOf('ä') + 1; // between the two bytes of "ä"
  const req = http.request(`${base}/api/tasks`, { method: 'POST' });
  const response = new Promise((resolve, reject) => req.on('response', resolve).on('error', reject));
  req.write(body.subarray(0, middle));
  await sleep(50);
  req.end(body.subarray(middle));
  (await response).resume();
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Käse kaufen' }]);
});
