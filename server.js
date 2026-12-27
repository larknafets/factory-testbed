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
    try { tasks = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { return []; }
    // Files written before the flag existed have tasks without `done`.
    return tasks.map((task) => ({ ...task, done: task.done === true }));
  }

  function writeTasks(tasks) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(tasks, null, 2));
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    send(res, 200, readTasks());
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const tasks = readTasks();
      const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title, done: false };
      tasks.push(task);
      writeTasks(tasks);
      send(res, 201, task);
    });
  }

  function handleUpdateTask(req, res, id) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let done;
      try { done = JSON.parse(raw).done; } catch { done = undefined; }
      const tasks = readTasks();
      const task = tasks.find((t) => String(t.id) === id);
      if (!task) return send(res, 404, { error: 'not found' });
      if (typeof done !== 'boolean') return send(res, 400, { error: 'done must be true or false' });
      task.done = done;
      writeTasks(tasks);
      send(res, 200, task);
    });
  }

  function handleDeleteTask(req, res, id) {
    const tasks = readTasks();
    const index = tasks.findIndex((t) => String(t.id) === id);
    if (index === -1) return send(res, 404, { error: 'not found' });
    tasks.splice(index, 1);
    writeTasks(tasks);
    res.writeHead(204);
    res.end();
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && req.url === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    const taskPath = req.url.match(/^\/api\/tasks\/([^/?]+)$/);
    if (req.method === 'PATCH' && taskPath) return handleUpdateTask(req, res, taskPath[1]);
    if (req.method === 'DELETE' && taskPath) return handleDeleteTask(req, res, taskPath[1]);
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
