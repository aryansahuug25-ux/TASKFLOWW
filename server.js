'use strict';

const express = require('express');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const ALLOWED_STATUS = new Set(['todo', 'in-progress', 'done']);
const ALLOWED_PRIORITY = new Set(['low', 'medium', 'high']);

// Use Redis when its credentials exist (on Vercel), otherwise local JSON files.
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
let redis = null;
if (REDIS_URL && REDIS_TOKEN) {
  const { Redis } = require('@upstash/redis');
  redis = new Redis({ url: REDIS_URL, token: REDIS_TOKEN });
}
const redisKey = file => `taskflow:${path.basename(file, '.json')}`;

app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

async function readCollection(file) {
  if (redis) {
    const items = await redis.get(redisKey(file));
    return Array.isArray(items) ? items : [];
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await writeCollection(file, []);
    return [];
  }
}

async function writeCollection(file, items) {
  if (redis) {
    await redis.set(redisKey(file), items);
    return;
  }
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

  if (!partial || input.title !== undefined) {
    if (typeof input.title !== 'string' || !input.title.trim()) return { error: 'Please enter a task title.' };
    if (input.title.trim().length > 100) return { error: 'Task titles must be 100 characters or fewer.' };
    value.title = input.title.trim();
  }
  if (!partial || input.description !== undefined) {
    if (input.description !== undefined && typeof input.description !== 'string') return { error: 'Description must be text.' };
    value.description = String(input.description || '').trim().slice(0, 500);
  }
  if (!partial || input.dueDate !== undefined) {
    const dueDate = input.dueDate || '';
    if (typeof dueDate !== 'string' || (dueDate && !isRealISODate(dueDate))) return { error: 'Enter a valid due date.' };
    value.dueDate = dueDate;
  }
  if (!partial || input.priority !== undefined) {
    const priority = input.priority || 'medium';
    if (!ALLOWED_PRIORITY.has(priority)) return { error: 'Choose a valid priority.' };
    value.priority = priority;
  }
  if (!partial || input.status !== undefined) {
    const status = input.status || 'todo';
    if (!ALLOWED_STATUS.has(status)) return { error: 'Choose a valid task status.' };
    value.status = status;
  }
  return { value, fields };
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', app: 'TaskFlow Pro' }));

app.get('/api/tasks', async (_req, res, next) => {
  try {
    const tasks = await readCollection(TASKS_FILE);
    tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(tasks);
  } catch (error) { next(error); }
});

app.post('/api/tasks', async (req, res, next) => {
  try {
    const checked = validateTask(req.body);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const tasks = await readCollection(TASKS_FILE);
    const now = new Date().toISOString();
    const task = { id: crypto.randomUUID(), ...checked.value, createdAt: now, updatedAt: now };
    tasks.push(task);
    await writeCollection(TASKS_FILE, tasks);
    res.status(201).json(task);
  } catch (error) { next(error); }
});

app.patch('/api/tasks/:id', async (req, res, next) => {
  try {
    const checked = validateTask(req.body, true);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const tasks = await readCollection(TASKS_FILE);
    const index = tasks.findIndex(task => task.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Task not found.' });
    tasks[index] = { ...tasks[index], ...checked.value, updatedAt: new Date().toISOString() };
    await writeCollection(TASKS_FILE, tasks);
    res.json(tasks[index]);
  } catch (error) { next(error); }
});

app.delete('/api/tasks/:id', async (req, res, next) => {
  try {
    const tasks = await readCollection(TASKS_FILE);
    const remaining = tasks.filter(task => task.id !== req.params.id);
    if (remaining.length === tasks.length) return res.status(404).json({ error: 'Task not found.' });
    await writeCollection(TASKS_FILE, remaining);
    res.status(204).end();
  } catch (error) { next(error); }
});

app.get('/api/sessions', async (_req, res, next) => {
  try { res.json(await readCollection(SESSIONS_FILE)); }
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
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      return res.status(400).json({ error: 'Session timestamps are invalid.' });
    }
    const sessions = await readCollection(SESSIONS_FILE);
    const session = {
      id: crypto.randomUUID(), taskId: typeof taskId === 'string' ? taskId : null,
      durationMinutes, startedAt: start.toISOString(), completedAt: end.toISOString(), mode: 'focus'
    };
    sessions.push(session);
    await writeCollection(SESSIONS_FILE, sessions);
    res.status(201).json(session);
  } catch (error) { next(error); }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

app.listen(PORT, () => console.log(`TaskFlow Pro is running at http://localhost:${PORT}`));