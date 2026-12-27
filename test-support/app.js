// Shared test setup. It lives outside test/ because `node --test` runs every
// file in there as a test file.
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

async function addTasks(base, titles) {
  for (const title of titles) {
    await fetch(`${base}/api/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
  }
}

module.exports = { start, addTasks };
