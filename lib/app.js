'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const auth = require('./auth');
const { layout, html, BRAND } = require('./view');

const MAX_BODY = 160 * 1024; // leaves room for a small avatar sent as a data URL
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function parseForm(str) {
  const out = {};
  for (const [k, v] of new URLSearchParams(str)) {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function compile(pattern) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys };
}

function createApp(db, { secureCookies = false } = {}) {
  const routes = [];
  const add = (method, pattern, handler, opts = {}) => routes.push({ method, ...compile(pattern), handler, opts });
  const app = {
    get: (p, h, o) => add('GET', p, h, o),
    post: (p, h, o) => add('POST', p, h, o),
  };

  async function buildCtx(req, res, url) {
    const cookies = parseCookies(req.headers.cookie);
    let session = await auth.loadSession(db, cookies.sid);
    if (!session) {
      session = await auth.newSession(db);
      setCookie(res, session.id);
    }
    let user = null;
    if (session.user_id) {
      const uRes = await db.query(
        'SELECT id, role, email, name, company, phone, status FROM users WHERE id = $1 LIMIT 1',
        [session.user_id]
      );
      user = uRes.rows[0] || null;
      if (user && user.status !== 'active') user = null;
    }
    const ctx = {
      req, res, db, url, user, session,
      query: Object.fromEntries(url.searchParams),
      params: {}, body: {},
      counts: { notifications: 0, messages: 0 },
      _flashTaken: false,
    };
    if (user) {
      const nRes = await db.query(
        'SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND "read" = 0',
        [user.id]
      );
      const mRes = await db.query(
        'SELECT COUNT(*)::int AS n FROM messages WHERE recipient_id = $1 AND "read" = 0',
        [user.id]
      );
      ctx.counts.notifications = nRes.rows[0]?.n || 0;
      ctx.counts.messages = mRes.rows[0]?.n || 0;
    }
    ctx.flash = async (msg, type = 'info') => {
      const payload = JSON.stringify({ msg, type });
      await db.query('UPDATE sessions SET flash = $1 WHERE id = $2', [payload, ctx.session.id]);
      ctx.session.flash = payload;
    };
    ctx.takeFlash = async () => {
      if (ctx._flashTaken || !ctx.session.flash) return null;
      ctx._flashTaken = true;
      let f = null;
      try { f = JSON.parse(ctx.session.flash); } catch { /* ignore */ }
      await db.query('UPDATE sessions SET flash = NULL WHERE id = $1', [ctx.session.id]);
      ctx.session.flash = null;
      return f;
    };
    ctx.send = (status, body, type = 'text/html; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(String(body));
    };
    ctx.render = async (title, content, status = 200) => {
      if (typeof ctx.takeFlash === 'function' && ctx._flash === undefined) {
        ctx._flash = await ctx.takeFlash();
      }
      return ctx.send(status, await layout(ctx, title, content));
    };
    ctx.redirect = async (to, msg, type) => {
      if (msg) await ctx.flash(msg, type);
      res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' });
      res.end();
    };
    ctx.notFound = () => ctx.render('Not found', html`<div class="empty"><h3>Page not found</h3><p class="muted">The page may have moved, or the link is wrong.</p><a class="btn btn-sm" href="/">Go to your dashboard</a></div>`, 404);
    ctx.forbidden = () => ctx.render('Not allowed', html`<div class="empty"><h3>You can't open this page</h3><p class="muted">Your account type doesn't have access to it.</p><a class="btn btn-sm" href="/">Go to your dashboard</a></div>`, 403);
    ctx.csrf = () => html`<input type="hidden" name="_csrf" value="${session.csrf}">`;
    return ctx;
  }

  function setCookie(res, sid) {
    const attrs = [`sid=${sid}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${7 * 24 * 3600}`];
    if (secureCookies) attrs.push('Secure');
    res.setHeader('Set-Cookie', attrs.join('; '));
  }
  app.setCookie = setCookie;

  function serveStatic(res, pathname) {
    const rel = path.normalize(decodeURIComponent(pathname.slice('/static/'.length)));
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'");

    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname.startsWith('/static/')) return serveStatic(res, url.pathname);

    const ctx = await buildCtx(req, res, url);
    let route = null;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (m) { route = r; r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); }); break; }
    }
    if (!route) return ctx.notFound();

    if (req.method === 'POST') {
      ctx.body = parseForm(await readBody(req));
      const sent = Buffer.from(String(ctx.body._csrf || ''));
      const want = Buffer.from(ctx.session.csrf);
      if (sent.length !== want.length || !crypto.timingSafeEqual(sent, want)) {
        return ctx.render('Session expired', html`<h1>Session expired</h1><p>Please go back, refresh the page and try again.</p>`, 403);
      }
    }

    const { roles } = route.opts;
    if (roles) {
      if (!ctx.user) return ctx.redirect('/login?next=' + encodeURIComponent(url.pathname), 'Please log in to continue.');
      if (!roles.includes(ctx.user.role)) return ctx.forbidden();
    }
    return await route.handler(ctx);
  }

  app.server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(status === 413 ? 'Request too large' : `<h1>Something went wrong</h1><p>${BRAND} hit an error. Please try again.</p>`);
      } else res.end();
    }
  });

  return app;
}

module.exports = { createApp };