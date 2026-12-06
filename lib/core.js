// Zero-dependency server core: router, JSON, static files, SQLite, auth, uploads.
// Requires Node.js 22.5+ (uses the built-in node:sqlite module).
'use strict';
// Hide Node's "SQLite is experimental" notice but keep other warnings.
const defaultWarn = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (w) => { if (!String(w && w.message).includes('SQLite')) defaultWarn.forEach((fn) => fn(w)); });

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- database ----------
function openDb(appDir, schema) {
  const dataDir = path.join(appDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'app.db');
  const db = new DatabaseSync(file);
  // WAL is faster, but some file systems (network drives, shared VM folders) can't do it — fall back quietly.
  try { db.exec('PRAGMA journal_mode = WAL;'); } catch { db.exec('PRAGMA journal_mode = DELETE;'); }
  db.exec('PRAGMA foreign_keys = ON;');
  // "fresh" = no tables yet, so demo data is seeded exactly once even if an empty file was left behind.
  const fresh = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n === 0;
  db.exec(schema);
  const norm = (p) => p.map((v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v));
  return {
    raw: db, fresh,
    all: (sql, ...p) => db.prepare(sql).all(...norm(p)),
    get: (sql, ...p) => db.prepare(sql).get(...norm(p)),
    run: (sql, ...p) => db.prepare(sql).run(...norm(p)),
    tx(fn) { // nestable: inner calls just join the outer transaction
      if (db.isTransaction) return fn();
      db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

// ---------- auth ----------
function secretFor(appDir) {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const f = path.join(appDir, 'data', '.secret');
  if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, crypto.randomBytes(32).toString('hex')); }
  return fs.readFileSync(f, 'utf8').trim();
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(String(pw), salt, 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function makeTokens(secret) {
  const sign = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
  return {
    issue(payload, days = 7) {
      const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + days * 864e5 })).toString('base64url');
      return `${body}.${sign(body)}`;
    },
    read(token) {
      const [body, sig] = String(token || '').split('.');
      if (!body || !sig) return null;
      const expected = sign(body);
      if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
      try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
    },
  };
}

// ---------- validation ----------
function need(body, fields) {
  for (const f of fields) if (body[f] === undefined || body[f] === null || String(body[f]).trim() === '') fail(400, `${f} is required`);
}
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));

// ---------- app ----------
// Minimal .env loader (KEY=value lines). Real environment variables win.
function loadEnv(dir) {
  const f = path.join(dir, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function createApp({ dir, name, port, images = {} }) {
  loadEnv(dir);
  if (!process.env.PORT) process.env.PORT = String(port);
  const routes = [];
  const secret = secretFor(dir);
  const tokens = makeTokens(secret);
  const publicDir = path.join(dir, 'public');
  const uploadDir = path.join(dir, 'data', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });

  const add = (method) => (p, ...handlers) => {
    const keys = [];
    const re = new RegExp('^' + p.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handlers });
  };

  // Middleware: attach user if token valid; optionally require login / roles.
  const auth = (...roles) => (req) => {
    if (!req.user) fail(401, 'Please log in');
    if (roles.length && !roles.includes(req.user.role)) fail(403, 'You do not have access to this');
  };

  // Save a base64 data URL upload, return public path.
  function saveUpload(dataUrl) {
    if (!dataUrl) return null;
    if (/^https?:\/\//.test(dataUrl) || dataUrl.startsWith('/')) return dataUrl;
    const m = /^data:(?:image\/(png|jpe?g|webp|gif)|application\/(pdf));base64,(.+)$/.exec(dataUrl);
    if (!m) fail(400, 'File must be an image (PNG, JPG, WEBP, GIF) or a PDF');
    m[1] = m[1] || m[2]; m[2] = m[3];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 4 * 1024 * 1024) fail(413, 'File must be under 4 MB');
    const file = `${crypto.randomUUID()}.${m[1].replace('jpeg', 'jpg')}`;
    fs.writeFileSync(path.join(uploadDir, file), buf);
    return `/uploads/${file}`;
  }

  function sendFile(res, file) {
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (type === 'application/octet-stream' && file.includes('uploads')) { res.writeHead(403); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': type.startsWith('image') ? 'public, max-age=86400' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }
  const inside = (base, p) => { const f = path.resolve(base, '.' + p); return f.startsWith(path.resolve(base)) ? f : null; };

  async function readBody(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 6 * 1024 * 1024) fail(413, 'Request too large'); chunks.push(c); }
    if (!size) return {};
    req.rawBody = Buffer.concat(chunks);
    try { return JSON.parse(req.rawBody.toString()); } catch { fail(400, 'Invalid JSON'); }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      // API
      if (url.pathname.startsWith('/api/')) {
        const p = url.pathname.slice(4);
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(p);
          if (!m) continue;
          req.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          req.query = Object.fromEntries(url.searchParams);
          req.body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readBody(req) : {};
          const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
          req.user = tokens.read(bearer);
          let out;
          for (const h of r.handlers) { out = await h(req, res); if (res.headersSent) return; }
          return send(out && out.__status ? out.__status : 200, out && out.__status ? out.data : out ?? { ok: true });
        }
        return send(404, { error: 'Not found' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'Method not allowed' });
      // Stock images: served from public/img if downloaded, else redirected to Unsplash.
      const im = /^\/img\/([\w-]+)\.jpg$/.exec(url.pathname);
      if (im) {
        const local = path.join(publicDir, 'img', `${im[1]}.jpg`);
        if (fs.existsSync(local)) return sendFile(res, local);
        const id = images[im[1]];
        if (!id) { res.writeHead(404); return res.end(); }
        const w = Math.min(Number(url.searchParams.get('w')) || 900, 1600);
        res.writeHead(302, { Location: `https://images.unsplash.com/${id}?w=${w}&q=75&auto=format&fit=crop` });
        return res.end();
      }
      if (url.pathname.startsWith('/uploads/')) {
        const f = inside(uploadDir, url.pathname.slice(8));
        if (f && fs.existsSync(f) && fs.statSync(f).isFile()) return sendFile(res, f);
        res.writeHead(404); return res.end();
      }
      const f = inside(publicDir, url.pathname === '/' ? '/index.html' : url.pathname);
      if (f && fs.existsSync(f) && fs.statSync(f).isFile()) return sendFile(res, f);
      return sendFile(res, path.join(publicDir, 'index.html')); // SPA fallback
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e);
      if (String(e.message).includes('UNIQUE')) return send(409, { error: 'That already exists' });
      return send(500, { error: 'Something went wrong' });
    }
  });

  const created = (data) => ({ __status: 201, data });
  routes.push({ method: 'GET', re: /^\/health\/?$/, keys: [], handlers: [() => ({ ok: true, app: name })] }); // for uptime checks

  return {
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), del: add('DELETE'),
    auth, tokens, saveUpload, created,
    login(user) { return { token: tokens.issue({ id: user.id, role: user.role, name: user.name }), user: publicUser(user) }; },
    listen() {
      const p = Number(process.env.PORT) || port;
      server.listen(p, () => console.log(`${name} running at http://localhost:${p}`));
      return server;
    },
    server,
  };
}
function publicUser(u) { if (!u) return u; const { password, ...rest } = u; return rest; }

// Standard users table + /auth routes. roles: roles a visitor may sign up as.
const USERS_SQL = `CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', avatar TEXT, bio TEXT, created_at TEXT DEFAULT (datetime('now')));`;
function mountAuth(app, db, { roles = ['user'] } = {}) {
  app.post('/auth/register', (req) => {
    const b = req.body; need(b, ['name', 'email', 'password']);
    if (!isEmail(b.email)) fail(400, 'Enter a valid email');
    if (String(b.password).length < 6) fail(400, 'Password must be at least 6 characters');
    const role = roles.includes(b.role) ? b.role : roles[0];
    if (db.get('SELECT id FROM users WHERE email = ?', b.email)) fail(409, 'An account with that email already exists');
    const r = db.run('INSERT INTO users (name, email, password, role) VALUES (?,?,?,?)', String(b.name).trim(), String(b.email).trim(), hashPassword(b.password), role);
    return app.created(app.login(db.get('SELECT * FROM users WHERE id = ?', r.lastInsertRowid)));
  });
  app.post('/auth/login', (req) => {
    need(req.body, ['email', 'password']);
    const u = db.get('SELECT * FROM users WHERE email = ?', req.body.email);
    if (!u || !verifyPassword(req.body.password, u.password)) fail(401, 'Wrong email or password');
    return app.login(u);
  });
  app.get('/auth/me', app.auth(), (req) => publicUser(db.get('SELECT * FROM users WHERE id = ?', req.user.id)) || fail(401, 'Please log in'));
  app.put('/auth/me', app.auth(), (req) => {
    const b = req.body;
    const avatar = b.avatar !== undefined ? app.saveUpload(b.avatar) : undefined;
    db.run('UPDATE users SET name = COALESCE(?, name), bio = COALESCE(?, bio), avatar = COALESCE(?, avatar) WHERE id = ?', b.name || null, b.bio ?? null, avatar ?? null, req.user.id);
    return publicUser(db.get('SELECT * FROM users WHERE id = ?', req.user.id));
  });
}
function seedUser(db, name, email, password, role, extra = {}) {
  const r = db.run('INSERT INTO users (name, email, password, role, avatar, bio) VALUES (?,?,?,?,?,?)', name, email, hashPassword(password), role, extra.avatar || null, extra.bio || null);
  return Number(r.lastInsertRowid);
}

// Pagination helper
function page(q, def = 20) {
  const limit = Math.min(Math.max(Number(q.limit) || def, 1), 100);
  const offset = Math.max(Number(q.offset) || 0, 0);
  return { limit, offset };
}

module.exports = { createApp, openDb, hashPassword, verifyPassword, need, isEmail, fail, publicUser, page, HttpError, USERS_SQL, mountAuth, seedUser };
