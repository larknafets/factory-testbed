const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  // The file is a plain array or an object { tasks, nextId }; both load.
  function readData() {
    let data;
    try { data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { data = null; }
    const raw = Array.isArray(data) ? data : Array.isArray(data && data.tasks) ? data.tasks : [];
    const tasks = raw.map((t) => ({ ...t, done: t.done === true }));
    const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const stored = data && !Array.isArray(data) && Number.isInteger(data.nextId) ? data.nextId : 0;
    return { tasks, nextId: Math.max(stored, maxId + 1) };
  }

  function readTasks() {
    return readData().tasks;
  }

  function writeData(tasks, nextId) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify({ tasks, nextId }, null, 2));
  }

  function writeTasks(tasks) {
    writeData(tasks, readData().nextId);
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const done = new URL(req.url, 'http://x').searchParams.get('done');
    if (done === null) return send(res, 200, readTasks());
    if (done !== 'true' && done !== 'false') return send(res, 400, { error: 'done must be true or false' });
    send(res, 200, readTasks().filter((t) => t.done === (done === 'true')));
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const { tasks, nextId } = readData();
      const task = { id: nextId, title, done: false };
      tasks.push(task);
      writeData(tasks, nextId + 1);
      send(res, 201, task);
    });
  }

  function handleToggleTask(req, res, id) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let done;
      try { done = JSON.parse(raw).done; } catch { done = undefined; }
      const tasks = readTasks();
      const task = tasks.find((t) => t.id === id);
      if (!task) return send(res, 404, { error: 'not found' });
      if (typeof done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
      task.done = done;
      writeTasks(tasks);
      send(res, 200, task);
    });
  }

  function handleDeleteTask(req, res, id) {
    const tasks = readTasks();
    if (!tasks.some((t) => t.id === id)) return send(res, 404, { error: 'not found' });
    writeTasks(tasks.filter((t) => t.id !== id));
    res.writeHead(204);
    res.end();
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const taskRoute = pathname.match(/^\/api\/tasks\/(\d+)$/);
    if (req.method === 'GET' && pathname === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && pathname === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && pathname === '/api/tasks') return handleAddTask(req, res);
    if (req.method === 'PATCH' && taskRoute) return handleToggleTask(req, res, Number(taskRoute[1]));
    if (req.method === 'DELETE' && taskRoute) return handleDeleteTask(req, res, Number(taskRoute[1]));
    if (req.method === 'GET' && pathname === '/') return handleIndex(req, res);
    send(res, 404, { error: 'not found' });
  });
}

module.exports = { createServer };

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer(path.join(__dirname, 'data', 'tasks.json')).listen(port, '0.0.0.0', () =>
    console.log(`listening on ${port}`));
}
