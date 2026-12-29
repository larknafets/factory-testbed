const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { newDataFile, start, postTask } = require('../test-support/server');

async function listTasks(base) {
  return (await fetch(`${base}/api/tasks`)).json();
}

// For a store holding "Walk dog", once the cause of a failed add is gone.
async function assertRetryAdds(base) {
  assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 201);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Walk dog' }, { id: 2, title: 'Buy milk' }]);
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

for (const [name, content] of [['unparsable', '[{"id":1,'], ['not a list', '{"id":1}'],
  ['a list holding null', '[null]'], ['a list holding a number', '[{"id":1,"title":"Walk dog"},2]']]) {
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

test('a read-only data file answers 500, stays untouched and takes tasks once writable', async (t) => {
  const dataFile = newDataFile();
  const content = '[{"id":1,"title":"Walk dog"}]';
  fs.writeFileSync(dataFile, content, { mode: 0o444 });
  const { base } = await start(t, dataFile);
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 500);
  assert.deepStrictEqual(await res.json(), { error: 'cannot save task' });
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);

  fs.chmodSync(dataFile, 0o644);
  await assertRetryAdds(base);
});

test('a data folder that cannot be created answers 500 until the cause is gone', async (t) => {
  const parent = path.dirname(newDataFile());
  fs.chmodSync(parent, 0o555);
  t.after(() => fs.chmodSync(parent, 0o755));
  const { base } = await start(t, path.join(parent, 'data', 'tasks.json'));
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 500);
  assert.deepStrictEqual(await res.json(), { error: 'cannot save task' });
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);

  fs.chmodSync(parent, 0o755);
  assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 201);
  assert.deepStrictEqual(await listTasks(base), [{ id: 1, title: 'Buy milk' }]);
});

test('a write that fails on a full disk keeps the stored tasks', async (t) => {
  const dataFile = newDataFile();
  const content = '[{"id":1,"title":"Walk dog"}]';
  fs.writeFileSync(dataFile, content);
  const { base } = await start(t, dataFile);
  // like the real call on a full disk: the file is emptied, part of the data lands, then it throws
  const { writeFileSync } = fs;
  const fullDisk = t.mock.method(fs, 'writeFileSync', (file, data) => {
    writeFileSync(file, data.slice(0, 5));
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  });
  const res = await postTask(base, { title: 'Buy milk' });
  assert.strictEqual(res.status, 500);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), content);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dataFile)), ['tasks.json'], 'no leftover file');

  fullDisk.mock.restore();
  await assertRetryAdds(base);
});

test('adding a task keeps a symlinked data file and its permissions', async (t) => {
  const real = newDataFile();
  fs.writeFileSync(real, '[]');
  fs.chmodSync(real, 0o600);
  const link = newDataFile();
  fs.symlinkSync(real, link);
  const { base } = await start(t, link);
  assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 201);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.strictEqual(fs.statSync(real).mode & 0o777, 0o600);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(real, 'utf8')), [{ id: 1, title: 'Buy milk' }]);
});

test('adding a task through a dangling symlink creates the file it points to', async (t) => {
  const real = newDataFile();
  const link = newDataFile();
  const pointsTo = path.relative(path.dirname(link), real);
  fs.symlinkSync(pointsTo, link);
  const { base } = await start(t, link);
  assert.strictEqual((await postTask(base, { title: 'Buy milk' })).status, 201);
  assert.strictEqual(fs.readlinkSync(link), pointsTo);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(real, 'utf8')), [{ id: 1, title: 'Buy milk' }]);
});

test('POST /api/tasks answers 413 to a body over 64 KiB and stores nothing', async (t) => {
  const { base } = await start(t);
  const fits = 64 * 1024 - JSON.stringify({ title: '' }).length;
  const res = await postTask(base, { title: 'a'.repeat(fits + 1) });
  assert.strictEqual(res.status, 413);
  assert.deepStrictEqual(await res.json(), { error: 'request too large' });
  assert.strictEqual((await postTask(base, { title: 'ä'.repeat(40 * 1024) })).status, 413, 'counts bytes');
  assert.deepStrictEqual(await listTasks(base), []);
  assert.strictEqual((await postTask(base, { title: 'a'.repeat(fits) })).status, 201);
});

test('the temporary directories of the tests are removed', () => {
  const script = "process.stdout.write(require('./test-support/server').newDataFile())";
  const cwd = path.join(__dirname, '..');
  const dataFile = execFileSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8' });
  assert.ok(!fs.existsSync(path.dirname(dataFile)));
});
