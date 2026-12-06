// Shared test helpers. Not a test file: it defines no tests.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function start(t) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')), 'tasks.json');
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

// POSTs a raw body string to /api/tasks as JSON.
function post(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

module.exports = { start, post };
