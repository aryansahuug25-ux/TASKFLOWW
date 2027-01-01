'use strict';

const express = require('express');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const ALLOWED_STATUS = new Set(['todo', 'in-progress', 'done']);
const ALLOWED_PRIORITY = new Set(['low', 'medium', 'high']);

// Use Redis when its credentials exist (on Vercel), otherwise local JSON files.
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
let redis = null;
if (REDIS_URL && REDIS_TOKEN) {
  const { Redis } = require('@upstash/redis');
  redis = new Redis({ url: REDIS_URL, token: REDIS_TOKEN, automaticDeserialization: false });
}
const redisKey = file => `taskflow:${path.basename(file, '.json')}`;

app.disable('x-powered-by');
app.use(require('helmet')({
  // Firebase communicates with its sign-in popup using window.opener.
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  contentSecurityPolicy: { directives: {
    scriptSrc: ["'self'", 'https://www.gstatic.com', 'https://apis.google.com', 'https://accounts.google.com'],
    connectSrc: ["'self'", 'https://*.googleapis.com', 'https://www.gstatic.com', 'https://taskflow-pro-f45d6.firebaseapp.com'],
    frameSrc: ["'self'", 'https://taskflow-pro-f45d6.firebaseapp.com', 'https://accounts.google.com'],
    imgSrc: ["'self'", 'blob:', 'data:'],
    mediaSrc: ["'self'", 'blob:', 'data:'],
    frameAncestors: ["'none'"], objectSrc: ["'none'"], formAction: ["'self'"],
    upgradeInsecureRequests: process.env.VERCEL ? [] : null
  } }
}));
const defaultJson = express.json({ limit: '100kb' });
const extractJson = express.json({ limit: '6mb' });
app.use((req, res, next) => req.path === '/api/assistant/extract' ? extractJson(req, res, next) : defaultJson(req, res, next));
app.use(express.static(path.join(__dirname, 'public')));

function parseCollection(raw) {
  if (raw == null) return [];
  const items = JSON.parse(raw);
  if (!Array.isArray(items)) throw new Error('Invalid collection format');
  return items;
}

const pending = new Map();
const compareAndSet = `
  local current = redis.call('GET', KEYS[1]) or ''
  if current ~= ARGV[1] then return 0 end
  redis.call('SET', KEYS[1], ARGV[2])
  return 1
`;

// A Redis conflict can replay change, so keep side effects outside the callback.
async function updateCollection(file, change) {
  if (redis) {
    const key = redisKey(file);
    for (let attempt = 0; attempt < 10; attempt++) {
      const raw = await redis.get(key);
      const items = parseCollection(raw);
      const result = change(items);
      if (!result) return null;
      if (Number(await redis.eval(compareAndSet, [key], [raw ?? '', JSON.stringify(items)])) === 1) return result;
    }
    throw new Error('Concurrent updates exceeded retry limit');
  }

  // Serialize the entire read-modify-write operation per local file.
  const operation = (pending.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const items = await readCollection(file);
    const result = change(items);
    if (result) await writeCollection(file, items);
    return result;
  });
  pending.set(file, operation);
  try {
    return await operation;
  } finally {
    if (pending.get(file) === operation) pending.delete(file);
  }
}

async function readCollection(file) {
  if (redis) return parseCollection(await redis.get(redisKey(file)));
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    return parseCollection(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

async function writeCollection(file, items) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const temporaryFile = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const payload = JSON.stringify(items, null, 2);
  await fs.writeFile(temporaryFile, payload, 'utf8');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.rename(temporaryFile, file);
      return;
    } catch (error) {
      if ((error.code === 'EPERM' || error.code === 'EBUSY') && attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 60 * (attempt + 1)));
        continue;
      }
      if (error.code === 'EPERM' || error.code === 'EBUSY') {
        await fs.writeFile(file, payload, 'utf8');
        await fs.unlink(temporaryFile).catch(() => {});
        return;
      }
      throw error;
    }
  }
}

function isRealISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateTask(input, partial = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Request body must be an object.' };
  const value = {};
  const fields = ['title', 'description', 'dueDate', 'priority', 'status'];

  if (Object.keys(input).some(name => !fields.includes(name)) || (partial && !Object.keys(input).length)) {
    return { error: 'Send only supported task fields.' };
  }
  if (!partial || input.title !== undefined) {
    if (typeof input.title !== 'string' || !input.title.trim()) return { error: 'Please enter a task title.' };
    if (input.title.trim().length > 100) return { error: 'Task titles must be 100 characters or fewer.' };
    value.title = input.title.trim();
  }
  if (!partial || input.description !== undefined) {
    if (input.description !== undefined && typeof input.description !== 'string') return { error: 'Description must be text.' };
    if (input.description?.length > 500) return { error: 'Description must be at most 500 characters.' };
    value.description = (input.description || '').trim();
  }
  if (!partial || input.dueDate !== undefined) {
    const dueDate = input.dueDate === undefined ? '' : input.dueDate;
    if (typeof dueDate !== 'string' || (dueDate && !isRealISODate(dueDate))) return { error: 'Enter a valid due date.' };
    value.dueDate = dueDate;
  }
  if (!partial || input.priority !== undefined) {
    const priority = input.priority === undefined ? 'medium' : input.priority;
    if (!ALLOWED_PRIORITY.has(priority)) return { error: 'Choose a valid priority.' };
    value.priority = priority;
  }
  if (!partial || input.status !== undefined) {
    const status = input.status === undefined ? 'todo' : input.status;
    if (!ALLOWED_STATUS.has(status)) return { error: 'Choose a valid task status.' };
    value.status = status;
  }
  return { value, fields };
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', app: 'TaskFlow Pro' }));

require('./accounts')(app, { file: name => path.join(DATA_DIR, name + '.json'), readCollection, updateCollection });

const store = require('./workspace-store')(process.env.MONGODB_URI, readCollection, updateCollection);
app.locals.store = store;

app.use('/api', require('express-rate-limit').rateLimit({
  windowMs: 60000, limit: 120, keyGenerator: req => req.user.id,
  message: { error: 'Too many workspace requests. Please wait a minute.' }
}));

app.get('/api/workspace', async (req, res, next) => {
  try {
    const [tasks, sessions] = await Promise.all([store.read(req.tasks), store.read(req.sessions)]);
    tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ tasks, sessions, storage: store.backend });
  } catch (error) { next(error); }
});

require('./assistant-api')(app);

function checkVersion(req, task) {
  const expected = req.get('If-Match');
  if (expected && expected !== JSON.stringify(task.updatedAt)) {
    throw Object.assign(new Error('Task changed on another device. Reopen the task to edit the latest version.'), { status: 412 });
  }
}

app.post('/api/tasks/batch', async (req, res, next) => {
  try {
    const drafts = req.body?.tasks;
    if (!Array.isArray(drafts) || drafts.length < 1 || drafts.length > 6) {
      return res.status(400).json({ error: 'Choose one to six tasks.' });
    }
    const checked = drafts.map(item => validateTask(item));
    const invalid = checked.find(item => item.error);
    if (invalid) return res.status(400).json({ error: invalid.error });
    const now = new Date().toISOString();
    const batch = checked.map(({ value }) => ({ ...value, id: crypto.randomUUID(), createdAt: now, updatedAt: now }));
    await store.update(req.tasks, tasks => tasks.push(...batch));
    res.status(201).json(batch);
  } catch (error) { next(error); }
});

app.get('/api/tasks', async (req, res, next) => {
  try {
    const tasks = await store.read(req.tasks);
    tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(tasks);
  } catch (error) { next(error); }
});

app.post('/api/tasks', async (req, res, next) => {
  try {
    const checked = validateTask(req.body);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const now = new Date().toISOString();
    const task = { id: crypto.randomUUID(), ...checked.value, createdAt: now, updatedAt: now };
    await store.update(req.tasks, tasks => tasks.push(task));
    res.status(201).json(task);
  } catch (error) { next(error); }
});

app.patch('/api/tasks/:id', async (req, res, next) => {
  try {
    const checked = validateTask(req.body, true);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const updated = await store.update(req.tasks, tasks => {
      const task = tasks.find(item => item.id === req.params.id);
      if (!task) return null;
      checkVersion(req, task);
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(task.updatedAt) + 1)).toISOString();
      return Object.assign(task, checked.value, { updatedAt });
    });
    if (!updated) return res.status(404).json({ error: 'Task not found.' });
    res.json(updated);
  } catch (error) { next(error); }
});

app.delete('/api/tasks/:id', async (req, res, next) => {
  try {
    const removed = await store.update(req.tasks, tasks => {
      const index = tasks.findIndex(task => task.id === req.params.id);
      if (index < 0) return null;
      checkVersion(req, tasks[index]);
      return tasks.splice(index, 1);
    });
    if (!removed) return res.status(404).json({ error: 'Task not found.' });
    res.status(204).end();
  } catch (error) { next(error); }
});

app.get('/api/sessions', async (req, res, next) => {
  try { res.json(await store.read(req.sessions)); }
  catch (error) { next(error); }
});

app.post('/api/sessions', async (req, res, next) => {
  try {
    const { taskId = null, durationMinutes, startedAt, completedAt, mode = 'focus' } = req.body || {};
    if (mode !== 'focus' || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 180) {
      return res.status(400).json({ error: 'Invalid focus session details.' });
    }
    const start = new Date(startedAt);
    const end = new Date(completedAt);
    if (typeof startedAt !== 'string' || typeof completedAt !== 'string' ||
        (taskId !== null && (typeof taskId !== 'string' || taskId.length > 100)) ||
        end > Date.now() + 300000 || end - start < durationMinutes * 60000 - 2000 ||
        !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      return res.status(400).json({ error: 'Session timestamps are invalid.' });
    }
    const session = {
      id: crypto.randomUUID(), taskId: typeof taskId === 'string' ? taskId : null,
      durationMinutes, startedAt: start.toISOString(), completedAt: end.toISOString(), mode: 'focus'
    };
    await store.update(req.sessions, sessions => sessions.push(session));
    res.status(201).json(session);
  } catch (error) { next(error); }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown endpoint.' }));

app.use((error, _req, res, _next) => {
  if (error.status === 412) return res.status(412).json({ error: error.message });
  if (error.status === 413) return res.status(413).json({ error: 'Request too large.' });
  if (error.status === 400) return res.status(400).json({ error: 'Invalid JSON.' });
  console.error(error.name);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

module.exports = app;
if (require.main === module) app.listen(PORT, () => console.log(`TaskFlow Pro is running at http://localhost:${PORT}`));