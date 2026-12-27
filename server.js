const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const MAX_BODY_BYTES = 64 * 1024;

// Answers 500 instead of crashing when the data file cannot be read or written.
function orFail(res, fn) {
  try { fn(); } catch (err) {
    console.error(err);
    send(res, 500, { error: 'task data unavailable' });
  }
}

function createServer(dataFile) {
  function readTasks() {
    let raw;
    try { raw = fs.readFileSync(dataFile, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return []; // nothing stored yet
      throw err; // never treat unreadable data as empty, the next add would overwrite it
    }
    const tasks = JSON.parse(raw);
    if (!Array.isArray(tasks)) throw new Error('data file does not hold a list');
    return tasks;
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    orFail(res, () => send(res, 200, readTasks()));
  }

  function handleAddTask(req, res) {
    let raw = '';
    let bytes = 0;
    req.setEncoding('utf8');
    req.on('data', (c) => {
      bytes += Buffer.byteLength(c);
      if (bytes <= MAX_BODY_BYTES) raw += c; // the rest is read but not kept
    });
    req.on('end', () => {
      if (bytes > MAX_BODY_BYTES) return send(res, 413, { error: 'body too large' });
      let title;
      try { ({ title } = JSON.parse(raw)); } catch { title = ''; }
      title = typeof title === 'string' ? title.trim() : '';
      if (!title) return send(res, 400, { error: 'title required' });
      orFail(res, () => {
        const tasks = readTasks();
        const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
        tasks.push(task);
        fs.mkdirSync(path.dirname(dataFile), { recursive: true });
        fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
        send(res, 201, task);
      });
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
