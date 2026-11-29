'use strict';
const { html, money, rateLabel, fmtDate, ago, ticketId, badge, stars, avatar, icon, ticket, empty, place, meta } = require('../lib/view');
const { str, arr, id, num, notify, US_STATES, categories, techRating, isBlocked, TASK_DONE, TASK_TOTAL, PAGE, pageOf, like } = require('../lib/helpers');
const { tx } = require('../lib/db');

function pager(ctx, page, total, base) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (pages <= 1) return '';
  const qs = (p) => { const u = new URLSearchParams(ctx.query); u.set('page', p); return `${base}?${u}`; };
  const candidates = new Set([1, pages, page - 1, page, page + 1, page - 2, page + 2]);
  const visible = [...candidates].filter(p => p >= 1 && p <= pages).sort((a,b)=>a-b);
  const items = []; let last = 0;
  for (const p of visible) { if (last && p-last > 1) items.push({gap:true}); items.push({page:p}); last=p; }
  return html`<nav class="pager numbered-pager" aria-label="Technician pages">
    ${page > 1 ? html`<a class="pager-prev" href="${qs(page-1)}" aria-label="Previous page">‹</a>` : ''}
    ${items.map(item => item.gap ? html`<span class="pager-gap" aria-hidden="true">…</span>` : html`<a class="pager-page ${item.page===page?'active':''}" href="${qs(item.page)}" ${item.page===page?'aria-current="page"':''}>${item.page}</a>`)}
    ${page < pages ? html`<a class="pager-next" href="${qs(page+1)}" aria-label="Next page">›</a>` : ''}
  </nav>`;
}

module.exports = (app, db) => {
  const techSkills = async (uid) => {
    const res = await db.query(
      'SELECT c.name FROM tech_skills s JOIN categories c ON c.id = s.category_id WHERE s.user_id = $1 ORDER BY c.name',
      [uid]
    );
    return res.rows.map((r) => r.name);
  };
  const act = (ctx, action, label, cls = 'btn btn-sm', confirm = '') => html`
    <form method="post" action="${action}" class="inline" ${confirm ? html`data-confirm="${confirm}"` : ''}>${ctx.csrf()}<button class="${cls}">${label}</button></form>`;
  const stat = (n, label, href) => html`<a class="stat" href="${href}"><b>${n}</b><span>${label}</span></a>`;
  const filterCats = (cats, sel) => cats.map((c) => html`<option value="${c.id}" ${sel === c.id ? 'selected' : ''}>${c.name}</option>`);

  // ======================================================= CLIENT: technician directory
  app.get('/contractors', async (ctx) => {
    const isAdminDirectory = ctx.user.role === 'admin';
    const q = str(ctx.query.q, 100), cat = id(ctx.query.category), skill = str(ctx.query.skill, 100);
    const state = str(ctx.query.state, 2).toUpperCase(), country = str(ctx.query.country, 60);
    const minRate = num(ctx.query.min_rate, { min: 0, max: 100000 });
    const maxRate = num(ctx.query.max_rate, { min: 0, max: 100000 });
    const availability = str(ctx.query.availability, 50);
    const rating = num(ctx.query.rating, { min: 1, max: 5 });
    const sort = ['recommended','rate_low','rate_high','name'].includes(ctx.query.sort) ? ctx.query.sort : 'recommended';
    const page = pageOf(ctx.query);
    const savedOnly = !isAdminDirectory && ctx.query.view === 'saved';
    const workOrderId = id(ctx.query.work_order);

    let selectedWorkOrder = null;
    if (workOrderId && !isAdminDirectory) {
      const woRes = await db.query(
        "SELECT id, title, city, state FROM work_orders WHERE id = $1 AND client_id = $2 AND status = 'open' LIMIT 1",
        [workOrderId, ctx.user.id]
      );
      selectedWorkOrder = woRes.rows[0] || null;
    }

    const where = ["u.status = 'active'", '(p.verified = 1 OR u.imported = 1)'];
    const args = [];
    const push = (val) => { args.push(val); return `$${args.length}`; };

    if (!isAdminDirectory) {
      where.push(`NOT EXISTS (SELECT 1 FROM blocked_profiles b WHERE b.client_id = ${push(ctx.user.id)} AND b.tech_id = u.id)`);
    }
    if (savedOnly) {
      where.push(`EXISTS (SELECT 1 FROM saved_profiles sp WHERE sp.client_id = ${push(ctx.user.id)} AND sp.tech_id = u.id)`);
    }
    if (selectedWorkOrder) {
      if (selectedWorkOrder.city) where.push(`LOWER(p.city) = LOWER(${push(selectedWorkOrder.city)})`);
      if (selectedWorkOrder.state) where.push(`LOWER(p.state) = LOWER(${push(selectedWorkOrder.state)})`);
    }
    if (q) {
      const pat = like(q);
      where.push(`(u.name LIKE ${push(pat)} ESCAPE '\\' OR p.headline LIKE ${push(pat)} ESCAPE '\\' OR p.bio LIKE ${push(pat)} ESCAPE '\\' OR p.city LIKE ${push(pat)} ESCAPE '\\' OR p.state LIKE ${push(pat)} ESCAPE '\\' OR p.country LIKE ${push(pat)} ESCAPE '\\' OR p.address LIKE ${push(pat)} ESCAPE '\\' OR p.specialty LIKE ${push(pat)} ESCAPE '\\' OR EXISTS (SELECT 1 FROM tech_skills sx JOIN categories cx ON cx.id = sx.category_id WHERE sx.user_id = u.id AND cx.name LIKE ${push(pat)} ESCAPE '\\'))`);
    }
    if (cat) where.push(`EXISTS (SELECT 1 FROM tech_skills s WHERE s.user_id = u.id AND s.category_id = ${push(cat)})`);
    if (skill) where.push(`EXISTS (SELECT 1 FROM tech_skills s JOIN categories c ON c.id = s.category_id WHERE s.user_id = u.id AND c.name LIKE ${push(like(skill))} ESCAPE '\\')`);
    if (US_STATES.includes(state)) where.push(`p.state = ${push(state)}`);
    if (country) where.push(`p.country LIKE ${push(like(country))} ESCAPE '\\'`);
    if (minRate !== null && minRate !== undefined) where.push(`p.hourly_rate >= ${push(minRate)}`);
    if (maxRate !== null && maxRate !== undefined) where.push(`p.hourly_rate <= ${push(maxRate)}`);
    if (availability) where.push(`p.availability LIKE ${push(like(availability))} ESCAPE '\\'`);
    if (rating) where.push(`(SELECT COALESCE(AVG(rating), 0) FROM reviews WHERE tech_id = u.id) >= ${push(rating)}`);

    const whereArgs = [...args];
    const order = sort === 'rate_low'
      ? 'p.hourly_rate IS NULL, p.hourly_rate ASC'
      : sort === 'rate_high'
        ? 'p.hourly_rate DESC NULLS LAST'
        : sort === 'name'
          ? 'LOWER(u.name) ASC'
          : 'p.verified DESC, nrev DESC, avg DESC, u.id DESC';

    const savedExpr = isAdminDirectory ? '0 AS saved' : `EXISTS (SELECT 1 FROM saved_profiles sp WHERE sp.client_id = ${push(ctx.user.id)} AND sp.tech_id = u.id) AS saved`;
    const limitPh = push(PAGE + 1);
    const offsetPh = push((page - 1) * PAGE);

    const rowsRes = await db.query(
      `SELECT u.id, u.name, u.imported, p.contractor_id, p.verified, p.headline, p.bio, p.city, p.state, p.country, p.specialty, p.hourly_rate, p.availability,
        (SELECT COALESCE(AVG(rating), 0)::float FROM reviews WHERE tech_id = u.id) AS avg,
        (SELECT COUNT(*)::int FROM reviews WHERE tech_id = u.id) AS nrev,
        ${savedExpr}
       FROM users u JOIN tech_profiles p ON p.user_id = u.id
       WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limitPh} OFFSET ${offsetPh}`,
      args
    );
    const rows = rowsRes.rows;

    const totalRes = await db.query(
      `SELECT COUNT(*)::int AS n FROM users u JOIN tech_profiles p ON p.user_id = u.id WHERE ${where.join(' AND ')}`,
      whereArgs
    );
    const total = totalRes.rows[0]?.n || 0;

    const cats = await categories(db);
    let jobs = [];
    if (!isAdminDirectory) {
      const jRes = await db.query(
        "SELECT id, title, city, state FROM work_orders WHERE client_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 100",
        [ctx.user.id]
      );
      jobs = jRes.rows;
    }

    const skillsByUid = new Map();
    for (const t of rows.slice(0, PAGE)) {
      skillsByUid.set(t.id, await techSkills(t.id));
    }

    ctx.render('Technician directory', html`
      <div class="directory-head">
        <div><span class="eyebrow">FIELDLINK NETWORK</span><h1>Find the right technician</h1><p>Explore technicians, compare experience and connect with the right people for your next job.</p></div>
        <div class="directory-count"><b>${total.toLocaleString('en-US')}</b><span>technicians</span></div>
      </div>
      <nav class="directory-tabs" aria-label="Technician lists">
        <a class="${!savedOnly ? 'active' : ''}" href="/contractors">${icon('users','i-sm')} All technicians</a>
        ${!isAdminDirectory ? html`<a class="${savedOnly ? 'active' : ''}" href="/contractors?view=saved">${icon('bookmark','i-sm')} Saved profiles</a><a href="/blocked">${icon('ban','i-sm')} Blocked profiles</a>` : html`<span class="muted">Admin directory · full search</span>`}
      </nav>
      <div class="directory-layout">
        <aside class="directory-filter card">
          <div class="filter-heading"><div><h2>Refine your search</h2><p>Use filters to narrow the directory.</p></div><span class="filter-icon">${icon('sliders')}</span></div>
          <form method="get" action="/contractors" class="advanced-form">
            ${savedOnly ? html`<input type="hidden" name="view" value="saved">` : ''}
            <label class="filter-label">Search keywords<input name="q" value="${q}" placeholder="Name, skills, address…"></label>
            <details class="advanced-fields" open>
              <summary>Advanced search <span>+</span></summary>
              <div class="advanced-inner">
                <label class="filter-label">Work order <select name="work_order" id="directory-work-order"><option value="">Any work order</option>${jobs.map(w => html`<option value="${w.id}" ${workOrderId===w.id?'selected':''} data-city="${w.city}" data-state="${w.state}">${w.title} · ${[w.city,w.state].filter(Boolean).join(', ')}</option>`)}</select></label>
                <div class="filter-section"><b>Specialization</b>
                  <label class="filter-label">Category<select name="category"><option value="">All categories</option>${cats.map(c => html`<option value="${c.id}" ${cat===c.id?'selected':''}>${c.name}</option>`)}</select></label>
                  <label class="filter-label">Skill contains<input name="skill" value="${skill}" placeholder="e.g. CCTV, networking"></label>
                </div>
                <div class="filter-section"><b>Location</b>
                  <label class="filter-label">Country<input name="country" value="${country}" placeholder="Country"></label>
                  <label class="filter-label">State / region<select name="state"><option value="">Any state</option>${US_STATES.map(s => html`<option value="${s}" ${state===s?'selected':''}>${s}</option>`)}</select></label>
                  <p class="filter-hint">Choose a work order to focus the search on its location. Exact mileage requires technician coordinates, which are not present in the imported records.</p>
                </div>
                <div class="filter-section"><b>Hourly rate (USD)</b><div class="rate-range"><input name="min_rate" type="number" min="0" step="1" value="${minRate ?? ''}" placeholder="Min rate"><span>to</span><input name="max_rate" type="number" min="0" step="1" value="${maxRate ?? ''}" placeholder="Max rate"></div></div>
                <div class="filter-section"><b>Availability</b><input name="availability" value="${availability}" placeholder="e.g. weekdays, immediate"></div>
                <div class="filter-section"><b>Minimum rating</b><select name="rating"><option value="">Any rating</option>${[5,4,3,2,1].map(n=>html`<option value="${n}" ${rating===n?'selected':''}>${n}+ stars</option>`)}</select></div>
              </div>
            </details>
            <label class="filter-label sort-label">Sort by<select name="sort"><option value="recommended" ${sort==='recommended'?'selected':''}>Recommended</option><option value="rate_low" ${sort==='rate_low'?'selected':''}>Lowest hourly rate</option><option value="rate_high" ${sort==='rate_high'?'selected':''}>Highest hourly rate</option><option value="name" ${sort==='name'?'selected':''}>Name A–Z</option></select></label>
            <div class="filter-actions"><a class="btn btn-ghost btn-sm" href="/contractors${savedOnly?'?view=saved':''}">Reset</a><button class="btn btn-sm">${icon('search','i-sm')} Search</button></div>
          </form>
        </aside>
        <section class="directory-results">
          <div class="results-toolbar"><div><h2>${savedOnly?'Saved profiles':'All technicians'}</h2><p>${total.toLocaleString('en-US')} matching profiles · Page ${page}</p></div><span class="results-live">${icon('check','i-sm')} Directory updated</span></div>
          ${rows.length ? html`<div class="technician-list">${rows.slice(0,PAGE).map(t => {
            const sk = skillsByUid.get(t.id) || [];
            return html`
            <article class="technician-card">
              <div class="tech-avatar-column">${avatar(t.id,'avatar-xl')}<div class="tech-rating">${stars(t.avg,t.nrev)}</div>${t.verified ? html`<span class="badge b-completed">${icon('shield','i-sm')} Verified</span>` : html`<span class="badge b-pending">Not verified</span>`}</div>
              <div class="tech-main">
                <div class="tech-card-top"><div><h3><a href="/contractors/${t.id}" data-quick>${t.name}</a> <span class="tech-id">#${t.contractor_id || t.id}</span></h3><p class="tech-headline">${t.headline || t.specialty || 'Field technician'}</p></div><span class="tech-rate">${t.hourly_rate!==null && t.hourly_rate!=='' ? money(t.hourly_rate)+'/hour' : 'Rate on request'}</span></div>
                <div class="tech-tags">${sk.slice(0,9).map(s=>html`<span class="tag">${icon('tag','i-sm')}${s}</span>`)}${sk.length>9?html`<span class="tag tag-more">+${sk.length-9} more</span>`:''}</div>
                ${t.bio ? html`<p class="tech-bio">${t.bio.slice(0,190)}${t.bio.length>190?'…':''}</p>` : ''}
                <div class="tech-card-bottom"><span class="tech-location">${icon('pin','i-sm')} ${[t.city,t.state,t.country].filter(Boolean).join(', ') || 'Location not listed'}</span><div class="actions">${!isAdminDirectory ? html`<form method="post" action="/contractors/${t.id}/${t.saved?'unsave':'save'}" class="inline">${ctx.csrf()}<button class="btn btn-sm btn-ghost">${icon('bookmark','i-sm')} ${t.saved?'Saved':'Save'}</button></form>` : ''}<a class="btn btn-sm" href="/contractors/${t.id}" ${t.verified?'data-quick':''}>${t.verified?'View profile':'View details'}</a></div></div>
              </div>
            </article>`;
          })}</div>` : empty(savedOnly?'No saved profiles yet':'No technicians found','Try removing a filter or broadening your search.',html`<a class="btn btn-sm" href="/contractors">Clear filters</a>`)}
          ${pager(ctx,page,total,'/contractors')}
        </section>
      </div>`);
  }, { roles: ['client', 'admin'] });

  app.get('/contractors/:id', async (ctx) => {
    const tid = id(ctx.params.id);
    const tRes = tid ? await db.query(
      'SELECT u.id, u.name, u.email, u.imported, u.phone, u.status, p.* FROM users u JOIN tech_profiles p ON p.user_id = u.id WHERE u.id = $1 LIMIT 1',
      [tid]
    ) : { rows: [] };
    const t = tRes.rows[0] || null;
    if (!t) return ctx.notFound();
    const isAdmin = ctx.user.role === 'admin';
    const isClient = ctx.user.role === 'client';
    if (!isAdmin && (t.status !== 'active' || (!t.verified && !t.imported))) return ctx.notFound();

    const blocked = isClient && await isBlocked(db, ctx.user.id, t.id);
    const r = await techRating(db, t.id);
    const revRes = await db.query(
      'SELECT r.rating, r.comment, r.created_at, w.title FROM reviews r JOIN work_orders w ON w.id = r.work_order_id WHERE r.tech_id = $1 ORDER BY r.id DESC LIMIT 20',
      [t.id]
    );
    const reviews = revRes.rows;
    const doneRes = await db.query(
      "SELECT COUNT(*)::int AS n FROM work_orders WHERE assigned_tech_id = $1 AND status = 'completed'",
      [t.id]
    );
    const done = doneRes.rows[0]?.n || 0;
    const savedRes = isClient ? await db.query(
      'SELECT 1 FROM saved_profiles WHERE client_id = $1 AND tech_id = $2 LIMIT 1',
      [ctx.user.id, t.id]
    ) : { rows: [] };
    const saved = savedRes.rows.length > 0;
    const contact = isAdmin || isClient;
    const openWOs = isClient && t.verified && !blocked
      ? (await db.query("SELECT id, title FROM work_orders WHERE client_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 50", [ctx.user.id])).rows
      : [];
    const skills = await techSkills(t.id);

    ctx.render(t.name, html`
      <div class="profile-banner">
        <div class="profile-banner-person">${avatar(t.id, 'avatar-profile')}<div>
          <a class="profile-back" href="${isAdmin ? '/admin/users' : '/contractors'}">${isAdmin ? 'Back to users' : 'Back to technicians'}</a>
          <h1>${t.name} <span class="profile-contractor-id">#${t.contractor_id || t.id}</span></h1>
          <p>${t.headline || t.specialty || 'Field technician'}</p>
          <div class="profile-meta">${t.verified ? html`<span class="profile-verified">${icon('shield','i-sm')} ${t.imported ? 'Source marked verified' : 'Verified account'}</span>` : html`<span class="profile-unverified">Not verified</span>`}<span>${icon('pin','i-sm')} ${[t.city,t.state,t.country].filter(Boolean).join(', ') || 'Location not listed'}</span><span>${stars(r.avg,r.n)}</span></div>
        </div></div>
        <div class="profile-banner-side"><strong>${t.hourly_rate ? money(t.hourly_rate)+'/hour' : 'Rate on request'}</strong>${isClient ? html`<div class="actions">${act(ctx, `/contractors/${t.id}/${saved ? 'unsave' : 'save'}`, saved ? 'Saved' : 'Save profile', saved ? 'btn btn-sm btn-ghost' : 'btn btn-sm')}${blocked ? act(ctx, `/contractors/${t.id}/unblock`, 'Unblock', 'btn btn-sm btn-ghost') : act(ctx, `/contractors/${t.id}/block`, 'Block', 'btn btn-sm btn-danger', 'Block this technician? They will no longer see or bid on your open work orders.')}</div>` : ''}</div>
      </div>
      <div class="split">
        <div>
          <section class="card"><h2>Bio</h2><p class="pre">${t.bio || 'This technician has not written a bio yet.'}</p>
            <h3>Skills</h3><p class="tags mt">${skills.map((s) => html`<span class="tag">${s}</span>`)}</p></section>
          <section class="card"><h2>Reviews</h2>
            ${reviews.length ? reviews.map((v) => html`<div class="review"><span class="stars">${'★'.repeat(v.rating)}${'☆'.repeat(5 - v.rating)}</span>
              <span class="muted">${v.title}, ${ago(v.created_at)}</span><p class="pre">${v.comment || ''}</p></div>`) : html`<p class="muted">No reviews yet.</p>`}
          </section>
        </div>
        <div>
          <section class="card"><h2>Details</h2><dl class="kv">
            <dt>Rate</dt><dd>${t.hourly_rate ? money(t.hourly_rate) + ' / hr' : 'On request'}</dd>
            ${t.contractor_id ? html`<dt>Contractor ID</dt><dd>${t.contractor_id}</dd>` : ''}
            <dt>Address</dt><dd>${t.address || [t.city, t.state, t.country].filter(Boolean).join(', ') || 'Address not listed'}</dd>
            ${t.availability ? html`<dt>Availability</dt><dd>${t.availability}</dd>` : ''}
            <dt>Rating</dt><dd>${stars(r.avg, r.n)}</dd>
            <dt>Jobs completed</dt><dd>${done}</dd>
            ${contact ? html`<dt>Contact</dt><dd>${t.phone || 'No phone listed'}<br>${t.imported ? (t.contact_email || 'No email listed') : t.email}</dd>` : ''}
          </dl>
          ${contact ? '' : html`<p class="muted">Contact details are unavailable for this account.</p>`}</section>
          ${isClient && t.verified && !blocked ? html`<section class="card"><h2>Bring them onto a job</h2>
            ${openWOs.length ? html`<form method="post" class="stack" action="/contractors/${t.id}/invite">${ctx.csrf()}
              <label>Work order <select name="work_order_id" required>${openWOs.map((w) => html`<option value="${w.id}">${w.title}</option>`)}</select></label>
              <label>Offer rate in USD <span class="hint">Only needed for an offer</span><input name="rate" type="number" min="0" max="100000" step="0.01"></label>
              <label>Message <span class="hint">Optional</span><textarea name="message" rows="2" maxlength="500"></textarea></label>
              <div class="actions"><button class="btn btn-sm" formaction="/contractors/${t.id}/invite">Invite to bid</button>
                <button class="btn btn-sm btn-ghost" formaction="/contractors/${t.id}/offer">Make an offer</button></div></form>`
              : html`<p class="muted">Publish a work order first, then invite this technician to bid or send an offer.</p><a class="btn btn-sm" href="/work-orders/new">New work order</a>`}
          </section>` : ''}
        </div>
      </div>`);
  }, { roles: ['client', 'admin'] });

  for (const [action, sql] of [
    ['save', 'INSERT INTO saved_profiles (client_id, tech_id) VALUES ($1, $2) ON CONFLICT DO NOTHING'],
    ['unsave', 'DELETE FROM saved_profiles WHERE client_id = $1 AND tech_id = $2'],
  ]) {
    app.post(`/contractors/:id/${action}`, async (ctx) => {
      const tid = id(ctx.params.id);
      const uRes = tid ? await db.query("SELECT 1 FROM users WHERE id = $1 AND role = 'tech' LIMIT 1", [tid]) : { rows: [] };
      if (!tid || uRes.rows.length === 0) return ctx.notFound();
      if (action === 'save' && await isBlocked(db, ctx.user.id, tid)) return ctx.redirect(`/contractors/${tid}`, 'Unblock this technician before saving them.', 'error');
      await db.query(sql, [ctx.user.id, tid]);
      ctx.redirect(`/contractors/${tid}`, action === 'save' ? 'Profile saved.' : 'Removed from saved profiles.', 'ok');
    }, { roles: ['client'] });
  }

  app.get('/saved', async (ctx) => {
    const res = await db.query(
      `SELECT u.id, u.name, p.headline, p.city, p.state, p.country, p.specialty, p.hourly_rate,
        (SELECT COALESCE(AVG(rating), 0)::float FROM reviews WHERE tech_id = u.id) AS avg,
        (SELECT COUNT(*)::int FROM reviews WHERE tech_id = u.id) AS nrev
       FROM saved_profiles sp JOIN users u ON u.id = sp.tech_id JOIN tech_profiles p ON p.user_id = u.id
       WHERE sp.client_id = $1 ORDER BY u.name`,
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('Saved profiles', html`
      <div class="page-head"><div><h1>Saved profiles</h1><p>Technicians you want to find again.</p></div></div>
      ${rows.length ? html`<div class="grid3">${rows.map((t) => html`<article class="card">
        <div class="person">${avatar(t.id)}<span><a href="/contractors/${t.id}" data-quick><b>${t.name}</b></a><span class="muted">${t.headline || ''}</span></span></div>
        <p class="mt">${meta(place(t.city, t.state) || '—', t.hourly_rate ? money(t.hourly_rate) + '/hr' : 'Rate on request')}</p><p>${stars(t.avg, t.nrev)}</p></article>`)}</div>`
        : empty('Nothing saved yet', 'Use "Save profile" on a technician to keep them here.', html`<a class="btn btn-sm" href="/contractors">Find technicians</a>`)}`);
  }, { roles: ['client'] });

  // ======================================================= TECHNICIAN
  app.get('/tech', async (ctx) => {
    const uid = ctx.user.id;
    const profRes = await db.query('SELECT * FROM tech_profiles WHERE user_id = $1 LIMIT 1', [uid]);
    const prof = profRes.rows[0] || {};
    const countOf = async (sql) => (await db.query(sql, [uid])).rows[0]?.n || 0;
    const bids = await countOf("SELECT COUNT(*)::int AS n FROM applications WHERE tech_id = $1 AND status = 'pending'");
    const completed = await countOf("SELECT COUNT(*)::int AS n FROM work_orders WHERE assigned_tech_id = $1 AND status = 'completed'");
    const offers = await countOf("SELECT COUNT(*)::int AS n FROM offers WHERE tech_id = $1 AND status = 'pending'");
    const invites = await countOf("SELECT COUNT(*)::int AS n FROM invitations WHERE tech_id = $1 AND status = 'pending'");
    const running = (await db.query(
      `SELECT w.id, w.title, w.assigned_at, c.name AS client_name, c.id AS client_id, ${TASK_DONE} AS done, ${TASK_TOTAL} AS total
       FROM work_orders w JOIN users c ON c.id = w.client_id WHERE w.assigned_tech_id = $1 AND w.status = 'running' ORDER BY w.id DESC LIMIT 5`,
      [uid]
    )).rows;
    const r = await techRating(db, uid);
    const skills = await techSkills(uid);
    const complete = prof.headline && prof.city && prof.state && prof.hourly_rate && skills.length;
    const recent = (await db.query(
      'SELECT a.status, a.proposed_rate, w.id, w.title, w.rate_type FROM applications a JOIN work_orders w ON w.id = a.work_order_id WHERE a.tech_id = $1 ORDER BY a.id DESC LIMIT 5',
      [uid]
    )).rows;
    ctx.render('Dashboard', html`
      <div class="page-head"><h1>Dashboard</h1><a class="btn" href="/jobs">${icon('search')}Find work</a></div>
      ${!prof.verified ? html`<div class="flash flash-info">${complete
        ? 'Your profile is complete and waiting for verification. You can bid once an admin verifies you.'
        : html`Finish your <a href="/profile">profile</a> (headline, location, rate and at least one skill) so an admin can verify you.`}</div>` : ''}
      ${offers || invites ? html`<div class="flash flash-info">${[offers ? html`<a href="/offers">${offers} offer${offers === 1 ? '' : 's'}</a>` : '', offers && invites ? ' and ' : '', invites ? html`<a href="/invitations">${invites} invitation${invites === 1 ? '' : 's'}</a>` : '']} waiting for you.</div>` : ''}
      <div class="stats">
        ${stat(running.length, 'Running assignments', '/assignments?status=running')}
        ${stat(bids, 'Pending bids', '/applications')}
        ${stat(completed, 'Completed jobs', '/assignments?status=completed')}
        ${stat(r.n ? r.avg.toFixed(1) : '—', `Rating from ${r.n} review${r.n === 1 ? '' : 's'}`, '/reviews')}
      </div>
      <div class="grid2 top">
        <section class="card"><div class="card-head"><h2>Running assignments</h2><a href="/assignments">View all</a></div>
          ${running.length ? html`<ul class="list">${running.map((w) => html`<li><span><a href="/work-orders/${w.id}">${w.title}</a><br><span class="muted">${w.client_name}, assigned ${ago(w.assigned_at)}</span></span><span class="muted">${w.done}/${w.total} tasks</span></li>`)}</ul>`
            : html`<p class="muted">Nothing running yet.</p><a class="btn btn-sm" href="/jobs">Find work</a>`}</section>
        <section class="card"><div class="card-head"><h2>Recent bids</h2><a href="/applications">View all</a></div>
          ${recent.length ? html`<ul class="list">${recent.map((a) => html`<li><span><a href="/work-orders/${a.id}">${a.title}</a><br><span class="muted">${a.proposed_rate !== null ? rateLabel(a.proposed_rate, a.rate_type) : ''}</span></span>${badge(a.status)}</li>`)}</ul>` : html`<p class="muted">You haven't bid on anything yet.</p>`}</section>
      </div>`);
  }, { roles: ['tech'] });

  app.get('/jobs', async (ctx) => {
    const q = str(ctx.query.q, 80), cat = id(ctx.query.category), state = str(ctx.query.state, 2).toUpperCase();
    const minRate = num(ctx.query.min_rate, { min: 0, max: 1000 });
    const page = pageOf(ctx.query);
    const args = [ctx.user.id];
    const push = (val) => { args.push(val); return `$${args.length}`; };
    const where = ["w.status = 'open'", `NOT EXISTS (SELECT 1 FROM blocked_profiles b WHERE b.client_id = w.client_id AND b.tech_id = ${push(ctx.user.id)})`];
    if (q) {
      const pat = like(q);
      where.push(`(w.title LIKE ${push(pat)} ESCAPE '\\' OR w.description LIKE ${push(pat)} ESCAPE '\\' OR w.city LIKE ${push(pat)} ESCAPE '\\')`);
    }
    if (cat) where.push(`w.category_id = ${push(cat)}`);
    if (US_STATES.includes(state)) where.push(`w.state = ${push(state)}`);
    if (minRate) where.push(`w.rate >= ${push(minRate)}`);

    const limitPh = push(PAGE + 1);
    const offsetPh = push((page - 1) * PAGE);
    const rowsRes = await db.query(
      `SELECT w.id, w.title, w.city, w.state, w.rate, w.rate_type, w.start_date, w.status, c.name AS category,
        (SELECT status FROM applications a WHERE a.work_order_id = w.id AND a.tech_id = $1 LIMIT 1) AS my_status,
        (SELECT COUNT(*)::int FROM applications a WHERE a.work_order_id = w.id AND a.status = 'pending') AS bids
       FROM work_orders w LEFT JOIN categories c ON c.id = w.category_id
       WHERE ${where.join(' AND ')} ORDER BY w.id DESC LIMIT ${limitPh} OFFSET ${offsetPh}`,
      args
    );
    const rows = rowsRes.rows;
    const cats = await categories(db);

    ctx.render('Find work', html`
      <div class="page-head"><div><h1>Find work</h1><p>Open jobs from clients near you.</p></div></div>
      <form method="get" class="filters">
        <input name="q" placeholder="Job or city" aria-label="Search" value="${q}">
        <select name="category" aria-label="Category"><option value="">Any category</option>${filterCats(cats, cat)}</select>
        <select name="state" aria-label="State"><option value="">Any state</option>${US_STATES.map((s) => html`<option ${state === s ? 'selected' : ''}>${s}</option>`)}</select>
        <input name="min_rate" type="number" min="0" step="1" placeholder="Min rate" aria-label="Minimum rate" value="${minRate || ''}">
        <button class="btn btn-sm">Search</button>
      </form>
      ${rows.length ? html`<div class="tickets">${rows.slice(0, PAGE).map((w) => ticket(w, {
        quick: true, foot: w.my_status && w.my_status !== 'withdrawn' ? badge(w.my_status) : `${w.bids} bid${w.bids === 1 ? '' : 's'}`,
      }))}</div>` : empty('No open jobs match', 'Try a different state or remove a filter.')}
      ${pager(ctx, page, rows.length > PAGE, '/jobs')}`);
  }, { roles: ['tech'] });

  app.get('/applications', async (ctx) => {
    const res = await db.query(
      'SELECT a.status, a.proposed_rate, a.created_at, w.id, w.title, w.status AS wstatus, w.city, w.state, w.rate_type FROM applications a JOIN work_orders w ON w.id = a.work_order_id WHERE a.tech_id = $1 ORDER BY a.id DESC LIMIT 200',
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('My bids', html`
      <div class="page-head"><div><h1>My bids</h1><p>Every job you have bid on.</p></div></div>
      ${rows.length ? html`<div class="table-wrap"><table><thead><tr><th>Job</th><th>Location</th><th>My rate</th><th>My bid</th><th>Job status</th></tr></thead>
        <tbody>${rows.map((a) => html`<tr><td><a href="/work-orders/${a.id}">${a.title}</a><br><span class="muted">${ticketId(a.id)}, bid ${ago(a.created_at)}</span></td>
          <td>${place(a.city, a.state)}</td><td>${a.proposed_rate !== null ? rateLabel(a.proposed_rate, a.rate_type) : '—'}</td>
          <td>${badge(a.status)}</td><td>${badge(a.wstatus)}</td></tr>`)}</tbody></table></div>`
        : empty('No bids yet', 'Find an open job and submit your first bid.', html`<a class="btn btn-sm" href="/jobs">Find work</a>`)}`);
  }, { roles: ['tech'] });

  // ---- technician profile ----
  function profileForm(ctx, v, cats, error) {
    const mine = new Set(v.skillIds || []);
    return html`
      <div class="page-head"><div><h1>My profile</h1><p>${v.verified ? html`<span class="badge b-completed">Verified</span> Clients can find and hire you.` : html`<span class="badge b-pending">Awaiting verification</span> An admin reviews complete profiles.`}</p></div>
        <a class="btn btn-sm btn-ghost" href="/account">Change photo or password</a></div>
      ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
      <form method="post" action="/profile" class="card form-card stack">${ctx.csrf()}
        <div class="cols"><label>Full name <input name="name" required maxlength="100" value="${v.name || ''}"></label>
          <label>Phone <input name="phone" maxlength="30" value="${v.phone || ''}"></label></div>
        <label>Headline <input name="headline" maxlength="120" value="${v.headline || ''}" placeholder="CompTIA A+ field technician, 8 years"></label>
        <label>About you <textarea name="bio" rows="5" maxlength="2000">${v.bio || ''}</textarea></label>
        <div class="cols"><label>City <input name="city" maxlength="80" value="${v.city || ''}"></label>
          <label>State <select name="state"><option value="">Choose</option>${US_STATES.map((s) => html`<option ${v.state === s ? 'selected' : ''}>${s}</option>`)}</select></label></div>
        <label>Hourly rate in USD <input name="hourly_rate" type="number" min="0" max="1000" step="0.01" value="${v.hourly_rate ?? ''}"></label>
        <fieldset><legend>Skills</legend><div class="checks">${cats.map((c) => html`<label class="check"><input type="checkbox" name="skills" value="${c.id}" ${mine.has(c.id) ? 'checked' : ''}> ${c.name}</label>`)}</div></fieldset>
        <div><button class="btn">Save profile</button></div>
      </form>`;
  }

  app.get('/profile', async (ctx) => {
    const pRes = await db.query(
      'SELECT u.name, u.phone, p.* FROM users u JOIN tech_profiles p ON p.user_id = u.id WHERE u.id = $1 LIMIT 1',
      [ctx.user.id]
    );
    const p = pRes.rows[0] || {};
    const skRes = await db.query('SELECT category_id FROM tech_skills WHERE user_id = $1', [ctx.user.id]);
    p.skillIds = skRes.rows.map((r) => r.category_id);
    const cats = await categories(db);
    ctx.render('My profile', profileForm(ctx, p, cats));
  }, { roles: ['tech'] });

  app.post('/profile', async (ctx) => {
    const b = ctx.body;
    const cats = await categories(db);
    const valid = new Set(cats.map((c) => Number(c.id)));
const skillIds = arr(b.skills)
  .map((x) => Number(id(x)))
  .filter((x) => Number.isInteger(x) && x > 0 && valid.has(x))
  .slice(0, 30);
    const profRes = await db.query('SELECT verified FROM tech_profiles WHERE user_id = $1 LIMIT 1', [ctx.user.id]);
    const v = {
      name: str(b.name, 100), phone: str(b.phone, 30), headline: str(b.headline, 120), bio: str(b.bio, 2000),
      city: str(b.city, 80), state: str(b.state, 2).toUpperCase(), hourly_rate: b.hourly_rate, skillIds,
      verified: profRes.rows[0]?.verified,
    };
    const rate = num(b.hourly_rate, { min: 0, max: 1000 });
    const fail = (m) => ctx.render('My profile', profileForm(ctx, v, cats, m), 400);
    if (!v.name) return fail('Enter your name.');
    if (rate === undefined) return fail('Enter the rate as a number between 0 and 1000.');
    if (v.state && !US_STATES.includes(v.state)) return fail('Choose a valid state.');

    await tx(async (client) => {
      await client.query('UPDATE users SET name = $1, phone = $2 WHERE id = $3', [v.name, v.phone, ctx.user.id]);
      await client.query(
        'UPDATE tech_profiles SET headline = $1, bio = $2, city = $3, state = $4, hourly_rate = $5 WHERE user_id = $6',
        [v.headline, v.bio, v.city, v.state, rate, ctx.user.id]
      );
      await client.query('DELETE FROM tech_skills WHERE user_id = $1', [ctx.user.id]);
      for (const s of skillIds) {
        await client.query('INSERT INTO tech_skills (user_id, category_id) VALUES ($1, $2)', [ctx.user.id, s]);
      }
      if (!v.verified && v.headline && v.city && v.state && rate && skillIds.length) {
        const msg = `${v.name} completed their profile and is ready for verification.`;
        const admins = (await client.query("SELECT id FROM users WHERE role = 'admin'")).rows;
        for (const a of admins) {
          const existing = await client.query(
            'SELECT 1 FROM notifications WHERE user_id = $1 AND body = $2 AND "read" = 0 LIMIT 1',
            [a.id, msg]
          );
          if (existing.rows.length === 0) {
            await notify(client, a.id, msg, '/admin/users?filter=pending');
          }
        }
      }
    });
    ctx.redirect('/profile', 'Profile saved.', 'ok');
  }, { roles: ['tech'] });

  // ======================================================= messages + notifications
  app.get('/messages', async (ctx) => {
    const uid = ctx.user.id;
    const rows = (await db.query(
      `SELECT m.work_order_id AS wid, w.title, MAX(m.id) AS last_id,
        SUM(CASE WHEN m.recipient_id = $1 AND m."read" = 0 THEN 1 ELSE 0 END)::int AS unread
       FROM messages m JOIN work_orders w ON w.id = m.work_order_id
       WHERE m.sender_id = $2 OR m.recipient_id = $3
       GROUP BY m.work_order_id, w.title ORDER BY last_id DESC LIMIT 100`,
      [uid, uid, uid]
    )).rows;

    const enriched = [];
    for (const r of rows) {
      const lRes = await db.query(
        'SELECT m.body, m.created_at, m.sender_id, s.name AS sender FROM messages m JOIN users s ON s.id = m.sender_id WHERE m.id = $1 LIMIT 1',
        [r.last_id]
      );
      if (lRes.rows[0]) enriched.push({ ...r, last: lRes.rows[0] });
    }

    ctx.render('Messages', html`
      <div class="page-head"><div><h1>Messages</h1><p>Conversations live on the work order they belong to.</p></div></div>
      ${enriched.length ? html`<section class="card"><ul class="list">${enriched.map((r) => html`<li><span class="person">${avatar(r.last.sender_id)}<span><a href="/work-orders/${r.wid}#messages">${r.title}</a>${r.unread ? html` <span class="pill">${r.unread} new</span>` : ''}<br>
          <span class="muted">${r.last.sender}: ${r.last.body.slice(0, 120)}</span></span></span><span class="muted">${ago(r.last.created_at)}</span></li>`)}</ul></section>` : empty('No messages yet', 'Conversations start from a work order once a technician has bid or been offered the job.')}`);
  }, { roles: ['client', 'tech'] });

  app.get('/notifications', async (ctx) => {
    const rows = (await db.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 100',
      [ctx.user.id]
    )).rows;
    ctx.render('Notifications', html`
      <div class="page-head"><div><h1>Notifications</h1><p>Updates on your work orders, bids and offers.</p></div></div>
      ${rows.length ? html`<section class="card"><ul class="list">${rows.map((n) => html`<li class="${n.read ? '' : 'unread'}">
        <span>${n.link ? html`<a href="${n.link}">${n.body}</a>` : n.body}</span><span class="muted">${ago(n.created_at)}</span></li>`)}</ul></section>`
        : empty('You are all caught up', 'New activity on your work will show up here.')}`);
    await db.query('UPDATE notifications SET "read" = 1 WHERE user_id = $1 AND "read" = 0', [ctx.user.id]);
  });

  // ======================================================= ADMIN
  app.get('/admin', async (ctx) => {
    const sRes = await db.query(`SELECT
      (SELECT COUNT(*)::int FROM users WHERE role = 'client') AS clients,
      (SELECT COUNT(*)::int FROM users WHERE role = 'tech') AS techs,
      (SELECT COUNT(*)::int FROM tech_profiles WHERE verified = 0) AS pending,
      (SELECT COUNT(*)::int FROM work_orders WHERE status = 'open') AS open_wo,
      (SELECT COUNT(*)::int FROM work_orders WHERE status = 'running') AS running_wo,
      (SELECT COUNT(*)::int FROM work_orders WHERE status = 'completed') AS done_wo,
      (SELECT COUNT(*)::int FROM work_orders WHERE status = 'cancelled') AS cancelled_wo`);
    const s = sRes.rows[0] || {};
    const pending = (await db.query(
      `SELECT u.id, u.name, p.headline, p.city, p.state
       FROM users u JOIN tech_profiles p ON p.user_id = u.id
       WHERE p.verified = 0 AND u.status = 'active' ORDER BY u.id DESC LIMIT 10`
    )).rows;
    ctx.render('Overview', html`
      <div class="page-head"><h1>Overview</h1></div>
      <div class="stats">${stat(s.clients, 'Clients', '/admin/users?role=client')}${stat(s.techs, 'Technicians', '/admin/users?role=tech')}
        ${stat(s.pending, 'Awaiting verification', '/admin/users?filter=pending')}${stat(s.open_wo, 'Open work orders', '/admin/work-orders?status=open')}
        ${stat(s.running_wo, 'Running', '/admin/work-orders?status=running')}${stat(s.done_wo, 'Completed', '/admin/work-orders?status=completed')}
        ${stat(s.cancelled_wo, 'Cancelled', '/admin/work-orders?status=cancelled')}</div>
      <div class="grid2 top"><section class="card"><h2>Verification queue</h2>
        ${pending.length ? html`<ul class="list">${pending.map((t) => html`<li><span class="person">${avatar(t.id)}<span><a href="/contractors/${t.id}">${t.name}</a><br><span class="muted">${t.headline || 'No headline'}, ${place(t.city, t.state) || 'no location'}</span></span></span>
          ${act(ctx, `/admin/users/${t.id}/verify`, 'Verify')}</li>`)}</ul>` : html`<p class="muted">Nobody is waiting for verification.</p>`}</section>
        <section class="card"><h2>Add a category</h2><p class="muted">Categories appear on work orders and technician skills.</p><form method="post" action="/admin/categories" class="inline-form">${ctx.csrf()}
          <input name="name" maxlength="80" required placeholder="Category name" aria-label="Category name"><button class="btn btn-sm">Add category</button></form></section></div>`);
  }, { roles: ['admin'] });

  app.post('/admin/categories', async (ctx) => {
    const name = str(ctx.body.name, 80);
    if (name) await db.query('INSERT INTO categories (name) VALUES ($1) ON CONFLICT DO NOTHING', [name]);
    ctx.redirect('/admin', name ? 'Category added.' : 'Enter a category name.', name ? 'ok' : 'error');
  }, { roles: ['admin'] });

  app.get('/admin/users', async (ctx) => {
    const role = ['client', 'tech', 'admin'].includes(ctx.query.role) ? ctx.query.role : null;
    const pending = ctx.query.filter === 'pending';
    const q = str(ctx.query.q, 80);
    const page = pageOf(ctx.query);
    const where = ['1=1'];
    const args = [];
    const push = (val) => { args.push(val); return `$${args.length}`; };
    if (role) where.push(`u.role = ${push(role)}`);
    if (pending) where.push("u.role = 'tech' AND p.verified = 0");
    if (q) {
      const pat = like(q);
      where.push(`(u.name LIKE ${push(pat)} ESCAPE '\\' OR u.email LIKE ${push(pat)} ESCAPE '\\')`);
    }
    const limitPh = push(PAGE + 1);
    const offsetPh = push((page - 1) * PAGE);
    const rows = (await db.query(
      `SELECT u.id, u.role, u.name, CASE WHEN u.imported = 1 THEN COALESCE(NULLIF(p.contact_email,''),'—') ELSE u.email END AS email, u.status, u.created_at, u.imported, p.verified
       FROM users u LEFT JOIN tech_profiles p ON p.user_id = u.id
       WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT ${limitPh} OFFSET ${offsetPh}`,
      args
    )).rows;
    ctx.render('Users', html`
      <div class="page-head"><h1>Users</h1></div>
      <form method="get" class="filters"><input name="q" placeholder="Name or email" aria-label="Search" value="${q}">
        <select name="role" aria-label="Role"><option value="">All roles</option>${['client', 'tech', 'admin'].map((r) => html`<option ${role === r ? 'selected' : ''}>${r}</option>`)}</select>
        <label class="check"><input type="checkbox" name="filter" value="pending" ${pending ? 'checked' : ''}> Awaiting verification</label>
        <button class="btn btn-sm">Filter</button></form>
      <div class="table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Joined</th><th></th></tr></thead>
        <tbody>${rows.slice(0, PAGE).map((u) => html`<tr>
          <td><span class="person">${avatar(u.id)}<span>${u.role === 'tech' ? html`<a href="/contractors/${u.id}">${u.name}</a>` : u.name}<br><span class="muted">${u.email}</span></span></span></td>
          <td>${u.role}${u.role === 'tech' ? html` ${u.verified ? html`<span class="badge b-completed">Verified</span>` : html`<span class="badge">Unverified</span>`}` : ''}</td>
          <td>${u.status === 'active' ? html`<span class="badge b-open">Active</span>` : html`<span class="badge b-cancelled">Suspended</span>`}</td>
          <td>${fmtDate(u.created_at)}</td>
          <td><span class="actions">${u.role === 'tech' ? (u.verified ? act(ctx, `/admin/users/${u.id}/unverify`, 'Unverify', 'btn btn-sm btn-ghost') : act(ctx, `/admin/users/${u.id}/verify`, 'Verify')) : ''}
            ${u.role !== 'admin' ? (u.status === 'active' ? act(ctx, `/admin/users/${u.id}/suspend`, 'Suspend', 'btn btn-sm btn-danger', `Suspend ${u.name}? They will be signed out immediately.`) : act(ctx, `/admin/users/${u.id}/activate`, 'Reactivate', 'btn btn-sm btn-ghost')) : ''}</span></td></tr>`)}</tbody></table></div>
      ${pager(ctx, page, rows.length > PAGE, '/admin/users')}`);
  }, { roles: ['admin'] });

  const adminAction = (action, fn) => app.post(`/admin/users/:id/${action}`, async (ctx) => {
    const uid = id(ctx.params.id);
    const uRes = uid ? await db.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [uid]) : { rows: [] };
    const u = uRes.rows[0] || null;
    if (!u) return ctx.notFound();
    const msg = await fn(u, ctx);
    let to = '/admin/users';
    try { const r = new URL(ctx.req.headers.referer || '', 'http://x'); if (r.pathname.startsWith('/admin')) to = r.pathname + r.search; } catch { /* default */ }
    ctx.redirect(to, msg, 'ok');
  }, { roles: ['admin'] });

  adminAction('verify', async (u) => {
    if (u.role !== 'tech') return 'Only technicians can be verified.';
    await db.query('UPDATE tech_profiles SET verified = 1 WHERE user_id = $1', [u.id]);
    await notify(db, u.id, 'Your profile is verified. You can now bid on work orders.', '/jobs');
    return `${u.name} is verified.`;
  });
  adminAction('unverify', async (u) => {
    if (u.role !== 'tech') return 'Only technicians can be unverified.';
    await db.query('UPDATE tech_profiles SET verified = 0 WHERE user_id = $1', [u.id]);
    return `${u.name} is no longer verified.`;
  });
  adminAction('suspend', async (u) => {
    if (u.role === 'admin') return 'Admins cannot be suspended.';
    await tx(async (client) => {
      await client.query("UPDATE users SET status = 'suspended' WHERE id = $1", [u.id]);
      await client.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    });
    return `${u.name} is suspended.`;
  });
  adminAction('activate', async (u) => {
    await db.query("UPDATE users SET status = 'active' WHERE id = $1", [u.id]);
    return `${u.name} is active again.`;
  });

  app.get('/admin/work-orders', async (ctx) => {
    const status = ['draft', 'open', 'running', 'completed', 'cancelled'].includes(ctx.query.status) ? ctx.query.status : null;
    const q = str(ctx.query.q, 100), city = str(ctx.query.city, 80), state = str(ctx.query.state, 40);
    const client = str(ctx.query.client, 100), tech = str(ctx.query.technician, 100);
    const categoryId = id(ctx.query.category), createdFrom = str(ctx.query.created_from, 10), createdTo = str(ctx.query.created_to, 10);
    const minBudget = num(ctx.query.min_budget, { min: 0, max: 10000000 }), maxBudget = num(ctx.query.max_budget, { min: 0, max: 10000000 });
    const page = pageOf(ctx.query);
    const conds = [], args = [];
    const push = (val) => { args.push(val); return `$${args.length}`; };

    if (status) conds.push(`w.status = ${push(status)}`);
    if (q) {
      const pat = like(q);
      conds.push(`(w.title LIKE ${push(pat)} ESCAPE '\\' OR w.description LIKE ${push(pat)} ESCAPE '\\' OR CAST(w.id AS TEXT) LIKE ${push(pat)} OR c.name LIKE ${push(pat)} OR t.name LIKE ${push(pat)})`);
    }
    if (city) conds.push(`w.city LIKE ${push(like(city))} ESCAPE '\\'`);
    if (state) conds.push(`w.state LIKE ${push(like(state))} ESCAPE '\\'`);
    if (client) {
      const pat = like(client);
      conds.push(`(cl.name LIKE ${push(pat)} ESCAPE '\\' OR cl.company LIKE ${push(pat)} ESCAPE '\\' OR cl.email LIKE ${push(pat)} ESCAPE '\\')`);
    }
    if (tech) conds.push(`t.name LIKE ${push(like(tech))} ESCAPE '\\'`);
    if (categoryId) conds.push(`w.category_id = ${push(categoryId)}`);
    if (createdFrom) conds.push(`(w.created_at)::date >= (${push(createdFrom)})::date`);
    if (createdTo) conds.push(`(w.created_at)::date <= (${push(createdTo)})::date`);
    if (minBudget !== null && minBudget !== undefined) conds.push(`w.rate >= ${push(minBudget)}`);
    if (maxBudget !== null && maxBudget !== undefined) conds.push(`w.rate <= ${push(maxBudget)}`);

    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const cats = await categories(db);
    const totalRes = await db.query(
      `SELECT COUNT(*)::int AS n FROM work_orders w JOIN users cl ON cl.id = w.client_id LEFT JOIN users t ON t.id = w.assigned_tech_id LEFT JOIN categories c ON c.id = w.category_id ${whereSql}`,
      args
    );
    const total = totalRes.rows[0]?.n || 0;

    const pageArgs = [...args, PAGE + 1, (page - 1) * PAGE];
    const rows = (await db.query(
      `SELECT w.id, w.title, w.status, w.city, w.state, w.created_at, w.rate, c.name AS category, cl.name AS client, cl.company AS client_company, t.name AS tech
       FROM work_orders w JOIN users cl ON cl.id = w.client_id LEFT JOIN users t ON t.id = w.assigned_tech_id LEFT JOIN categories c ON c.id = w.category_id
       ${whereSql} ORDER BY w.id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      pageArgs
    )).rows;

    ctx.render('All work orders', html`
      <div class="page-head"><div><h1>All work orders</h1><p>${total.toLocaleString('en-US')} records · Refine results using any combination of filters.</p></div></div>
      <div class="tabs"><a class="${!status ? 'active' : ''}" href="/admin/work-orders">All</a>
        ${['draft', 'open', 'running', 'completed', 'cancelled'].map((s) => html`<a class="${status===s?'active':''}" href="/admin/work-orders?status=${s}">${s}</a>`)}</div>
      <section class="card"><form method="get" action="/admin/work-orders" class="advanced-form">
        <div class="advanced-inner">
          <label class="filter-label">Keywords<input name="q" value="${q}" placeholder="Title, description, WO number, category, names"></label>
          <div class="grid2"><label class="filter-label">Client<input name="client" value="${client}" placeholder="Name, company or email"></label><label class="filter-label">Technician<input name="technician" value="${tech}" placeholder="Assigned technician"></label></div>
          <div class="grid2"><label class="filter-label">City<input name="city" value="${city}" placeholder="City"></label><label class="filter-label">State / region<input name="state" value="${state}" placeholder="State"></label></div>
          <div class="grid2"><label class="filter-label">Category<select name="category"><option value="">All categories</option>${cats.map(c=>html`<option value="${c.id}" ${categoryId===c.id?'selected':''}>${c.name}</option>`)}</select></label><label class="filter-label">Status<select name="status"><option value="">All statuses</option>${['draft','open','running','completed','cancelled'].map(s=>html`<option value="${s}" ${status===s?'selected':''}>${s}</option>`)}</select></label></div>
          <div class="grid2"><label class="filter-label">Created from<input type="date" name="created_from" value="${createdFrom}"></label><label class="filter-label">Created to<input type="date" name="created_to" value="${createdTo}"></label></div>
          <div class="grid2"><label class="filter-label">Minimum rate/budget<input type="number" min="0" step="0.01" name="min_budget" value="${minBudget ?? ''}" placeholder="Min $"></label><label class="filter-label">Maximum rate/budget<input type="number" min="0" step="0.01" name="max_budget" value="${maxBudget ?? ''}" placeholder="Max $"></label></div>
        </div><div class="filter-actions"><a class="btn btn-ghost btn-sm" href="/admin/work-orders">Clear filters</a><button class="btn btn-sm">${icon('search','i-sm')} Search work orders</button></div>
      </form></section>
      <div class="table-wrap"><table><thead><tr><th>Work order</th><th>Status</th><th>Client</th><th>Technician</th><th>Location</th><th>Rate</th><th>Created</th></tr></thead>
        <tbody>${rows.slice(0, PAGE).map((w) => html`<tr><td><a href="/work-orders/${w.id}">${w.title}</a><br><span class="muted">${ticketId(w.id)}${w.category ? ' · '+w.category : ''}</span></td>
          <td>${badge(w.status)}</td><td>${w.client}${w.client_company ? html`<br><span class="muted">${w.client_company}</span>` : ''}</td><td>${w.tech || '—'}</td><td>${place(w.city, w.state)}</td><td>${rateLabel(w.rate)}</td><td>${ago(w.created_at)}</td></tr>`)}</tbody></table></div>
      ${rows.length ? pager(ctx, page, total, '/admin/work-orders') : empty('No matching work orders','Adjust or clear your filters to see more results.')}`);
  }, { roles: ['admin'] });
};