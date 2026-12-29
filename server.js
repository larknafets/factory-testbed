const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BODY_BYTES = 64 * 1024;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(dataFile) {
  function readTasks() {
    let raw;
    try {
      raw = fs.readFileSync(dataFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const tasks = JSON.parse(raw);
    const isTask = (t) => t !== null && typeof t === 'object';
    if (!Array.isArray(tasks) || !tasks.every(isTask)) throw new Error(`${dataFile} does not hold a task list`);
    return tasks;
  }

  // Answers 500 and returns undefined if the stored tasks cannot be read.
  function readTasksOrFail(res) {
    try {
      return readTasks();
    } catch (err) {
      console.error(err);
      send(res, 500, { error: 'cannot read tasks' });
    }
  }

  // Writes a temporary file and renames it over the data file, so that a write
  // which fails halfway (full disk) leaves the stored tasks as they were.
  function writeTasks(tasks) {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    let target = dataFile;
    let mode;
    try {
      target = fs.realpathSync(dataFile); // rename would replace a symlink itself
      fs.accessSync(target, fs.constants.W_OK); // rename would replace a read-only file
      mode = fs.statSync(target).mode;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // realpath gives up on a link to a missing file, so follow it by hand
      while (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
        target = path.resolve(fs.realpathSync(path.dirname(target)), fs.readlinkSync(target));
      }
    }
    const temp = `${target}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(tasks, null, 2));
      if (mode !== undefined) fs.chmodSync(temp, mode);
      fs.renameSync(temp, target);
    } finally {
      fs.rmSync(temp, { force: true }); // nothing left to remove after the rename
    }
  }

  // Answers 500 and returns false if the tasks cannot be saved.
  function writeTasksOrFail(res, tasks) {
    try {
      writeTasks(tasks);
      return true;
    } catch (err) {
      console.error(err);
      send(res, 500, { error: 'cannot save task' });
      return false;
    }
  }

  function handleHealth(req, res) {
    send(res, 200, { status: 'ok' });
  }

  function handleListTasks(req, res) {
    const tasks = readTasksOrFail(res);
    if (tasks) send(res, 200, tasks);
  }

  function handleAddTask(req, res) {
    let raw = '';
    let size = 0;
    req.setEncoding('utf8'); // holds back a character split across chunks
    // A body over the limit is still read to its end, so that the sender gets the answer.
    req.on('data', (c) => {
      size += Buffer.byteLength(c);
      if (size <= MAX_BODY_BYTES) raw += c;
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return send(res, 413, { error: 'request too large' });
      let title;
      try { title = JSON.parse(raw).title; } catch { title = ''; }
      title = typeof title === 'string' ? title.trim() : '';
      if (!title) return send(res, 400, { error: 'title required' });
      const tasks = readTasksOrFail(res);
      if (!tasks) return;
      const task = { id: tasks.reduce((m, t) => Math.max(m, t.id), 0) + 1, title };
      tasks.push(task);
      if (writeTasksOrFail(res, tasks)) send(res, 201, task);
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
