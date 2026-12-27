const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const MAX_BODY_BYTES = 64 * 1024;

function createServer(dataFile) {
  // Only a missing file means no tasks; a damaged one must not be overwritten by the next add.
  function readTasks() {
    let text;
    try { text = fs.readFileSync(dataFile, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const tasks = JSON.parse(text);
    if (!Array.isArray(tasks)) throw new Error('data file does not hold a task list');
    return tasks;
  }

  function fail(res, error) {
    console.error(error);
    send(res, 500, { error: 'task storage failed' });
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    try { send(res, 200, readTasks()); } catch (e) { fail(res, e); }
  }

  function storeTask(title) {
    const tasks = readTasks();
    const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
    tasks.push(task);
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
    return task;
  }

  function handleAddTask(req, res) {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY_BYTES) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return send(res, 413, { error: 'body too large' });
      let title;
      // Decode the whole body at once: a character can be split across two chunks.
      try { title = String(JSON.parse(Buffer.concat(chunks).toString('utf8')).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      try { send(res, 201, storeTask(title)); } catch (e) { fail(res, e); }
    });
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && req.url === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    if (req.method === 'GET' && req.url === '/') return handleIndex(req, res);
    send(res, 404, { error: 'not found' });
  });
}

module.exports = { createServer };

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer(path.join(__dirname, 'data', 'tasks.json')).listen(port, '0.0.0.0', () =>
    console.log(`listening on ${port}`));
}
