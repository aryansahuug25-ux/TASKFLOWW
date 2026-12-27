'use strict';

const crypto = require('node:crypto');
const derive = require('node:util').promisify(crypto.scrypt);
const { rateLimit } = require('express-rate-limit');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const lifetime = 7 * 86400000;
const secure = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
const key = secure ? '__Host-taskflow' : 'taskflow';
const route = fn => (req, res, next) => fn(req, res, next).catch(next);

module.exports = function accounts(app, { file, readCollection, updateCollection }) {
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && (req.get('Content-Type')?.split(';')[0] !== 'application/json' ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin'))) {
      return res.status(403).json({ error: 'Use a same-origin JSON request.' });
    }
    next();
  });

  const limit = rateLimit({ windowMs: 600000, limit: 20, validate: { xForwardedForHeader: false },
    message: { error: 'Too many attempts. Try again in ten minutes.' } });

  app.post(['/api/register', '/api/login'], limit, route(async (req, res) => {
    const registering = req.path === '/api/register';
    const { email: input, password } = req.body || {};
    const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || password.length < 12 || password.length > 256) {
      return res.status(400).json({ error: 'Enter an email and a password of 12 to 256 characters.' });
    }
    const id = digest(email);
    const record = file('account-' + id);
    const [existing] = await readCollection(record);
    const salt = existing?.salt || crypto.randomBytes(16).toString('hex');
    const hash = await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 67108864 });
    if (!registering && (!existing || !crypto.timingSafeEqual(hash, Buffer.from(existing.hash, 'hex')))) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const saved = await updateCollection(record, rows => {
      if (registering) {
        if (rows.length) return false;
        rows.push({ email, salt, hash: hash.toString('hex'), sessions: [] });
      }
      const account = rows[0];
      account.sessions = account.sessions.filter(s => s.until > Date.now()).slice(-9);
      account.sessions.push({ digest: digest(token), until: Date.now() + lifetime });
      return true;
    });
    if (!saved) return res.status(409).json({ error: 'Account already exists. Try signing in.' });
    res.cookie(key, id + '.' + token, { ...cookie, maxAge: lifetime });
    res.json({ email, id });
  }));

  app.use('/api', route(async (req, res, next) => {
    const pair = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(key + '='))?.slice(key.length + 1);
    if (pair && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(pair)) {
      const [id, token] = pair.split('.');
      const record = file('account-' + id);
      const [account] = await readCollection(record);
      const session = digest(token);
      if (account?.sessions.some(s => s.digest === session && s.until > Date.now())) {
        req.user = { id, email: account.email };
        req.tasks = file('tasks-' + id);
        req.sessions = file('sessions-' + id);
        req.revoke = () => updateCollection(record, ([row]) => {
          row.sessions = row.sessions.filter(s => s.digest !== session);
          return true;
        });
      }
    }
    if (req.get('X-Workspace') && req.get('X-Workspace') !== req.user?.id) {
      return res.status(401).json({ error: 'Workspace changed. Reload to continue.' });
    }
    if (req.path === '/me' && req.method === 'GET') return res.json(req.user || null);
    if (req.path === '/logout' && req.method === 'POST') {
      if (req.user) await req.revoke();
      return res.clearCookie(key, cookie).status(204).end();
    }
    if (!req.user) return res.status(401).json({ error: 'Sign in to continue.' });
    next();
  }));
};
