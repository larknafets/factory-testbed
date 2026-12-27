const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { start } = require('../test-support/app');

const post = (base) =>
  fetch(`${base}/api/tasks`, {
    method: 'POST',
    body: JSON.stringify({ title: 'Buy milk' }),
    signal: AbortSignal.timeout(2000),
  });

async function assertPostRefused(t, content) {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, content);
  assert.strictEqual((await post(base)).status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
}

async function assertRefused(t, content) {
  await assertPostRefused(t, content);
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, content);
  assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
}

test('a truncated data file answers 500 and is left as it is', (t) =>
  assertRefused(t, '[{"id":1,"title":"Walk dog"},{"id":2,"ti'));

test('a zero-byte data file answers 500 and is left as it is', (t) => assertRefused(t, ''));

for (const content of ['{}', 'null', '"tasks"', '{"id":1,"title":"Walk dog"}']) {
  test(`a data file holding ${content} answers 500 and is left as it is`, (t) =>
    assertRefused(t, content));
}

test('a failing write answers 500 and the server keeps running', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  // Reads as missing, but cannot be written: a link into a missing directory.
  fs.symlinkSync(`${dataFile}.missing/tasks.json`, dataFile);
  assert.strictEqual((await post(base)).status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

test('a data file with an entry that is not a task does not crash the server on POST', (t) =>
  assertPostRefused(t, '[null]'));
