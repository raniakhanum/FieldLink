'use strict';
const { html, ticket, BRAND, esc } = require('../lib/view');
const auth = require('../lib/auth');
const { tx } = require('../lib/db');
const { str, isEmail } = require('../lib/helpers');

const home = (role) => ({ client: '/client', tech: '/tech', admin: '/admin' }[role] || '/');

// Only allow same-site relative redirects after login.
const safeNext = (n) => (typeof n === 'string' && /^\/[A-Za-z0-9/_\-?=&.]*$/.test(n) && !n.startsWith('//') ? n : null);

const AVATAR_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
const MAX_AVATAR_BYTES = 100 * 1024;
function avatarBuffer(dataUrl) {
  const m = AVATAR_RE.exec(dataUrl || '');
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) return null;
  const magic = { jpeg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47], webp: [0x52, 0x49, 0x46, 0x46] }[m[1]];
  if (!magic.every((b, i) => buf[i] === b)) return null;
  return { type: 'image/' + m[1], buf };
}

const SAMPLE = [
  { id: 1042, title: 'Conference room AV install', status: 'open', city: 'Boston', state: 'MA', start_date: '2026-11-12', category: 'Audio/Visual', rate: 50, rate_type: 'hourly' },
  { id: 1043, title: 'Cat6 drops, 12 ports', status: 'running', city: 'Philadelphia', state: 'PA', start_date: '2026-11-04', category: 'Low voltage cabling', rate: 55, rate_type: 'hourly' },
  { id: 1038, title: 'Laptop refresh, 8 units', status: 'completed', city: 'Austin', state: 'TX', start_date: '2026-10-21', category: 'Computer refresh', rate: 360, rate_type: 'fixed' },
];

module.exports = (app, db) => {
  app.get('/', async (ctx) => {
    if (ctx.user) return ctx.redirect(home(ctx.user.role));
    const catsRes = await db.query('SELECT name FROM categories ORDER BY name');
    const cats = catsRes.rows;
    const statsRes = await db.query(`SELECT
      (SELECT COUNT(*) FROM tech_profiles WHERE verified = 1)::int AS techs,
      (SELECT COUNT(*) FROM work_orders WHERE status = 'open')::int AS open_jobs,
      (SELECT COUNT(*) FROM work_orders WHERE status = 'completed')::int AS done`);
    const s = statsRes.rows[0] || { techs: 0, open_jobs: 0, done: 0 };
    ctx.render('On-site IT work, matched', html`
      <section class="hero">
        <div>
          <h1>Get on-site IT work done by technicians near the job.</h1>
          <p class="lead">Post a work order with the location, scope and rate. Verified technicians bid, you assign one, and the job is tracked task by task until it closes.</p>
          <div class="cta">
            <a class="btn" href="/signup?role=client">Post a work order</a>
            <a class="btn btn-ghost" href="/signup?role=tech">Find work as a technician</a>
          </div>
          <p class="muted">${s.techs.toLocaleString('en-US')} verified technicians. ${s.open_jobs} open jobs. ${s.done} completed.</p>
        </div>
        <div class="board" aria-hidden="true">${SAMPLE.map((w) => ticket(w, { plain: true, foot: w.status === 'open' ? '3 bids' : w.status === 'running' ? '2 of 4 tasks' : 'Reviewed' }))}</div>
      </section>

      <div class="trust">
        <div><b>${s.techs.toLocaleString('en-US')}</b><span>Technicians marked verified</span></div>
        <div><b>${s.open_jobs}</b><span>Open work orders</span></div>
        <div><b>${s.done}</b><span>Jobs completed</span></div>
        <div><b>Every job</b><span>Tracked task by task</span></div>
      </div>

      <section id="how">
        <h2>How a job moves</h2>
        <div class="steps">
          <div class="card"><h3>Publish the work order</h3><p class="muted">Describe the job, where it is, when it starts and what you will pay. Add a task checklist so everyone knows what done means.</p></div>
          <div class="card"><h3>Choose a technician</h3><p class="muted">Compare bids, ratings and past work. Invite someone directly, or send an offer. Contact details are shared once you assign.</p></div>
          <div class="card"><h3>Track it to the end</h3><p class="muted">Message on the job, request schedule or budget changes, tick off tasks, then close the work order and leave a review.</p></div>
        </div>
      </section>
      <section class="dual">
        <div class="card"><h2>For clients and dispatchers</h2>
          <ul><li>Publish work orders, save templates and reuse them.</li><li>Compare bids, invite technicians or send direct offers.</li><li>Approve schedule and budget changes before they happen.</li><li>Block technicians you don't want to work with.</li></ul>
          <a class="btn" href="/signup?role=client">Create a client account</a></div>
        <div class="card"><h2>For technicians</h2>
          <ul><li>Browse open jobs by state, category and rate.</li><li>Bid with your own rate and message.</li><li>Accept offers and invitations from clients.</li><li>Build a reputation with reviews.</li></ul>
          <a class="btn btn-ghost" href="/signup?role=tech">Join as a technician</a></div>
      </section>
      <section>
        <h2>Work we handle</h2>
        <div class="cat-row">${cats.map((c) => html`<span class="tag">${c.name}</span>`)}</div>
      </section>`);
  });

  // ---- signup ----
  const ROLE_COPY = {
    client: ['Create a client account', ['Post work orders in minutes and reuse them as templates.', 'Compare bids, ratings and rates before you assign.', 'Technician contact details stay private until you pick someone.']],
    tech: ['Join as a technician', ['Browse open jobs by location, category and rate.', 'Bid with your own rate once an admin has verified your profile.', 'Build a track record with client reviews.']],
  };

  function signupForm(ctx, v = {}, error) {
    const [title, points] = ROLE_COPY[v.role === 'tech' ? 'tech' : 'client'];
    return html`<div class="auth">
      <div class="card">
        <h1>${title}</h1>
        <p class="muted">It takes a minute. You can change everything later.</p>
        ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
        <form method="post" action="/signup" class="stack">
          ${ctx.csrf()}
          <label>I want to
            <select name="role">
              <option value="client" ${v.role !== 'tech' ? 'selected' : ''}>Hire technicians</option>
              <option value="tech" ${v.role === 'tech' ? 'selected' : ''}>Work as a technician</option>
            </select>
          </label>
          <label>Full name <input name="name" required maxlength="100" autocomplete="name" value="${v.name || ''}"></label>
          <label>Company <span class="hint">Optional</span><input name="company" maxlength="100" autocomplete="organization" value="${v.company || ''}"></label>
          <div class="cols">
            <label>Email <input type="email" name="email" required maxlength="254" autocomplete="email" value="${v.email || ''}"></label>
            <label>Phone <input name="phone" maxlength="30" autocomplete="tel" value="${v.phone || ''}"></label>
          </div>
          <label>Password <span class="hint">At least 8 characters</span><input type="password" name="password" required minlength="8" maxlength="200" autocomplete="new-password"></label>
          <button class="btn">Create account</button>
        </form>
        <p class="muted mt">Already registered? <a href="/login">Log in</a></p>
      </div>
      <aside><h2>What you get</h2><ul>${points.map((p) => html`<li>${p}</li>`)}</ul></aside>
    </div>`;
  }

  app.get('/signup', (ctx) => {
    if (ctx.user) return ctx.redirect(home(ctx.user.role));
    ctx.render('Create account', signupForm(ctx, { role: ctx.query.role === 'tech' ? 'tech' : 'client' }));
  });

  app.post('/signup', async (ctx) => {
    const b = ctx.body;
    const v = {
      role: b.role === 'tech' ? 'tech' : 'client',
      name: str(b.name, 100), company: str(b.company, 100),
      email: str(b.email, 254).toLowerCase(), phone: str(b.phone, 30),
    };
    const pw = String(b.password || '');
    const fail = (msg) => ctx.render('Create account', signupForm(ctx, v, msg), 400);
    if (!v.name) return fail('Enter your name.');
    if (!isEmail(v.email)) return fail('Enter a valid email address.');
    if (pw.length < 8) return fail('Use a password with at least 8 characters.');

    const existing = await db.query('SELECT 1 FROM users WHERE email = $1 LIMIT 1', [v.email]);
    if (existing.rows.length > 0) return fail('An account with that email already exists. Log in instead.');

    const userId = await tx(async (client) => {
      const r = await client.query(
        'INSERT INTO users (role, email, password_hash, name, company, phone) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [v.role, v.email, auth.hashPassword(pw), v.name, v.company, v.phone]
      );
      const uid = Number(r.rows[0].id);
      if (v.role === 'tech') {
        await client.query('INSERT INTO tech_profiles (user_id) VALUES ($1)', [uid]);
      }
      return uid;
    });
    const s = await auth.rotateSession(db, ctx.session.id, userId);
    app.setCookie(ctx.res, s.id);
    ctx.session = s;
    ctx.flash(v.role === 'tech'
      ? 'Account created. Complete your profile so an admin can verify you.'
      : `Welcome to ${BRAND}. Publish your first work order.`, 'ok');
    ctx.res.writeHead(303, { Location: v.role === 'tech' ? '/profile' : '/work-orders/new' });
    ctx.res.end();
  });

  // ---- login / logout ----
  function loginForm(ctx, v = {}, error) {
    return html`<div class="auth">
      <div class="card">
        <h1>Log in</h1>
        ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
        <form method="post" action="/login" class="stack">
          ${ctx.csrf()}
          <input type="hidden" name="next" value="${v.next || ''}">
          <label>Email <input type="email" name="email" required autocomplete="username" value="${v.email || ''}"></label>
          <label>Password <input type="password" name="password" required autocomplete="current-password"></label>
          <button class="btn">Log in</button>
        </form>
        <p class="muted mt">New here? <a href="/signup?role=client">Hire technicians</a> or <a href="/signup?role=tech">work as a technician</a>.</p>
      </div>
      <aside><h2>Back to the board</h2><p>Your open work orders, bids and messages are waiting.</p></aside>
    </div>`;
  }

  app.get('/login', (ctx) => {
    if (ctx.user) return ctx.redirect(home(ctx.user.role));
    ctx.render('Log in', loginForm(ctx, { next: ctx.query.next }));
  });

  app.post('/login', async (ctx) => {
    const email = str(ctx.body.email, 254).toLowerCase();
    const pw = String(ctx.body.password || '');
    const key = `${ctx.req.socket.remoteAddress}|${email}`;
    const fail = (msg, status = 401) => ctx.render('Log in', loginForm(ctx, { email, next: ctx.body.next }, msg), status);
    if (auth.throttled(key)) return fail('Too many attempts. Wait 15 minutes, then try again.', 429);

    const res = await db.query('SELECT * FROM users WHERE email = $1 LIMIT 1', [email]);
    const u = res.rows[0] || null;
    // Always run a hash comparison so timing doesn't reveal whether the email exists.
    const ok = auth.verifyPassword(pw, u ? u.password_hash : 'aa:bb');
    if (!u || !ok || u.imported) { auth.noteFailure(key); return fail('Incorrect email or password. Imported directory profiles cannot log in.'); }
    if (u.status !== 'active') return fail('This account is suspended. Contact support.', 403);

    auth.clearFailures(key);
    const s = await auth.rotateSession(db, ctx.session.id, u.id);
    app.setCookie(ctx.res, s.id);
    ctx.res.writeHead(303, { Location: safeNext(ctx.body.next) || home(u.role) });
    ctx.res.end();
  });

  app.post('/logout', async (ctx) => {
    await auth.destroySession(db, ctx.session.id);
    const s = await auth.newSession(db);
    app.setCookie(ctx.res, s.id);
    ctx.res.writeHead(303, { Location: '/' });
    ctx.res.end();
  });

  // ---- avatars: uploaded image if set, otherwise a generated initials badge ----
  app.get('/avatar/:id', async (ctx) => {
    if (!ctx.user) { ctx.res.writeHead(404); return ctx.res.end(); }
    const res = await db.query('SELECT id, name, avatar FROM users WHERE id = $1 LIMIT 1', [Number(ctx.params.id) || 0]);
    const u = res.rows[0] || null;
    if (!u) { ctx.res.writeHead(404); return ctx.res.end(); }
    const img = avatarBuffer(u.avatar);
    if (img) {
      ctx.res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'private, max-age=300' });
      return ctx.res.end(img.buf);
    }
    const initials = (u.name.match(/\p{L}/gu) ? u.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0].toUpperCase()).join('') : '?') || '?';
    const hue = (Number(u.id) * 47) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="hsl(${hue} 38% 38%)"/><text x="40" y="40" dy=".35em" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="32" font-weight="600" fill="#fff">${esc(initials)}</text></svg>`;
    ctx.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=300', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
    ctx.res.end(svg);
  });

  // ---- account settings (all roles) ----
  async function accountPage(ctx, error) {
    const res = await db.query('SELECT id, role, name, company, phone, email FROM users WHERE id = $1 LIMIT 1', [ctx.user.id]);
    const u = res.rows[0];
    ctx.render('Account settings', html`
      <div class="page-head"><div><h1>Account settings</h1><p>${u.email} · ${u.role === 'client' ? 'Client' : u.role === 'tech' ? 'Technician' : 'Administrator'}</p></div></div>
      ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
      <div class="grid2 top">
        <section class="card">
          <h2>Profile</h2>
          <form method="post" action="/account" class="stack">
            ${ctx.csrf()}
            <div class="person">
              <img id="avatar-preview" class="avatar avatar-lg" src="/avatar/${u.id}" alt="Your photo">
              <label>Photo <span class="hint">Square images look best</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" data-avatar>
              </label>
            </div>
            <input type="hidden" name="avatar_data" id="avatar-data" value="">
            <label>Full name <input name="name" required maxlength="100" value="${u.name}"></label>
            <label>Company <input name="company" maxlength="100" value="${u.company || ''}"></label>
            <label>Phone <input name="phone" maxlength="30" value="${u.phone || ''}"></label>
            <button class="btn">Save changes</button>
          </form>
        </section>
        <section class="card">
          <h2>Change password</h2>
          <form method="post" action="/account/password" class="stack">
            ${ctx.csrf()}
            <label>Current password <input type="password" name="current" required autocomplete="current-password"></label>
            <label>New password <span class="hint">At least 8 characters</span><input type="password" name="password" required minlength="8" maxlength="200" autocomplete="new-password"></label>
            <button class="btn btn-ghost">Update password</button>
          </form>
        </section>
      </div>`);
  }

  app.get('/account', async (ctx) => accountPage(ctx), { roles: ['client', 'tech', 'admin'] });

  app.post('/account', async (ctx) => {
    const name = str(ctx.body.name, 100);
    if (!name) return accountPage(ctx, 'Enter your name.');
    await db.query(
      'UPDATE users SET name = $1, company = $2, phone = $3 WHERE id = $4',
      [name, str(ctx.body.company, 100), str(ctx.body.phone, 30), ctx.user.id]
    );
    const raw = String(ctx.body.avatar_data || '');
    if (raw) {
      if (!avatarBuffer(raw)) return ctx.redirect('/account', 'Profile saved, but that photo could not be used. Choose a JPEG, PNG or WebP under 100 KB.', 'error');
      await db.query('UPDATE users SET avatar = $1 WHERE id = $2', [raw, ctx.user.id]);
    }
    ctx.redirect('/account', 'Profile saved.', 'ok');
  }, { roles: ['client', 'tech', 'admin'] });

  app.post('/account/password', async (ctx) => {
    const res = await db.query('SELECT password_hash FROM users WHERE id = $1 LIMIT 1', [ctx.user.id]);
    const u = res.rows[0];
    const pw = String(ctx.body.password || '');
    if (!auth.verifyPassword(String(ctx.body.current || ''), u.password_hash)) return accountPage(ctx, 'Your current password is incorrect.');
    if (pw.length < 8) return accountPage(ctx, 'Use a new password with at least 8 characters.');
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [auth.hashPassword(pw), ctx.user.id]);
    // Sign out every other device.
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [ctx.user.id, ctx.session.id]);
    ctx.redirect('/account', 'Password updated. Other devices were signed out.', 'ok');
  }, { roles: ['client', 'tech', 'admin'] });
};