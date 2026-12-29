const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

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
    const isTask = (t) => t !== null && Number.isInteger(t.id) && typeof t.title === 'string';
    if (!Array.isArray(tasks) || !tasks.every(isTask)) throw new Error('data file holds no task list');
    return tasks;
  }

  // Answers 500 and returns nothing when the data file cannot be used.
  function readTasksOr500(res) {
    try { return readTasks(); } catch { send(res, 500, { error: 'data file unreadable' }); }
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const tasks = readTasksOr500(res);
    if (tasks) send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { ({ title } = JSON.parse(raw)); } catch {}
      title = typeof title === 'string' ? title.trim() : '';
      if (!title) return send(res, 400, { error: 'title required' });
      const tasks = readTasksOr500(res);
      if (!tasks) return;
      const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
      tasks.push(task);
      try {
        fs.mkdirSync(path.dirname(dataFile), { recursive: true });
        fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
      } catch {
        return send(res, 500, { error: 'data file unwritable' });
      }
      send(res, 201, task);
    });
  }

  function handleIndex(req, res) {
    let page;
    try {
      page = fs.readFileSync(path.join(__dirname, 'index.html'));
    } catch {
      return send(res, 500, { error: 'page unreadable' });
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page);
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
