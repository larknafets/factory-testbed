// Shared by the tests. Lives outside test/, where `node --test` would run it as a test file.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

// Each test file runs in its own process, which removes its directories when it ends.
const tempDirs = [];
process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function newDataFile() {
  tempDirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-')));
  return path.join(tempDirs.at(-1), 'tasks.json');
}

async function start(t, dataFile = newDataFile()) {
  const server = createServer(dataFile);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, server };
}

function postTask(base, body) {
  return fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

module.exports = { newDataFile, start, postTask };
