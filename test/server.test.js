const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, dataFile };
}

const add = (base, body) => fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify(body) });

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
  assert.strictEqual((await res.json()).title, 'Buy milk');
  const list = await (await fetch(`${base}/api/tasks`)).json();
  assert.deepStrictEqual(list.map((t) => t.title), ['Buy milk']);
});

test('POST /api/tasks rejects an empty title', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title: '  ' }) });
  assert.strictEqual(res.status, 400);
});

test('GET / serves the HTML page', async (t) => {
  const { base } = await start(t);
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<h1>Tasks<\/h1>/);
});

test('a damaged data file answers 500 and stays as it is', async (t) => {
  const { base, dataFile } = await start(t);
  for (const damaged of ['[{"id":1,', '{}']) {
    fs.writeFileSync(dataFile, damaged);
    assert.strictEqual((await fetch(`${base}/api/tasks`)).status, 500);
    assert.strictEqual((await add(base, { title: 'x' })).status, 500);
    assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), damaged);
  }
});

test('a character split across two chunks of the body stays whole', async (t) => {
  const { base } = await start(t);
  const body = Buffer.from(JSON.stringify({ title: 'Öl' }));
  const cut = body.indexOf(0xc3) + 1;
  const stored = await new Promise((resolve, reject) => {
    const req = require('node:http').request(`${base}/api/tasks`, { method: 'POST' }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c) => (text += c)).on('end', () => resolve(JSON.parse(text)));
    });
    req.on('error', reject);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 50);
  });
  assert.strictEqual(stored.title, 'Öl');
});

test('a failed write answers 500 and the server keeps running', async (t) => {
  const { base, dataFile } = await start(t);
  // a link into a directory that does not exist: reads like no file, cannot be written
  fs.symlinkSync(path.join(path.dirname(dataFile), 'missing', 'tasks.json'), dataFile);
  assert.strictEqual((await add(base, { title: 'x' })).status, 500);
  assert.strictEqual((await fetch(`${base}/health`)).status, 200);
});

test('POST /api/tasks rejects a title that is not text', async (t) => {
  const { base } = await start(t);
  for (const body of [{ title: {} }, { title: 5 }, null]) {
    assert.strictEqual((await add(base, body)).status, 400);
  }
});
