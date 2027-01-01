'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');

test('accounts isolate concurrent tasks and sessions and revoke access on logout', async t => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'test-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  delete process.env.MONGODB_URI;
  for (const file of ['workspace-store.js', 'assistant-api.js']) fs.copyFileSync(file, path.join(dir, file));
  fs.mkdirSync(path.join(dir, 'public'));
  fs.copyFileSync('public/flow-model.js', path.join(dir, 'public/flow-model.js'));
  fs.copyFileSync('public/firebase.json', path.join(dir, 'public/firebase.json'));
  fs.copyFileSync('accounts.js', path.join(dir, 'accounts.js'));
  fs.copyFileSync('server.js', path.join(dir, 'server.js'));
  for (const key of ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL']) delete process.env[key];
  const server = require(path.join(dir, 'server.js')).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let cookie;
  const api = async (route, method = 'GET', body, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method, body: JSON.stringify(body), headers: { ...(cookie ? { cookie } : {}), 'Content-Type': 'application/json' }
    });
    if (['register', 'login', 'google'].includes(route) && response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    if (route === 'reset' && response.ok && body.email === 'second@example.org') {
      assert.equal(response.headers.get('set-cookie'), null);
    }
    assert.equal(response.status, status);
    if (status !== 204) return response.json();
  };
  await api('register', 'POST', { email: 'test@example.org', password: 'test-only-password' });
  const batch = fn => Promise.all(Array.from({ length: 12 }, (_, i) => fn(i)));
  const created = await batch(i => api('tasks', 'POST', { title: String(i) }, 201));
  assert.equal((await api('tasks')).length, created.length);
  const route = 'tasks/' + created[0].id;
  await Promise.all([
    api(route, 'PATCH', { status: 'done' }),
    api(route, 'PATCH', { priority: 'high' }),
    api('tasks/' + created[1].id, 'DELETE', undefined, 204)
  ]);
  const tasks = await api('tasks');
  assert.equal(tasks.length, 11);
  const edited = tasks.find(task => task.id === created[0].id);
  assert.equal(edited.status, 'done');
  assert.equal(edited.priority, 'high');
  await batch(() => api('sessions', 'POST', {
    startedAt: '2026-01-01T10:00Z', completedAt: '2026-01-01T10:25Z', durationMinutes: 25
  }, 201));
  assert.equal((await api('sessions')).length, 12);
  const original = cookie;
  const credentials = { email: 'second@example.org', password: 'second-test-password' };
  cookie = null;
  await api('tasks', 'GET', undefined, 401);
  await api('sessions', 'GET', undefined, 401);
  await api('register', 'POST', credentials);
  const second = cookie;
  assert.deepEqual(await api('tasks'), []);
  assert.deepEqual(await api('sessions'), []);
  await api(route, 'PATCH', { title: 'wrong workspace' }, 404);
  await api(route, 'DELETE', undefined, 404);
  await api('logout', 'POST', {}, 204);
  cookie = second;
  await api('tasks', 'GET', undefined, 401);
  await api('login', 'POST', { ...credentials, password: 'incorrect-password' }, 401);
  await api('login', 'POST', credentials);
  await api('register', 'POST', { ...credentials, email: 'SECOND@example.org' }, 409);
  cookie = original;
  assert.equal((await api('tasks')).length, 11);
  assert.equal((await api('sessions')).length, 12);
  const { code } = await api('recovery-code', 'POST', {});
  const reset = { email: 'test@example.org', password: 'replacement-password', code };
  await api('reset', 'POST', { ...reset, code: '0'.repeat(32) }, 400);
  await api('reset', 'POST', reset);
  await api('reset', 'POST', reset, 400);
  await api('tasks', 'GET', undefined, 401);
  await api('login', 'POST', { email: reset.email, password: 'test-only-password' }, 401);
  await api('login', 'POST', reset);
  await api('google', 'POST', { token: 'invalid' }, 401);
  const firebase = require('firebase-admin/auth').getAuth();
  const identity = { uid: 'test-uid', email: reset.email, email_verified: true,
    auth_time: Date.now()/1000, firebase: { sign_in_provider: 'google.com' } };
  const verify = firebase.verifyIdToken;
  firebase.verifyIdToken = async () => identity;
  t.after(() => { firebase.verifyIdToken = verify; });
  await api('google', 'POST', { token: 'test' }, 409);
  await api('link-google', 'POST', { token: 'test' });
  await api('google', 'POST', { token: 'test' });
  assert.equal((await api('tasks')).length, 11);
  identity.firebase.sign_in_provider = 'password';
  await api('google', 'POST', { token: 'test' }, 401);
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; });
  global.fetch = async (url, options) => {
    if (!url.startsWith('https://identitytoolkit.googleapis.com/')) return realFetch(url, options);
    const input = JSON.parse(options.body);
    if (url.includes('sendOobCode')) {
      assert.equal(input.requestType, 'EMAIL_SIGNIN');
      assert.equal(input.email, reset.email);
      return { ok: true };
    }
    return { ok: input.oobCode === 'email-proof', json: async () => ({email: input.email}) };
  };
  await api('reset', 'POST', { ...credentials, oobCode: 'email-proof' });
  assert.equal((await api('tasks')).length, 11);
  await api('forgot', 'POST', { email: reset.email });
  await api('reset', 'POST', { ...reset, oobCode: 'expired' }, 400);
  await api('reset', 'POST', { ...reset, oobCode: 'email-proof' });
  await api('tasks', 'GET', undefined, 401);
});

test('a pending focus save cannot duplicate or reset a new timer', async () => {
  let finish;
  let saves = 0;
  const context = vm.createContext({
    window: { addEventListener() {} }, document: { querySelector: () => ({ value: '' }) },
    setInterval: () => 1, clearInterval() {},
    save: () => { saves++; return new Promise(resolve => { finish = resolve; }); }
  });
  const run = code => vm.runInContext(code, context);
  run(fs.readFileSync('public/script.js', 'utf8').replace(/boot\(\);\s*$/, ''));
  run('paintTimer = loadData = showToast = () => {}; request = save; startTimer(); state.endAt = 0');
  const pending = run('tickTimer()');
  assert.equal(run('state.timerMode'), 'short');
  run('startTimer(); tickTimer()');
  finish();
  await pending;
  assert.equal(saves, 1);
  assert.equal(run('state.running'), true);
});

test('Redis retries a conflicting create against the latest snapshot', async t => {
  const records = new Map();
  let attempts = 0;
  const mock = require('node:http').createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const execute = command => {
      const [op, , , , expected, next] = command;
      const key = command.length === 2 ? command[1] : command[3];
      let raw = records.get(key) ?? null;
      if (op.toLowerCase() === 'get') {
        const encoded = req.headers['upstash-encoding'] === 'base64';
        return { result: raw && encoded ? Buffer.from(raw).toString('base64') : raw };
      }
      if (op.toLowerCase() !== 'eval') return { error: 'Unexpected command' };
      if (key.includes('tasks-') && ++attempts === 1) {
        records.set(key, '[{"title":"another writer"}]');
        return { result: 0 };
      }
      if (expected !== (raw ?? '')) return { result: 0 };
      records.set(key, next);
      return { result: 1 };
    };
    const input = JSON.parse(body);
    res.end(JSON.stringify(Array.isArray(input[0]) ? input.map(execute) : execute(input)));
  }).listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => mock.close());
  process.env.UPSTASH_REDIS_REST_URL = 'http://127.0.0.1:' + mock.address().port;
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
  const server = require('./server').listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const signup = await fetch(base + 'register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'redis@example.org', password: 'test-only-password' })
  });
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + 'tasks', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{"title":"new"}'
  });
  assert.equal(response.status, 201);
  assert.equal(attempts, 2);
  assert.deepEqual(JSON.parse(records.get([...records.keys()].find(k => k.includes('tasks-')))).map(item => item.title), ['another writer', 'new']);
});

test('assistant uses Gemini structured output when configured and falls back cleanly on error', async t => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  let captured = null;
  let shouldFail = false;
  app.locals.geminiClient = {
    interactions: {
      create: async payload => {
        captured = payload;
        if (shouldFail) throw new Error('boom');
        return {
          output_text: JSON.stringify({
            intent: 'Study',
            answer: '25 min · Review chapter 3\n5 min · Take a screen break',
            steps: ['1. Summarize key formulas', '- Solve two practice problems', '']
          })
        };
      }
    }
  };
  require('./assistant-api')(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/assistant';

  const ok = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'coach',
      prompt: 'Plan my next 30 minutes',
      context: { today: '2027-01-01', goal: 50, minutes: 20, open: 2, overdue: 1, top: [{ title: 'Chapter 3', priority: 'high', dueDate: '2027-01-01' }] }
    })
  });
  assert.equal(ok.status, 200);
  const plan = await ok.json();
  assert.equal(plan.model, 'gemini-helium');
  assert.equal(plan.intent, 'study');
  assert.equal(captured.model, 'gemini-helium');
  assert.equal(captured.store, false);
  assert.equal(captured.response_format.mime_type, 'application/json');
  assert.deepEqual(plan.steps, ['Summarize key formulas', 'Solve two practice problems']);

  shouldFail = true;
  const fallback = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'breakdown', prompt: 'Prepare for a coding interview' })
  });
  assert.equal(fallback.status, 200);
  const localPlan = await fallback.json();
  assert.equal(localPlan.model, 'potion-base-8M');
  assert.ok(Array.isArray(localPlan.steps) && localPlan.steps.length > 0);
});

test('assistant extract handles multimodal images and speak returns Gemini TTS audio', async t => {
  const express = require('express');
  const app = express();
  app.use(express.json({ limit: '6mb' }));
  const calls = [];
  app.locals.geminiClient = {
    interactions: {
      create: async payload => {
        calls.push(payload);
        if (payload.model === 'gemini-3.8-flash-lite-tts') {
          return { output_audio: { data: Buffer.from('fake-wav').toString('base64'), mime_type: 'audio/wav' } };
        }
        return {
          output_text: JSON.stringify({
            summary: 'Found 2 tasks on your whiteboard.',
            tasks: [
              { title: '1. Ship auth PR', priority: 'high', dueDate: '2027-01-02' },
              { title: 'Email Prof Lee', priority: 'urgent-invalid', dueDate: 'not-a-date' }
            ]
          })
        };
      }
    }
  };
  require('./assistant-api')(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/assistant/';

  const extracted = await fetch(base + 'extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      today: '2027-01-01',
      text: 'extra note',
      image: { mimeType: 'image/jpeg', data: Buffer.from('img').toString('base64') }
    })
  });
  assert.equal(extracted.status, 200);
  const data = await extracted.json();
  assert.equal(data.model, 'gemini-helium');
  assert.equal(calls[0].input[0].type, 'image');
  assert.deepEqual(data.tasks, [
    { title: 'Ship auth PR', priority: 'high', dueDate: '2027-01-02' },
    { title: 'Email Prof Lee', priority: 'medium', dueDate: '' }
  ]);

  const spoke = await fetch(base + 'speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '25 min · Focus on your auth PR' })
  });
  assert.equal(spoke.status, 200);
  const audio = await spoke.json();
  assert.equal(audio.model, 'gemini-3.8-flash-lite-tts');
  assert.equal(audio.mimeType, 'audio/wav');
  assert.equal(Buffer.from(audio.audio, 'base64').toString(), 'fake-wav');
  assert.equal(calls[1].generation_config.speech_config[0].voice, 'Kore');
});
