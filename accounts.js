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
    if (req.method === 'POST' || req.method === 'PATCH') {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Expected a JSON object.' });
      }
    }
    if (req.method !== 'GET' && (req.get('Content-Type')?.split(';')[0] !== 'application/json' ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin'))) {
      return res.status(403).json({ error: 'Use a same-origin JSON request.' });
    }
    next();
  });

  const limit = rateLimit({ windowMs: 600000, limit: 20, validate: { xForwardedForHeader: false },
    message: { error: 'Too many attempts. Try again in ten minutes.' } });

  const config = require('./public/firebase.json');
  const admin = require('firebase-admin/app');
  const firebase = admin.getApps()[0] || admin.initializeApp({ projectId: config.projectId });
  const auth = require('firebase-admin/auth').getAuth(firebase);
  const invalid = res => res.status(400).json({ error: 'Invalid or expired recovery link or code. Request a new one.' });

  async function googleIdentity(token) {
    if (typeof token !== 'string') return null;
    const identity = await auth.verifyIdToken(token).catch(() => null);
    if (!identity?.email_verified || !identity.email || identity.firebase.sign_in_provider !== 'google.com' ||
        identity.auth_time < Date.now()/1000 - 300) {
      return null;
    }
    return identity;
  }

  app.post('/api/google', limit, route(async (req, res) => {
    const identity = await googleIdentity(req.body.token);
    if (!identity) return res.status(401).json({ error: 'Google sign-in could not be verified. Please try again.' });
    const email = identity.email.toLowerCase();
    const id = digest(email);
    const token = crypto.randomBytes(32).toString('hex');
    const saved = await updateCollection(file('account-' + id), rows => {
      if (!rows.length) rows.push({ email, sessions: [], google: identity.uid });
      const account = rows[0];
      if (account.google && account.google !== identity.uid) return false;
      // Only link an existing password account after proving ownership in TaskFlow.
      if (!account.google && account.hash) return false;
      account.google = identity.uid;
      account.sessions = account.sessions.filter(s => s.until > Date.now()).slice(-9);
      account.sessions.push({ digest: digest(token), until: Date.now() + lifetime });
      return true;
    });
    if (!saved) return res.status(409).json({ error: 'Sign in with your password first, then choose Link Google in Account settings.' });
    res.cookie(key, id + '.' + token, { ...cookie, maxAge: lifetime });
    res.json({ email, id });
  }));

  app.post('/api/forgot', limit, route(async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254) return res.status(400).json({ error: 'Enter your account email.' });
    const [account] = await readCollection(file('account-' + digest(email)));
    if (account) {
      const result = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=' + config.apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, requestType: 'EMAIL_SIGNIN', handleCodeInApp: true,
          continueUrl: 'https://taskfloww-tau.vercel.app/?recover=1' }), signal: AbortSignal.timeout(10000)
      });
      if (!result.ok) return res.status(503).json({ error: 'Email delivery unavailable. Try a saved recovery code or try again later.' });
    }
    res.json({ ok: true });
  }));

  app.post('/api/reset', limit, route(async (req, res) => {
    const { password, code, oobCode } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || typeof password !== 'string' || password.length < 12 || password.length > 256) {
      return res.status(400).json({ error: 'Enter your email and a password of 12 to 256 characters.' });
    }
    const record = file('account-' + digest(email));
    if (oobCode) {
      if (typeof oobCode !== 'string') return invalid(res);
      const result = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithEmailLink?key=' + config.apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, oobCode }), signal: AbortSignal.timeout(10000)
      });
      if (!result.ok || (await result.json()).email?.toLowerCase() !== email) return invalid(res);
    } else if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) return invalid(res);
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 67108864 });
    const updated = await updateCollection(record, ([account]) => {
      if (!account || (!oobCode && account.recovery !== digest(code))) return false;
      Object.assign(account, { salt, hash: hash.toString('hex'), sessions: [] });
      delete account.recovery;
      return true;
    });
    if (!updated) return invalid(res);
    // A recovery email may open in a browser signed into a different workspace.
    const pair = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(key + '='));
    if (pair?.startsWith(key + '=' + digest(email) + '.')) res.clearCookie(key, cookie);
    res.json({ ok: true });
  }));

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
    if (!registering && (!existing?.hash || !crypto.timingSafeEqual(hash, Buffer.from(existing.hash, 'hex')))) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const saved = await updateCollection(record, rows => {
      if (registering) {
        if (rows.length) return false;
        rows.push({ email, salt, hash: hash.toString('hex'), sessions: [] });
      }
      const account = rows[0];
      if (!registering && account.hash !== existing.hash) return false;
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
        req.sessionDigest = session;
        req.user = { id, email: account.email, linked: !!account.google };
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
  app.post('/api/link-google', limit, route(async (req, res) => {
    const identity = await googleIdentity(req.body.token);
    if (!identity || identity.email.toLowerCase() !== req.user.email) {
      return res.status(400).json({ error: 'Choose the Google account with your TaskFlow email.' });
    }
    const linked = await updateCollection(file('account-' + req.user.id), ([account]) => {
      if (!account.sessions.some(s => s.digest === req.sessionDigest && s.until > Date.now())) return false;
      if (account.google && account.google !== identity.uid) return false;
      account.google = identity.uid;
      return true;
    });
    if (!linked) return res.status(409).json({ error: 'This account cannot be linked. Sign in again.' });
    res.json({ ok: true });
  }));

  app.post('/api/recovery-code', limit, route(async (req, res) => {
    const code = crypto.randomBytes(16).toString('hex');
    const saved = await updateCollection(file('account-' + req.user.id), ([account]) => {
      if (!account.sessions.some(s => s.digest === req.sessionDigest && s.until > Date.now())) return false;
      account.recovery = digest(code);
      return true;
    });
    if (!saved) return res.status(401).json({ error: 'Sign in again.' });
    res.json({ code });
  }));
};
