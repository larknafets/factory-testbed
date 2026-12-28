const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BODY_BYTES = 1024 * 1024;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  function readTasks() {
    let raw;
    try { raw = fs.readFileSync(dataFile, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const tasks = JSON.parse(raw);
    if (!Array.isArray(tasks)) throw new Error('data file does not hold a list');
    return tasks;
  }

  function fail(res, err) {
    console.error(err);
    send(res, 500, { error: 'storage failed' });
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    try { send(res, 200, readTasks()); } catch (err) { fail(res, err); }
  }

  function handleAddTask(req, res) {
    let raw = '';
    let size = 0;
    req.setEncoding('utf8');
    req.on('data', (c) => {
      if (res.writableEnded) return;
      size += Buffer.byteLength(c);
      if (size > MAX_BODY_BYTES) return send(res, 413, { error: 'body too large' });
      raw += c;
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      try {
        const tasks = readTasks();
        const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
        tasks.push(task);
        fs.mkdirSync(path.dirname(dataFile), { recursive: true });
        fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
        send(res, 201, task);
      } catch (err) { fail(res, err); }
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
