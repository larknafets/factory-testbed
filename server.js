const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// A failure of the data file answers this request with 500 and keeps the server running.
function guard(res, fn) {
  try { fn(); } catch (e) {
    console.error(e);
    send(res, 500, { error: 'internal error' });
  }
}

function createServer(dataFile) {
  // Only a missing file means "no tasks": a damaged one must not be overwritten by the next add.
  function readTasks() {
    let text;
    try { text = fs.readFileSync(dataFile, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const tasks = JSON.parse(text);
    if (!Array.isArray(tasks)) throw new Error('the data file holds no list');
    return tasks;
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    guard(res, () => send(res, 200, readTasks()));
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.setEncoding('utf8'); // keeps a character split across two chunks whole
    req.on('data', (c) => (raw += c));
    req.on('end', () => guard(res, () => {
      let title;
      try { title = JSON.parse(raw).title; } catch {}
      title = typeof title === 'string' ? title.trim() : '';
      if (!title) return send(res, 400, { error: 'title required' });
      const tasks = readTasks();
      const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
      tasks.push(task);
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
      send(res, 201, task);
    }));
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
