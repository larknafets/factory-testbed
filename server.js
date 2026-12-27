const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const isTask = (entry) =>
  entry !== null && typeof entry === 'object' &&
  Number.isInteger(entry.id) && typeof entry.title === 'string';

function createServer(dataFile) {
  function readTasks() {
    let raw;
    try {
      raw = fs.readFileSync(dataFile, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const tasks = JSON.parse(raw);
    if (!Array.isArray(tasks) || !tasks.every(isTask)) {
      throw new Error(`${dataFile} does not hold a JSON array of tasks`);
    }
    return tasks;
  }

  // Renaming a complete file over the data file is atomic, so a write that
  // fails partway cannot truncate the stored tasks.
  function writeTasks(tasks) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    const tempFile = `${dataFile}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tempFile, JSON.stringify(tasks, null, 2));
      fs.renameSync(tempFile, dataFile);
    } catch (e) {
      fs.rmSync(tempFile, { force: true });
      throw e;
    }
  }

  function sendServerError(res, error) {
    console.error(error);
    send(res, 500, { error: 'internal error' });
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    let tasks;
    try { tasks = readTasks(); } catch (e) { return sendServerError(res, e); }
    send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      try {
        const tasks = readTasks();
        const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
        tasks.push(task);
        writeTasks(tasks);
        send(res, 201, task);
      } catch (e) {
        sendServerError(res, e);
      }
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
