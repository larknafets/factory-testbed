const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendFailure(res, err) {
  console.error(err);
  send(res, 500, { error: 'internal error' });
}

function createServer(dataFile) {
  // The file holds { lastId, tasks }. lastId is the highest id ever given out,
  // so a deleted id is not reused. Older files are a plain array of tasks.
  function readData() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    } catch (err) {
      // Only a missing file is an empty list. Anything else must not be overwritten.
      if (err.code !== 'ENOENT') throw err;
      data = [];
    }
    if (Array.isArray(data)) data = { lastId: data.reduce((m, t) => Math.max(m, t.id), 0), tasks: data };
    // A lastId below a stored id (hand-edited file) would give out used ids.
    if (!Number.isInteger(data.lastId) || data.tasks.some((t) => t.id > data.lastId)) {
      throw new Error(`${dataFile}: lastId is missing or too low`);
    }
    return { lastId: data.lastId, tasks: data.tasks.map((t) => ({ ...t, done: t.done === true })) };
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res, query) {
    const values = query.getAll('done');
    if (values.length > 1 || values.some((v) => v !== 'true' && v !== 'false')) {
      return send(res, 400, { error: 'done must be true or false' });
    }
    const { tasks } = readData();
    send(res, 200, values.length ? tasks.filter((t) => String(t.done) === values[0]) : tasks);
  }

  function writeData(data) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    // Replace the file in one step, so a failed or killed write cannot truncate it.
    const tmpFile = `${dataFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2));
    fs.renameSync(tmpFile, dataFile);
  }

  // Calls back with the parsed request body, or undefined if it is not JSON.
  function readJsonBody(req, res, callback) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { body = undefined; }
      // The request listener's try has returned by now, so catch here too.
      try { callback(body); } catch (err) { sendFailure(res, err); }
    });
  }

  function handleSetTaskDone(req, res, id) {
    readJsonBody(req, res, (body) => {
      const done = body?.done;
      if (typeof done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
      const data = readData();
      const task = data.tasks.find((t) => t.id === id);
      if (!task) return send(res, 404, { error: 'not found' });
      task.done = done;
      writeData(data);
      send(res, 200, task);
    });
  }

  function handleDeleteTask(req, res, id) {
    const { lastId, tasks } = readData();
    const rest = tasks.filter((t) => t.id !== id);
    if (rest.length === tasks.length) return send(res, 404, { error: 'not found' });
    writeData({ lastId, tasks: rest });
    res.writeHead(204);
    res.end();
  }

  function handleAddTask(req, res) {
    readJsonBody(req, res, (body) => {
      let title;
      // String() throws on an object such as {"toString":1}.
      try { title = String(body?.title || '').trim(); } catch { title = ''; }
      if (!title) return send(res, 400, { error: 'title required' });
      const data = readData();
      const task = { id: ++data.lastId, title, done: false };
      data.tasks.push(task);
      writeData(data);
      send(res, 201, task);
    });
  }

  function handleIndex(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  function route(req, res) {
    if (req.method === 'GET' && req.url === '/health') return handleHealth(req, res);
    const [pathname, ...search] = req.url.split('?');
    if (req.method === 'GET' && pathname === '/api/tasks') {
      return handleListTasks(req, res, new URLSearchParams(search.join('?')));
    }
    if (req.method === 'POST' && req.url === '/api/tasks') return handleAddTask(req, res);
    const taskId = req.url.match(/^\/api\/tasks\/(\d+)$/);
    if (req.method === 'PATCH' && taskId) return handleSetTaskDone(req, res, Number(taskId[1]));
    if (req.method === 'DELETE' && taskId) return handleDeleteTask(req, res, Number(taskId[1]));
    if (req.method === 'GET' && req.url === '/') return handleIndex(req, res);
    send(res, 404, { error: 'not found' });
  }

  return http.createServer((req, res) => {
    try { route(req, res); } catch (err) { sendFailure(res, err); }
  });
}

module.exports = { createServer };

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer(path.join(__dirname, 'data', 'tasks.json')).listen(port, '0.0.0.0', () =>
    console.log(`listening on ${port}`));
}
