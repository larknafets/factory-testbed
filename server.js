const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const invalidDone = { error: 'done must be true or false' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req, onBody) {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => onBody(raw));
}

function createServer(dataFile) {
  // The data file holds `{ lastId, tasks }`, `lastId` being the highest id ever used.
  // Only a missing file counts as an empty list: a damaged one throws, so that no write replaces it.
  function readData() {
    let raw;
    try { raw = fs.readFileSync(dataFile, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return { lastId: 0, tasks: [] };
      throw error;
    }
    let data = JSON.parse(raw);
    // Files in the previous format are a plain array of tasks.
    if (Array.isArray(data)) data = { lastId: data.reduce((m, t) => Math.max(m, t.id), 0), tasks: data };
    // Files written before the flag existed have tasks without `done`.
    return { ...data, tasks: data.tasks.map((task) => ({ ...task, done: task.done === true })) };
  }

  function writeData(data) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(data, null, 2));
  }

  function withData(res, onData) {
    let data;
    try { data = readData(); } catch (error) {
      console.error(`cannot read ${dataFile}: ${error.message}`);
      return send(res, 500, { error: 'the task data cannot be read' });
    }
    onData(data);
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res, query) {
    const done = query.getAll('done');
    if (done.length > 1 || done.some((value) => value !== 'true' && value !== 'false')) {
      return send(res, 400, invalidDone);
    }
    withData(res, ({ tasks }) => {
      send(res, 200, tasks.filter((t) => done.every((value) => value === String(t.done))));
    });
  }

  function handleAddTask(req, res) {
    readBody(req, (raw) => {
      let title;
      try { title = String(JSON.parse(raw).title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      withData(res, (data) => {
        data.lastId += 1;
        const task = { id: data.lastId, title, done: false };
        data.tasks.push(task);
        writeData(data);
        send(res, 201, task);
      });
    });
  }

  function handleUpdateTask(req, res, id) {
    readBody(req, (raw) => {
      let done;
      try { done = JSON.parse(raw).done; } catch { done = undefined; }
      withData(res, (data) => {
        const task = data.tasks.find((t) => String(t.id) === id);
        if (!task) return send(res, 404, { error: 'not found' });
        if (typeof done !== 'boolean') return send(res, 400, invalidDone);
        task.done = done;
        writeData(data);
        send(res, 200, task);
      });
    });
  }

  function handleDeleteTask(req, res, id) {
    withData(res, (data) => {
      const index = data.tasks.findIndex((t) => String(t.id) === id);
      if (index === -1) return send(res, 404, { error: 'not found' });
      data.tasks.splice(index, 1);
      writeData(data);
      res.writeHead(204);
      res.end();
    });
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  return http.createServer((req, res) => {
    // Not `new URL`: it throws on malformed request paths like `//`.
    const [pathname, ...search] = req.url.split('?');
    if (req.method === 'GET' && pathname === '/health') return handleHealth(req, res);
    if (req.method === 'GET' && pathname === '/api/tasks') {
      return handleListTasks(req, res, new URLSearchParams(search.join('?')));
    }
    if (req.method === 'POST' && pathname === '/api/tasks') return handleAddTask(req, res);
    const taskPath = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (req.method === 'PATCH' && taskPath) return handleUpdateTask(req, res, taskPath[1]);
    if (req.method === 'DELETE' && taskPath) return handleDeleteTask(req, res, taskPath[1]);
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
