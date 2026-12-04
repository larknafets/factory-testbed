const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  function readStore() {
    let data;
    try { data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { data = []; }
    const list = Array.isArray(data) ? data : Array.isArray(data && data.tasks) ? data.tasks : [];
    const tasks = list.map((t) => ({ id: t.id, title: t.title, done: t.done === true }));
    const maxId = tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const stored = !Array.isArray(data) && data && Number.isInteger(data.nextId) ? data.nextId : 0;
    return { tasks, nextId: Math.max(stored, maxId + 1) };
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

  function taskIdOf(url) {
    const m = /^\/api\/tasks\/([^/?]+)$/.exec(url);
    if (!m) return null;
    return /^\d+$/.test(m[1]) ? Number(m[1]) : NaN;
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const filter = new URL(req.url, 'http://localhost').searchParams.get('done');
    if (filter !== null && filter !== 'true' && filter !== 'false') {
      return send(res, 400, { error: 'done must be true or false' });
    }
    const { tasks } = readStore();
    send(res, 200, filter === null ? tasks : tasks.filter((t) => t.done === (filter === 'true')));
  }

  function handleAddTask(req, res) {
    readBody(req, (body) => {
      const title = String((body && body.title) || '').trim();
      if (!title) return send(res, 400, { error: 'title required' });
      const store = readStore();
      const task = { id: store.nextId, title, done: false };
      store.tasks.push(task);
      store.nextId += 1;
      writeStore(store);
      send(res, 201, task);
    });
  }

  function handleUpdateTask(req, res) {
    const id = taskIdOf(req.url);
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

  function handleDeleteTask(req, res) {
    const id = taskIdOf(req.url);
    const store = readStore();
    const index = store.tasks.findIndex((t) => t.id === id);
    if (index === -1) return send(res, 404, { error: 'not found' });
    store.tasks.splice(index, 1);
    writeStore(store);
    res.writeHead(204);
    res.end();
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && pathname === '/api/tasks') return handleListTasks(req, res);
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    if (req.method === 'PATCH' && taskIdOf(req.url) !== null) return handleUpdateTask(req, res);
    if (req.method === 'DELETE' && taskIdOf(req.url) !== null) return handleDeleteTask(req, res);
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
