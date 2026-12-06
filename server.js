const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  // The data file is {nextId, tasks}; an old file is a bare array of tasks.
  function readStore() {
    let data;
    try { data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { data = []; }
    const isStore = Boolean(data) && Array.isArray(data.tasks);
    const raw = Array.isArray(data) ? data : isStore ? data.tasks : [];
    const tasks = raw.map((t) => ({ ...t, done: t.done === true }));
    const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const stored = isStore ? Number(data.nextId) || 0 : 0;
    return { nextId: Math.max(stored, maxId + 1), tasks };
  }

  function writeStore(store) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(store, null, 2));
  }

  function readTasks() {
    return readStore().tasks;
  }

  function writeTasks(tasks) {
    writeStore({ nextId: readStore().nextId, tasks });
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res, query) {
    const done = query.get('done');
    if (done === null) return send(res, 200, readTasks());
    if (done !== 'true' && done !== 'false') return send(res, 400, { error: 'done must be true or false' });
    return send(res, 200, readTasks().filter((t) => t.done === (done === 'true')));
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const { nextId, tasks } = readStore();
      const task = { id: nextId, title, done: false };
      tasks.push(task);
      writeStore({ nextId: nextId + 1, tasks });
      send(res, 201, task);
    });
  }

  function handleSetTaskDone(req, res, id) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let done;
      try { done = JSON.parse(raw).done; } catch { return send(res, 400, { error: 'invalid JSON' }); }
      if (typeof done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
      const tasks = readTasks();
      const task = tasks.find((t) => t.id === id);
      if (!task) return send(res, 404, { error: 'not found' });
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
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/api/tasks') return handleListTasks(req, res, searchParams);
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    const match = req.method === 'PATCH' && /^\/api\/tasks\/(\d+)$/.exec(req.url);
    if (match) return handleSetTaskDone(req, res, Number(match[1]));
    const delMatch = req.method === 'DELETE' && /^\/api\/tasks\/(\d+)$/.exec(req.url);
    if (delMatch) return handleDeleteTask(req, res, Number(delMatch[1]));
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
