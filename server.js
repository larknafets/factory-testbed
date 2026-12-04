const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  // File format: { nextId, tasks }. The old format was a bare array of tasks.
  function readStore() {
    let data;
    try { data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { return { nextId: 1, tasks: [] }; }
    const raw = Array.isArray(data) ? data : Array.isArray(data && data.tasks) ? data.tasks : [];
    const tasks = raw.map((t) => ({ id: t.id, title: t.title, done: t.done === true }));
    const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const stored = Array.isArray(data) ? 0 : Number(data && data.nextId) || 0;
    return { nextId: Math.max(stored, maxId + 1), tasks };
  }

  function readTasks() {
    return readStore().tasks;
  }

  function writeStore(store) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(store, null, 2));
  }

  function readBody(req, cb) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { body = undefined; }
      cb(body);
    });
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const value = new URL(req.url, 'http://localhost').searchParams.get('done');
    if (value !== null && value !== 'true' && value !== 'false') {
      return send(res, 400, { error: 'done must be true or false' });
    }
    const tasks = readTasks();
    send(res, 200, value === null ? tasks : tasks.filter((t) => t.done === (value === 'true')));
  }

  function handleAddTask(req, res) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const store = readStore();
      const task = { id: store.nextId, title, done: false };
      store.tasks.push(task);
      store.nextId += 1;
      writeStore(store);
      send(res, 201, task);
    });
  }

  function handleSetTaskDone(req, res, id) {
    readBody(req, (body) => {
      const store = readStore();
      const task = store.tasks.find((t) => t.id === id);
      if (!task) return send(res, 404, { error: 'not found' });
      if (!body || typeof body.done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
      task.done = body.done;
      writeStore(store);
      send(res, 200, task);
    });
  }

  function handleDeleteTask(req, res, id) {
    const store = readStore();
    if (!store.tasks.some((t) => t.id === id)) return send(res, 404, { error: 'not found' });
    store.tasks = store.tasks.filter((t) => t.id !== id);
    writeStore(store);
    res.writeHead(204);
    res.end();
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && req.url.split('?')[0] === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    const m = /^\/api\/tasks\/(\d+)$/.exec(req.url);
    if (m && req.method === 'PATCH') return handleSetTaskDone(req, res, Number(m[1]));
    if (m && req.method === 'DELETE') return handleDeleteTask(req, res, Number(m[1]));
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
