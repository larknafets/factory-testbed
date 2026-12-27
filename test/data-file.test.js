const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { start, postTask } = require('../test-support/app');

async function assertPostRefusesDataFile(t, content) {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, content);
  assert.strictEqual((await postTask(base, 'Buy milk')).status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
}

async function assertGetAndPostRefuseDataFile(t, content) {
  await assertPostRefusesDataFile(t, content);
  const { base, dataFile } = await start(t);
  fs.writeFileSync(dataFile, content);
  assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
}

test('a truncated data file answers 500 and is left as it is', (t) =>
  assertGetAndPostRefuseDataFile(t, '[{"id":1,"title":"Walk dog"},{"id":2,"ti'));

test('a zero-byte data file answers 500 and is left as it is', (t) => assertGetAndPostRefuseDataFile(t, ''));

for (const content of ['{}', 'null', '"tasks"', '{"id":1,"title":"Walk dog"}']) {
  test(`a data file holding ${content} answers 500 and is left as it is`, (t) =>
    assertGetAndPostRefuseDataFile(t, content));
}

// Guards against reading every error as "no file yet". A directory fails to be
// read even for root, unlike a file without read permission.
test('a data file that cannot be read answers 500 and is left as it is', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { base, dataFile } = await start(t);
  fs.mkdirSync(dataFile);
  assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
  assert.strictEqual((await postTask(base, 'Buy milk')).status, 500);
  assert.deepStrictEqual(fs.readdirSync(dataFile), []);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

// Serves the data file from a process that may not write files beyond one
// block, so a longer write stops partway, as it does on a full disk. Node
// reports that as an error only when SIGXFSZ does not kill it first.
async function startWithFileSizeLimit(t, dataFile) {
  const script = `
    process.on('SIGXFSZ', () => {});
    const server = require(process.argv[1]).createServer(process.argv[2]);
    server.listen(0, () => console.log(server.address().port));
  `;
  const child = spawn(
    'sh',
    ['-c', 'ulimit -f 1 && exec "$0" "$@"', process.execPath, '-e', script,
      require.resolve('../server'), dataFile],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  t.after(() => child.kill());
  const [port] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  return `http://127.0.0.1:${String(port).trim()}`;
}

test('a write that fails partway answers 500 and keeps the stored tasks', async (t) => {
  const { dataFile } = await start(t);
  const content = JSON.stringify([{ id: 1, title: 'x'.repeat(4000) }]);
  fs.writeFileSync(dataFile, content);
  const base = await startWithFileSizeLimit(t, dataFile);
  assert.strictEqual((await postTask(base, 'Buy milk')).status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dataFile)), ['tasks.json']);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

for (const content of [
  '[null]', '[1]', '[{}]', '["a"]',
  '[{"title":"Walk dog"}]', '[{"id":"1","title":"Walk dog"}]', '[{"id":1.5,"title":"Walk dog"}]',
  '[{"id":1}]', '[{"id":1,"title":2}]',
  '[{"id":1,"title":"Walk dog"},null]',
]) {
  test(`a data file holding ${content} answers 500 and is left as it is`, (t) =>
    assertGetAndPostRefuseDataFile(t, content));
}
