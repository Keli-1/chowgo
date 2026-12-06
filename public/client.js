// Tiny client toolkit shared by every app: API calls, auth state, hash router, escaping, toasts, modals.
(() => {
  const KEY = 'session:' + location.port + ':' + document.title;
  const S = {
    get session() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } },
    set session(v) { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {} },
  };

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Tagged template: interpolations are escaped unless wrapped with raw().
  class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
  const raw = (s) => new Raw(s);
  const html = (strings, ...vals) => raw(strings.reduce((out, s, i) => {
    let v = i < vals.length ? vals[i] : '';
    if (Array.isArray(v)) v = v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
    else v = v instanceof Raw ? v.s : (v === false || v === null || v === undefined ? '' : esc(v));
    return out + s + v;
  }, ''));

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const s = S.session; if (s) headers.Authorization = 'Bearer ' + s.token;
    const res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = res.status === 204 ? null : await res.json().catch(() => ({}));
    if (res.status === 401 && s && !path.startsWith('/auth/login')) { S.session = null; }
    if (!res.ok) throw new Error(data?.error || 'Request failed');
    return data;
  }
  api.post = (p, body) => api(p, { method: 'POST', body });
  api.put = (p, body) => api(p, { method: 'PUT', body });
  api.del = (p, body) => api(p, { method: 'DELETE', body });

  function toast(msg, type = 'ok') {
    let wrap = document.querySelector('.toasts');
    if (!wrap) { wrap = document.createElement('div'); wrap.className = 'toasts'; wrap.setAttribute('role', 'status'); document.body.append(wrap); }
    const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; wrap.append(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 3200);
  }

  function modal(content, { onMount } = {}) {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><button class="modal-x" aria-label="Close">×</button>${content}</div>`;
    const close = () => bg.remove();
    bg.addEventListener('click', (e) => { if (e.target === bg || e.target.classList.contains('modal-x')) close(); });
    document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', k); } });
    document.body.append(bg); onMount?.(bg.querySelector('.modal'), close);
    bg.querySelector('input,textarea,select')?.focus();
    return close;
  }

  // Router: routes = { '/': fn, '/item/:id': fn }; fn(params, query) returns html string or Promise.
  function router(routes, { mount = '#view', before } = {}) {
    const el = document.querySelector(mount);
    async function go() {
      const [p, qs] = (location.hash.slice(1) || '/').split('?');
      const query = Object.fromEntries(new URLSearchParams(qs || ''));
      for (const [pattern, fn] of Object.entries(routes)) {
        const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
        const m = re.exec(p); if (!m) continue;
        const params = Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        before?.(p); el._acts = {};
        el.innerHTML = '<div class="loading" aria-label="Loading"><span></span><span></span><span></span></div>';
        try { const out = await fn(params, query, el); if (out !== undefined) el.innerHTML = String(out); }
        catch (e) { el.innerHTML = `<div class="empty"><h3>Couldn't load this page</h3><p>${esc(e.message)}</p><a class="btn" href="#/">Go home</a></div>`; }
        window.scrollTo({ top: 0 }); el.dispatchEvent(new CustomEvent('rendered'));
        return;
      }
      el.innerHTML = '<div class="empty"><h3>Page not found</h3><a class="btn" href="#/">Go home</a></div>';
    }
    addEventListener('hashchange', go); go();
    return { refresh: go };
  }

  const fileToDataUrl = (file) => new Promise((ok, no) => {
    if (!file) return ok(null);
    if (file.size > 4 * 1024 * 1024) return no(new Error('File must be under 4 MB'));
    const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file);
  });
  const formData = (form) => Object.fromEntries(new FormData(form).entries());
  const money = (n, cur = 'GHS') => new Intl.NumberFormat('en-GH', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(Number(n) || 0);
  const date = (d) => new Date(String(d).replace(' ', 'T') + (String(d).length <= 19 && !String(d).endsWith('Z') ? 'Z' : '')).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  function ago(d) {
    const t = new Date(String(d).replace(' ', 'T') + (String(d).length <= 19 ? 'Z' : '')).getTime();
    const s = Math.max(1, (Date.now() - t) / 1000);
    for (const [n, u] of [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']]) if (s >= n) return Math.floor(s / n) + u + ' ago';
    return 'just now';
  }
  const initials = (name) => String(name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const avatar = (u, size = 36) => u?.avatar
    ? html`<img class="avatar" src="${u.avatar}" alt="" width="${size}" height="${size}" style="width:${size}px;height:${size}px">`
    : html`<span class="avatar ph" style="width:${size}px;height:${size}px;font-size:${size / 2.6}px">${initials(u?.name)}</span>`;

  // Generic login / register form. opts.roles = [{value,label}] to show a role picker on sign-up.
  function authView({ title = 'Welcome back', mode = 'login', roles, demo = [], onDone }) {
    const isLogin = mode === 'login';
    const view = html`<section class="auth-card card">
      <h1>${isLogin ? title : 'Create your account'}</h1>
      <form id="authForm" class="stack">
        ${isLogin ? '' : html`<label>Full name<input name="name" required autocomplete="name"></label>`}
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <label>Password<input name="password" type="password" required minlength="6" autocomplete="${isLogin ? 'current-password' : 'new-password'}"></label>
        ${!isLogin && roles ? html`<label>I am a<select name="role">${roles.map((r) => html`<option value="${r.value}">${r.label}</option>`)}</select></label>` : ''}
        <button class="btn primary block">${isLogin ? 'Log in' : 'Sign up'}</button>
      </form>
      <p class="muted center">${isLogin ? raw('New here? <a href="#/register">Create an account</a>') : raw('Have an account? <a href="#/login">Log in</a>')}</p>
      ${isLogin && demo.length ? html`<div class="demo"><p class="muted small">Demo accounts (password <code>password</code>):</p>
        ${demo.map((d) => html`<button class="chip" data-demo="${d.email}">${d.label}</button>`)}</div>` : ''}
    </section>`;
    setTimeout(() => {
      const f = document.getElementById('authForm'); if (!f) return;
      f.onsubmit = async (e) => {
        e.preventDefault(); const btn = f.querySelector('button'); btn.disabled = true;
        try { S.session = await api.post(isLogin ? '/auth/login' : '/auth/register', formData(f)); toast(isLogin ? 'Welcome back!' : 'Account created'); onDone?.(); }
        catch (err) { toast(err.message, 'err'); } finally { btn.disabled = false; }
      };
      document.querySelectorAll('[data-demo]').forEach((b) => b.onclick = () => { f.email.value = b.dataset.demo; f.password.value = 'password'; f.requestSubmit(); });
    });
    return view;
  }

  // Delegate clicks: <button data-act="name" data-id="..">  → handlers.name(el)
  // Handlers merge per element and are cleared by the router on every navigation, so they never stack up.
  function actions(root, handlers) {
    root._acts = Object.assign(root._acts || {}, handlers);
    if (root._actsBound) return;
    root._actsBound = true;
    root.addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]'); if (!el || !root.contains(el)) return;
      const fn = root._acts?.[el.dataset.act]; if (!fn) return;
      e.preventDefault();
      try { await fn(el, e); } catch (err) { toast(err.message, 'err'); }
    });
  }

  // Header: fill #userbox, show/hide [data-auth] and [data-role="a,b"] links, highlight active nav link.
  function shell() {
    const u = S.session?.user;
    document.querySelectorAll('[data-auth]').forEach((el) => (el.hidden = !u));
    document.querySelectorAll('[data-guest]').forEach((el) => (el.hidden = !!u));
    document.querySelectorAll('[data-role]').forEach((el) => (el.hidden = !u || !el.dataset.role.split(',').includes(u.role)));
    const box = document.getElementById('userbox');
    if (box) box.innerHTML = u
      ? String(html`<a href="#/profile" class="row" style="gap:8px;color:inherit" title="${u.name}">${avatar(u, 32)}<span class="small hide-sm">${u.name.split(' ')[0]}</span></a><button class="btn sm ghost" id="logoutBtn">Log out</button>`)
      : '<a class="btn sm" href="#/login">Log in</a> <a class="btn sm primary" href="#/register">Sign up</a>';
    document.getElementById('logoutBtn')?.addEventListener('click', () => { S.session = null; location.hash = '#/'; shell(); toast('Logged out'); });
    const h = location.hash || '#/';
    document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === h || (a.getAttribute('href') !== '#/' && h.startsWith(a.getAttribute('href')))));
    document.getElementById('nav')?.classList.remove('open');
  }
  // Guard helper for route handlers
  function requireUser(...roles) {
    const u = S.session?.user;
    if (!u) { location.hash = '#/login'; throw new Error('Please log in'); }
    if (roles.length && !roles.includes(u.role)) throw new Error('This page is only for ' + roles.join(' / ') + ' accounts');
    return u;
  }

  window.UI = { shell, requireUser, S, api, html, raw, esc, toast, modal, router, fileToDataUrl, formData, money, date, ago, avatar, initials, authView, actions,
    get user() { return S.session?.user || null; },
    logout() { S.session = null; location.hash = '#/'; location.reload(); } };
})();
