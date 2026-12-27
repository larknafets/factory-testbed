const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BODY_BYTES = 1_000_000;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  function readTasks() {
    let tasks;
    try {
      tasks = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    if (!Array.isArray(tasks)) throw new Error('data file does not hold a list');
    return tasks;
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function sendStorageError(res, err) {
    console.error(err);
    send(res, 500, { error: 'task storage failed' });
  }

  function handleListTasks(req, res) {
    let tasks;
    try { tasks = readTasks(); } catch (err) { return sendStorageError(res, err); }
    send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.setEncoding('utf8');
    let size = 0;
    // An oversized body is still read to the end, so the client receives the answer.
    req.on('data', (c) => {
      size += Buffer.byteLength(c);
      if (size <= MAX_BODY_BYTES) raw += c;
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return send(res, 413, { error: 'body too large' });
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      let task;
      try {
        const tasks = readTasks();
        task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
        tasks.push(task);
        fs.mkdirSync(path.dirname(dataFile), { recursive: true });
        fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
      } catch (err) {
        return sendStorageError(res, err);
      }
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
