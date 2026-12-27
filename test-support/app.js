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

// The timeout turns a server that never answers into a failed test.
const postTask = (base, title) =>
  fetch(`${base}/api/tasks`, {
    method: 'POST',
    body: JSON.stringify({ title }),
    signal: AbortSignal.timeout(2000),
  });

async function addTasks(base, titles) {
  for (const title of titles) await postTask(base, title);
}

module.exports = { start, postTask, addTasks };
