const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BODY_BYTES = 64 * 1024;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  // Returns null for a file that cannot be read, so that it is never overwritten.
  function readTasks() {
    try {
      const tasks = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      if (!Array.isArray(tasks)) throw new Error('not a JSON array');
      return tasks;
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      console.error(`cannot read ${dataFile}: ${err.message}`);
      return null;
    }
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const tasks = readTasks();
    if (!tasks) return send(res, 500, { error: 'cannot read tasks' });
    send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    let size = 0;
    req.setEncoding('utf8');
    // An oversized body is read to the end but not kept, so the client gets the 413.
    req.on('data', (c) => {
      size += Buffer.byteLength(c);
      if (size <= MAX_BODY_BYTES) raw += c;
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return send(res, 413, { error: 'body too large' });
      let title;
      try { title = JSON.parse(raw).title; } catch { title = ''; }
      title = typeof title === 'string' ? title.trim() : '';
      if (!title) return send(res, 400, { error: 'title required' });
      const tasks = readTasks();
      if (!tasks) return send(res, 500, { error: 'cannot read tasks' });
      const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
      tasks.push(task);
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
      send(res, 201, task);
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
