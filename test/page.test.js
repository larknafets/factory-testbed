const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function page(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
  return res.text();
}

test('page keeps its heading', async (t) => {
  assert.match(await page(t), /<h1>Tasks<\/h1>/);
});

test('page has a toggle control per task', async (t) => {
  assert.ok((await page(t)).includes('data-action="toggle"'));
});

test('page has a delete control per task', async (t) => {
  assert.ok((await page(t)).includes('data-action="delete"'));
});

test('page has a filter for all tasks', async (t) => {
  assert.ok((await page(t)).includes('data-filter="all"'));
});

test('page has a filter for open tasks', async (t) => {
  assert.ok((await page(t)).includes('data-filter="open"'));
});

test('page has a filter for done tasks', async (t) => {
  assert.ok((await page(t)).includes('data-filter="done"'));
});

test('page shows done tasks struck through', async (t) => {
  assert.ok((await page(t)).includes('line-through'));
});
