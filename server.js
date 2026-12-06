const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  function readData() {
    let data;
    try { data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { return { nextId: 1, tasks: [] }; }
    // Legacy format: a plain array of tasks, the counter is max id + 1.
    const stored = Array.isArray(data) ? data : data.tasks;
    const tasks = stored.map((t) => ({ ...t, done: t.done === true }));
    const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const valid = !Array.isArray(data) && Number.isInteger(data.nextId);
    const nextId = valid ? Math.max(data.nextId, maxId + 1) : maxId + 1;
    return { nextId, tasks };
  }

  function writeData(data) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(data, null, 2));
  }

  function readTasks() {
    return readData().tasks;
  }

  function writeTasks(tasks) {
    writeData({ nextId: readData().nextId, tasks });
  }

  function handleUpdateTask(req, res, id) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let done;
      try { done = JSON.parse(raw).done; } catch { done = undefined; }
      const tasks = readTasks();
      const task = tasks.find((t) => t.id === id);
      if (!task) return send(res, 404, { error: 'task not found' });
      if (typeof done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
      task.done = done;
      writeTasks(tasks);
      send(res, 200, task);
    });
  }

  function handleDeleteTask(req, res, id) {
    const tasks = readTasks();
    if (!tasks.some((t) => t.id === id)) return send(res, 404, { error: 'task not found' });
    writeTasks(tasks.filter((t) => t.id !== id));
    res.writeHead(204);
    res.end();
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const { searchParams } = new URL(req.url, 'http://localhost');
    const values = searchParams.getAll('done');
    if (values.length > 1 || (values.length === 1 && values[0] !== 'true' && values[0] !== 'false')) {
      return send(res, 400, { error: 'done must be true or false' });
    }
    const done = values[0];
    const tasks = readTasks();
    if (done === 'true') return send(res, 200, tasks.filter((t) => t.done));
    if (done === 'false') return send(res, 200, tasks.filter((t) => !t.done));
    send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const { nextId, tasks } = readData();
      const task = { id: nextId, title, done: false };
      tasks.push(task);
      writeData({ nextId: nextId + 1, tasks });
      send(res, 201, task);
    });
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && pathname === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && pathname === '/api/tasks') return handleAddTask(req, res);
    const taskMatch = pathname.match(/^\/api\/tasks\/(\d+)$/);
    if (req.method === 'PATCH' && taskMatch) return handleUpdateTask(req, res, Number(taskMatch[1]));
    if (req.method === 'DELETE' && taskMatch) return handleDeleteTask(req, res, Number(taskMatch[1]));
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
