const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t, dataFile) {
  dataFile = dataFile || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  const stop = () => new Promise((r) => server.close(r));
  t.after(() => server.listening && server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile, stop };
}

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const add = (base, title) => fetch(`${base}/api/tasks`, json('POST', { title }));

test('DELETE /api/tasks/<id> answers 204', async (t) => {
  const { base } = await start(t);
  await add(base, 'Buy milk');
  const res = await fetch(`${base}/api/tasks/1`, { method: 'DELETE' });
  assert.strictEqual(res.status, 204);
});

test("DELETE /api/tasks/<id> answers 404 for an unknown id", async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks/99`, { method: "DELETE" });
  assert.strictEqual(res.status, 404);
});

test('deleting a task leaves the ids of the other tasks unchanged', async (t) => {
  const { base } = await start(t);
  await add(base, 'a');
  await add(base, 'b');
  await add(base, 'c');
  await fetch(`${base}/api/tasks/2`, { method: 'DELETE' });
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((x) => x.id), [1, 3]);
});

test('the id of a deleted highest task is not given to a new task', async (t) => {
  const { base } = await start(t);
  await add(base, 'a');
  await add(base, 'b');
  await fetch(`${base}/api/tasks/2`, { method: 'DELETE' });
  const res = await add(base, 'c');
  assert.strictEqual((await res.json()).id, 3);
});
