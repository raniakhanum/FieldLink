'use strict';
const {
  html, money, rateLabel, fmtDate, fmtDateTime, ago, ticketId, badge, stars, meta, avatar, icon, ticket, empty, place,
} = require('../lib/view');
const { tx } = require('../lib/db');
const {
  str, id, num, isDate, isTime, notify, US_STATES, categories, techRating, isBlocked, TASK_DONE, TASK_TOTAL, PAGE, pageOf, like,
} = require('../lib/helpers');

const STATUSES = ['open', 'running', 'completed', 'cancelled'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

module.exports = (app, db) => {
  const getWO = async (woId) => {
    const res = await db.query(
      `SELECT w.*, c.name AS category, u.name AS client_name, u.company AS client_company,
              u.email AS client_email, u.phone AS client_phone, t.name AS tech_name
       FROM work_orders w
       LEFT JOIN categories c ON c.id = w.category_id
       JOIN users u ON u.id = w.client_id
       LEFT JOIN users t ON t.id = w.assigned_tech_id
       WHERE w.id = $1 LIMIT 1`,
      [woId]
    );
    return res.rows[0] || null;
  };

  const progress = async (woId) => {
    const res = await db.query(
      'SELECT COALESCE(SUM(done), 0)::int AS done, COUNT(*)::int AS total FROM tasks WHERE work_order_id = $1',
      [woId]
    );
    return res.rows[0] || { done: 0, total: 0 };
  };

  const ownWO = async (ctx) => {
    const n = id(ctx.params.id);
    const w = n ? await getWO(n) : null;
    return w && w.client_id === ctx.user.id ? w : null;
  };

  const act = (ctx, action, label, { cls = 'btn btn-sm', confirm = '', fields = null } = {}) => html`
    <form method="post" action="${action}" class="inline" ${confirm ? html`data-confirm="${confirm}"` : ''}>${ctx.csrf()}
      ${fields ? Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`) : ''}
      <button class="${cls}">${label}</button></form>`;

  // Everything that ends a work order's open life also closes the loose ends attached to it.
  const closeLooseEnds = async (qClient, woId, { keepBid = null } = {}) => {
    await qClient.query("UPDATE offers SET status = 'withdrawn' WHERE work_order_id = $1 AND status = 'pending'", [woId]);
    await qClient.query("UPDATE invitations SET status = 'declined' WHERE work_order_id = $1 AND status = 'pending'", [woId]);
    if (keepBid !== null && keepBid !== undefined) {
      await qClient.query(
        "UPDATE applications SET status = 'rejected' WHERE work_order_id = $1 AND status = 'pending' AND id <> $2",
        [woId, keepBid]
      );
    } else {
      await qClient.query(
        "UPDATE applications SET status = 'rejected' WHERE work_order_id = $1 AND status = 'pending'",
        [woId]
      );
    }
  };

  // ======================================================= client dashboard
  app.get('/client', async (ctx) => {
    const uid = ctx.user.id;
    const counts = { draft: 0, open: 0, running: 0, completed: 0, cancelled: 0 };
    const cRes = await db.query(
      'SELECT status, COUNT(*)::int AS n FROM work_orders WHERE client_id = $1 GROUP BY status',
      [uid]
    );
    for (const r of cRes.rows) counts[r.status] = r.n;
    const total = counts.open + counts.running + counts.completed + counts.cancelled;

    const one = async (sql) => (await db.query(sql, [uid])).rows[0]?.n || 0;
    const reviews = await one('SELECT COUNT(*)::int AS n FROM reviews WHERE client_id = $1');
    const saved = await one('SELECT COUNT(*)::int AS n FROM saved_profiles WHERE client_id = $1');
    const blocked = await one('SELECT COUNT(*)::int AS n FROM blocked_profiles WHERE client_id = $1');
    const accounts = await one('SELECT COUNT(*)::int AS n FROM payment_accounts WHERE client_id = $1');

    const spentRes = await db.query(
      "SELECT COALESCE(SUM(amount), 0)::float AS s, COUNT(*)::int AS n FROM payments WHERE client_id = $1 AND status = 'released'",
      [uid]
    );
    const heldRes = await db.query(
      "SELECT COALESCE(SUM(amount), 0)::float AS s, COUNT(*)::int AS n FROM payments WHERE client_id = $1 AND status = 'held'",
      [uid]
    );
    const spent = spentRes.rows[0] || { s: 0, n: 0 };
    const held = heldRes.rows[0] || { s: 0, n: 0 };

    const pendingOffers = await one("SELECT COUNT(*)::int AS n FROM offers o JOIN work_orders w ON w.id = o.work_order_id WHERE w.client_id = $1 AND o.status = 'pending'");
    const toReview = await one("SELECT COUNT(*)::int AS n FROM applications a JOIN work_orders w ON w.id = a.work_order_id WHERE w.client_id = $1 AND w.status = 'open' AND a.status = 'pending'");
    const changes = await one("SELECT COUNT(*)::int AS n FROM change_requests cr JOIN work_orders w ON w.id = cr.work_order_id WHERE w.client_id = $1 AND cr.status = 'pending' AND cr.requested_by <> w.client_id");

    const open = (await db.query(
      `SELECT w.id, w.title, w.published_at, w.created_at,
        (SELECT COUNT(*)::int FROM applications a WHERE a.work_order_id = w.id AND a.status = 'pending') AS bids
       FROM work_orders w WHERE w.client_id = $1 AND w.status = 'open' ORDER BY w.id DESC LIMIT 5`,
      [uid]
    )).rows;

    const running = (await db.query(
      `SELECT w.id, w.title, w.assigned_at, t.id AS tech_id, t.name AS tech_name, ${TASK_DONE} AS done, ${TASK_TOTAL} AS total,
        (SELECT COUNT(*)::int FROM reviews WHERE tech_id = t.id) AS nrev
       FROM work_orders w JOIN users t ON t.id = w.assigned_tech_id
       WHERE w.client_id = $1 AND w.status = 'running' ORDER BY w.id DESC LIMIT 5`,
      [uid]
    )).rows;

    const stat = (n, label, href) => html`<a class="stat" href="${href}"><b>${n}</b><span>${label}</span></a>`;
    ctx.render('Dashboard', html`
      <div class="page-head"><h1>Dashboard</h1><a class="btn" href="/work-orders/new">${icon('plus')}New work order</a></div>
      ${toReview || changes ? html`<div class="flash flash-info">${[
        toReview ? html`<a href="/work-orders?status=open">${toReview} bid${toReview === 1 ? '' : 's'} waiting for your decision</a>` : '',
        toReview && changes ? ' and ' : '',
        changes ? html`<a href="/changes?kind=schedule">${changes} change request${changes === 1 ? '' : 's'} to answer</a>` : '',
      ]}.</div>` : ''}
      <div class="stats s4">
        ${stat(total, 'Total work orders', '/work-orders')}
        ${stat(counts.open, 'Open work orders', '/work-orders?status=open')}
        ${stat(counts.running, 'Running work orders', '/work-orders?status=running')}
        ${stat(counts.completed, 'Completed work orders', '/work-orders?status=completed')}
        ${stat(counts.cancelled, 'Cancelled work orders', '/work-orders?status=cancelled')}
        ${stat(reviews, 'Reviews', '/reviews')}
        ${stat(saved, 'Saved profiles', '/saved')}
        ${stat(blocked, 'Blocked profiles', '/blocked')}
        ${stat(accounts, 'Payment accounts', '/payments')}
        ${stat(pendingOffers, 'Pending offers', '/offers')}
        ${stat(money(spent.s), `Spent via ${spent.n} work order${spent.n === 1 ? '' : 's'}`, '/payments')}
        ${stat(money(held.s), `Escrow balance via ${held.n} work order${held.n === 1 ? '' : 's'}`, '/payments')}
      </div>
      <div class="grid2 top">
        <section class="card flush">
          <div class="card-head pad"><h2>${counts.open} open work orders <span class="muted">Showing latest 5</span></h2><a class="btn btn-sm btn-ghost" href="/work-orders?status=open">View all</a></div>
          ${open.length ? html`<table class="plain"><thead><tr><th>Work order</th><th class="r">Applications/Bids</th></tr></thead><tbody>${open.map((w) => html`<tr>
            <td><a href="/work-orders/${w.id}">${w.title}</a><br><span class="muted">Published ${ago(w.published_at || w.created_at)}</span></td>
            <td class="r"><b>${w.bids}</b> <span class="muted">${w.bids === 1 ? 'bid' : 'bids'}</span></td></tr>`)}</tbody></table>`
            : html`<p class="muted pad">Nothing is open right now.</p>`}
        </section>
        <section class="card flush">
          <div class="card-head pad"><h2>${counts.running} running assignments <span class="muted">Showing latest 5</span></h2><a class="btn btn-sm btn-ghost" href="/assignments?status=running">View all</a></div>
          ${running.length ? html`<table class="plain"><thead><tr><th>Assignment</th><th>Contractor</th><th class="r">Tasks</th></tr></thead><tbody>${running.map((w) => html`<tr>
            <td><a href="/work-orders/${w.id}">${w.title}</a><br><span class="muted">Assigned ${ago(w.assigned_at)}</span></td>
            <td><span class="person">${avatar(w.tech_id)}<span><a href="/contractors/${w.tech_id}" data-quick>${w.tech_name}</a><br><span class="muted">${w.nrev} review${w.nrev === 1 ? '' : 's'}</span></span></span></td>
            <td class="r"><b>${w.done}/${w.total}</b><br><span class="muted">Completed</span></td></tr>`)}</tbody></table>`
            : html`<p class="muted pad">No technician is on a job at the moment.</p>`}
        </section>
      </div>`);
  }, { roles: ['client'] });

  // ======================================================= lists
  const listPage = async (ctx, { where, args = [] }) => {
    const q = str(ctx.query.q, 80);
    const page = pageOf(ctx.query);
    const conds = [...where];
    const a = [...args];
    const push = (val) => { a.push(val); return `$${a.length}`; };
    if (q) {
      const pat = like(q);
      conds.push(`(w.title LIKE ${push(pat)} ESCAPE '\\' OR w.city LIKE ${push(pat)} ESCAPE '\\')`);
    }
    const limitPh = push(PAGE + 1);
    const offsetPh = push((page - 1) * PAGE);
    const rows = (await db.query(
      `SELECT w.id, w.title, w.status, w.city, w.state, w.rate, w.rate_type, w.start_date, c.name AS category, t.name AS tech_name,
        (SELECT COUNT(*)::int FROM applications ap WHERE ap.work_order_id = w.id AND ap.status = 'pending') AS bids
       FROM work_orders w LEFT JOIN categories c ON c.id = w.category_id LEFT JOIN users t ON t.id = w.assigned_tech_id
       WHERE ${conds.join(' AND ')} ORDER BY w.id DESC LIMIT ${limitPh} OFFSET ${offsetPh}`,
      a
    )).rows;
    return { rows, page, more: rows.length > PAGE, q };
  };

  app.get('/work-orders', async (ctx) => {
    const status = STATUSES.includes(ctx.query.status) ? ctx.query.status : null;
    const { rows, page, more, q } = await listPage(ctx, {
      where: ['w.client_id = $1', status ? 'w.status = $2' : "w.status <> 'draft'"],
      args: status ? [ctx.user.id, status] : [ctx.user.id],
    });
    ctx.render('Work orders', html`
      <div class="page-head"><h1>Work orders</h1><a class="btn" href="/work-orders/new">${icon('plus')}New work order</a></div>
      <div class="tabs"><a class="${!status ? 'active' : ''}" href="/work-orders">All</a>
        ${STATUSES.map((s) => html`<a class="${status === s ? 'active' : ''}" href="/work-orders?status=${s}">${s}</a>`)}</div>
      ${q ? html`<p class="muted">Results for "${q}"</p>` : ''}
      ${rows.length ? html`<div class="tickets">${rows.slice(0, PAGE).map((w) => ticket(w, {
        foot: w.status === 'open' ? `${w.bids} bid${w.bids === 1 ? '' : 's'}` : w.tech_name || '',
      }))}</div>` : empty('No work orders here', status ? `You have no ${status} work orders.` : 'Publish your first work order to start receiving bids.', html`<a class="btn btn-sm" href="/work-orders/new">New work order</a>`)}
      ${pager(ctx, page, more, '/work-orders')}`);
  }, { roles: ['client'] });

  function pager(ctx, page, hasMore, base) {
    const qs = (p) => { const u = new URLSearchParams(ctx.query); u.set('page', p); return `${base}?${u}`; };
    if (page === 1 && !hasMore) return '';
    return html`<div class="pager">${page > 1 ? html`<a href="${qs(page - 1)}">Newer</a>` : ''}${hasMore ? html`<a href="${qs(page + 1)}">Older</a>` : ''}</div>`;
  }

  app.get('/drafts', async (ctx) => {
    const { rows, page, more } = await listPage(ctx, { where: ['w.client_id = $1', "w.status = 'draft'"], args: [ctx.user.id] });
    ctx.render('Drafts', html`
      <div class="page-head"><div><h1>Drafts</h1><p>Work orders you started but haven't published.</p></div><a class="btn" href="/work-orders/new">${icon('plus')}New work order</a></div>
      ${rows.length ? html`<div class="tickets">${rows.slice(0, PAGE).map((w) => ticket(w, { foot: html`<span class="muted">Edit or publish</span>` }))}</div>`
        : empty('No drafts', 'Choose "Save as draft" when creating a work order to finish it later.')}
      ${pager(ctx, page, more, '/drafts')}`);
  }, { roles: ['client'] });

  // ======================================================= create / edit form
  function woForm(ctx, v = {}, cats = [], error = null, action = '/work-orders', isEdit = false) {
    const type = v.rate_type === 'fixed' ? 'fixed' : 'hourly';
    return html`
      <div class="page-head"><h1>${isEdit ? 'Edit work order' : 'New work order'}</h1></div>
      ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
      <form method="post" action="${action}" class="card form-card stack">
        ${ctx.csrf()}
        <label>Title <input name="title" required maxlength="150" value="${v.title || ''}" placeholder="Network printer setup, Boston MA"></label>
        <div class="cols">
          <label>Category
            <select name="category_id" required>
              <option value="">Choose a category</option>
              ${cats.map((c) => html`<option value="${c.id}" ${String(v.category_id) === String(c.id) ? 'selected' : ''}>${c.name}</option>`)}
            </select>
          </label>
          <label>Expected duration <span class="hint">Optional</span><input name="duration" maxlength="60" value="${v.duration || ''}" placeholder="2 hours, 1 month"></label>
        </div>
        <label>Scope of work <textarea name="description" rows="6" required maxlength="5000">${v.description || ''}</textarea></label>
        <div class="cols">
          <label>City <input name="city" required maxlength="80" value="${v.city || ''}"></label>
          <label>State
            <select name="state" required><option value="">Choose</option>${US_STATES.map((s) => html`<option ${v.state === s ? 'selected' : ''}>${s}</option>`)}</select>
          </label>
        </div>
        <div class="cols">
          <label>Pay type
            <span class="seg">
              <label><input type="radio" name="rate_type" value="hourly" ${type === 'hourly' ? 'checked' : ''}> Hourly</label>
              <label><input type="radio" name="rate_type" value="fixed" ${type === 'fixed' ? 'checked' : ''}> Fixed price</label>
            </span>
          </label>
          <label>Rate in USD <span class="hint">Leave blank to accept proposals</span><input name="rate" type="number" min="0" max="100000" step="0.01" value="${v.rate ?? ''}"></label>
        </div>
        <label>Total budget in USD <span class="hint">Optional. Held in escrow when you assign a technician. Fixed-price jobs use the rate if left blank.</span>
          <input name="budget" type="number" min="0" max="1000000" step="0.01" value="${v.budget ?? ''}"></label>
        <div class="cols">
          <label>Start date <input name="start_date" type="date" value="${v.start_date || ''}"></label>
          <label>Start time <input name="start_time" type="time" value="${v.start_time || ''}"></label>
        </div>
        ${isEdit ? '' : html`<label>Task checklist <span class="hint">One task per line. Technicians tick these off.</span>
          <textarea name="tasks" rows="4" maxlength="2000" placeholder="Arrive on site&#10;Install the device&#10;Test and hand over">${v.tasks || ''}</textarea></label>`}
        <div class="actions">
          ${isEdit ? html`<button class="btn" name="intent" value="save">Save changes</button>`
            : html`<button class="btn" name="intent" value="publish">Publish</button>
                   <button class="btn btn-ghost" name="intent" value="draft">Save as draft</button>
                   <button class="btn btn-ghost" name="intent" value="template">Save as template</button>`}
        </div>
      </form>`;
  }

  async function readWO(b) {
    const v = {
      title: str(b.title, 150), description: str(b.description, 5000), category_id: id(b.category_id),
      city: str(b.city, 80), state: str(b.state, 2).toUpperCase(), start_date: str(b.start_date, 10), start_time: str(b.start_time, 5),
      duration: str(b.duration, 60), rate_type: b.rate_type === 'fixed' ? 'fixed' : 'hourly', rate: b.rate, tasks: str(b.tasks, 2000),
    };
    const rate = num(b.rate, { min: 0, max: 100000 });
    const budget = num(b.budget, { min: 0, max: 1000000 });
    const catExists = v.category_id
      ? (await db.query('SELECT 1 FROM categories WHERE id = $1 LIMIT 1', [v.category_id])).rows.length > 0
      : false;
    let error = null;
    if (!v.title) error = 'Enter a title.';
    else if (!v.category_id || !catExists) error = 'Choose a category.';
    else if (!v.description) error = 'Describe the work to be done.';
    else if (!v.city || !US_STATES.includes(v.state)) error = 'Enter the city and choose the state.';
    else if (rate === undefined) error = 'Enter the rate as a number between 0 and 100,000.';
    else if (budget === undefined) error = 'Enter the budget as a number.';
    else if (v.start_date && !isDate(v.start_date)) error = 'Enter a valid start date.';
    else if (v.start_time && !isTime(v.start_time)) error = 'Enter a valid start time.';
    v.rateNum = rate; v.budgetNum = budget;
    return { v, error };
  }

  app.get('/work-orders/new', async (ctx) => {
    let v = {};
    const tid = id(ctx.query.template);
    if (tid) {
      const tRes = await db.query(
        'SELECT data FROM templates WHERE id = $1 AND client_id = $2 LIMIT 1',
        [tid, ctx.user.id]
      );
      const t = tRes.rows[0];
      if (t) { try { v = typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}); } catch { v = {}; } }
    }
    const cats = await categories(db);
    ctx.render('New work order', woForm(ctx, v, cats));
  }, { roles: ['client'] });

  const templateData = (v) => JSON.stringify({
    title: v.title, category_id: v.category_id, description: v.description, city: v.city, state: v.state,
    rate: v.rateNum ?? v.rate ?? null, budget: v.budgetNum ?? v.budget ?? null, rate_type: v.rate_type, duration: v.duration, start_time: v.start_time, tasks: v.tasks || '',
  });

  const saveTemplate = async (clientId, v) => {
    const cntRes = await db.query('SELECT COUNT(*)::int AS n FROM templates WHERE client_id = $1', [clientId]);
    if ((cntRes.rows[0]?.n || 0) >= 50) return false;
    await db.query(
      'INSERT INTO templates (client_id, name, data) VALUES ($1, $2, $3)',
      [clientId, v.title, templateData(v)]
    );
    return true;
  };

  app.post('/work-orders', async (ctx) => {
    const { v, error } = await readWO(ctx.body);
    if (error) {
      const cats = await categories(db);
      return ctx.render('New work order', woForm(ctx, v, cats, error), 400);
    }
    if (ctx.body.intent === 'template') {
      const saved = await saveTemplate(ctx.user.id, v);
      return ctx.redirect('/templates', saved ? 'Template saved. Start a new work order from it any time.' : 'You can keep up to 50 templates. Delete one first.', saved ? 'ok' : 'error');
    }
    const publish = ctx.body.intent === 'publish';
    const woId = await tx(async (client) => {
      const r = await client.query(
        `INSERT INTO work_orders (client_id, title, description, category_id, city, state, rate, rate_type, duration, budget, start_date, start_time, status, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          ctx.user.id, v.title, v.description, v.category_id, v.city, v.state,
          v.rateNum, v.rate_type, v.duration, v.budgetNum,
          v.start_date || null, v.start_time, publish ? 'open' : 'draft',
          publish ? new Date().toISOString() : null,
        ]
      );
      const wid = Number(r.rows[0].id);
      const lines = v.tasks.split('\n').map((l) => l.trim().slice(0, 200)).filter(Boolean).slice(0, 20);
      for (const line of lines) {
        await client.query('INSERT INTO tasks (work_order_id, title) VALUES ($1, $2)', [wid, line]);
      }
      return wid;
    });
    ctx.redirect(`/work-orders/${woId}`, publish ? 'Published. Technicians can now bid.' : 'Saved as a draft.', 'ok');
  }, { roles: ['client'] });

  app.get('/work-orders/:id/edit', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (!['draft', 'open'].includes(w.status)) return ctx.redirect(`/work-orders/${w.id}`, 'Only draft or open work orders can be edited.', 'error');
    const cats = await categories(db);
    ctx.render('Edit work order', woForm(ctx, w, cats, null, `/work-orders/${w.id}/edit`, true));
  }, { roles: ['client'] });

  app.post('/work-orders/:id/edit', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (!['draft', 'open'].includes(w.status)) return ctx.redirect(`/work-orders/${w.id}`, 'Only draft or open work orders can be edited.', 'error');
    const { v, error } = await readWO(ctx.body);
    if (error) {
      const cats = await categories(db);
      return ctx.render('Edit work order', woForm(ctx, { ...v, id: w.id }, cats, error, `/work-orders/${w.id}/edit`, true), 400);
    }
    await db.query(
      `UPDATE work_orders
       SET title = $1, description = $2, category_id = $3, city = $4, state = $5, rate = $6, rate_type = $7, duration = $8, budget = $9, start_date = $10, start_time = $11
       WHERE id = $12`,
      [v.title, v.description, v.category_id, v.city, v.state, v.rateNum, v.rate_type, v.duration, v.budgetNum, v.start_date || null, v.start_time, w.id]
    );
    ctx.redirect(`/work-orders/${w.id}`, 'Changes saved.', 'ok');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/publish', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (w.status !== 'draft') return ctx.redirect(`/work-orders/${w.id}`, 'Only drafts can be published.', 'error');
    await db.query("UPDATE work_orders SET status = 'open', published_at = $1 WHERE id = $2", [new Date().toISOString(), w.id]);
    ctx.redirect(`/work-orders/${w.id}`, 'Published. Technicians can now bid.', 'ok');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/delete', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (w.status !== 'draft') return ctx.redirect(`/work-orders/${w.id}`, 'Only drafts can be deleted. Cancel the work order instead.', 'error');
    await db.query('DELETE FROM work_orders WHERE id = $1', [w.id]);
    ctx.redirect('/drafts', 'Draft deleted.', 'ok');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/save-template', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    const tRes = await db.query('SELECT title FROM tasks WHERE work_order_id = $1 ORDER BY id', [w.id]);
    const tasks = tRes.rows.map((t) => t.title).join('\n');
    const ok = await saveTemplate(ctx.user.id, { ...w, rateNum: w.rate, tasks });
    ctx.redirect('/templates', ok ? 'Template saved.' : 'You can keep up to 50 templates. Delete one first.', ok ? 'ok' : 'error');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/cancel', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (!['draft', 'open', 'running'].includes(w.status)) return ctx.redirect(`/work-orders/${w.id}`, 'This work order can no longer be cancelled.', 'error');
    await tx(async (client) => {
      await client.query("UPDATE work_orders SET status = 'cancelled' WHERE id = $1", [w.id]);
      const affected = (await client.query(
        "SELECT tech_id FROM applications WHERE work_order_id = $1 AND status IN ('pending', 'accepted')",
        [w.id]
      )).rows;
      await closeLooseEnds(client, w.id);
      await client.query("UPDATE applications SET status = 'rejected' WHERE work_order_id = $1 AND status = 'accepted'", [w.id]);
      await client.query("UPDATE change_requests SET status = 'cancelled', resolved_at = NOW() WHERE work_order_id = $1 AND status = 'pending'", [w.id]);
      await client.query("UPDATE payments SET status = 'refunded', updated_at = NOW() WHERE work_order_id = $1 AND status = 'held'", [w.id]);
      for (const a of affected) {
        await notify(client, a.tech_id, `"${w.title}" was cancelled by the client.`, `/work-orders/${w.id}`);
      }
    });
    ctx.redirect(`/work-orders/${w.id}`, 'Work order cancelled.', 'ok');
  }, { roles: ['client'] });

  // ======================================================= assigning
  const assign = async (qClient, w, techId, rate, { bidId = null } = {}) => {
    await qClient.query(
      "UPDATE work_orders SET status = 'running', assigned_tech_id = $1, assigned_at = $2, rate = COALESCE($3, rate) WHERE id = $4",
      [techId, new Date().toISOString(), rate, w.id]
    );
    const others = (await qClient.query(
      "SELECT tech_id FROM applications WHERE work_order_id = $1 AND status = 'pending' AND tech_id <> $2",
      [w.id, techId]
    )).rows;
    await closeLooseEnds(qClient, w.id, { keepBid: bidId });
    await qClient.query(
      "UPDATE applications SET status = 'accepted' WHERE work_order_id = $1 AND tech_id = $2",
      [w.id, techId]
    );
    for (const o of others) {
      await notify(qClient, o.tech_id, `"${w.title}" went to another technician.`, `/work-orders/${w.id}`);
    }
    // Record the escrow hold (bookkeeping only).
    const curRes = await qClient.query('SELECT rate, rate_type, budget FROM work_orders WHERE id = $1 LIMIT 1', [w.id]);
    const cur = curRes.rows[0] || {};
    const amount = cur.budget ?? (cur.rate_type === 'fixed' ? cur.rate : null);
    if (amount && amount > 0) {
      await qClient.query(
        "INSERT INTO payments (work_order_id, client_id, tech_id, amount, status) VALUES ($1, $2, $3, $4, 'held') ON CONFLICT DO NOTHING",
        [w.id, w.client_id, techId, amount]
      );
    }
  };
  app.assign = async (w, techId, rate, opts = {}, qClient = null) => {
    if (qClient) return assign(qClient, w, techId, rate, opts);
    return tx((client) => assign(client, w, techId, rate, opts));
  };

  app.post('/work-orders/:id/accept/:appId', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (w.status !== 'open') return ctx.redirect(`/work-orders/${w.id}`, 'This work order is not open for assignment.', 'error');
    const aRes = await db.query(
      `SELECT a.*, p.verified, u.status AS ustatus
       FROM applications a
       JOIN users u ON u.id = a.tech_id
       LEFT JOIN tech_profiles p ON p.user_id = a.tech_id
       WHERE a.id = $1 AND a.work_order_id = $2 LIMIT 1`,
      [id(ctx.params.appId) || 0, w.id]
    );
    const a = aRes.rows[0] || null;
    if (!a || a.status !== 'pending') return ctx.redirect(`/work-orders/${w.id}`, 'That bid is no longer available.', 'error');
    if (!a.verified || a.ustatus !== 'active') return ctx.redirect(`/work-orders/${w.id}`, 'This technician is not currently verified.', 'error');
    await tx(async (client) => {
      await assign(client, w, a.tech_id, a.proposed_rate, { bidId: a.id });
      await notify(client, a.tech_id, `You were assigned to "${w.title}".`, `/work-orders/${w.id}`);
    });
    ctx.redirect(`/work-orders/${w.id}`, 'Technician assigned. Their contact details are now visible.', 'ok');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/reject/:appId', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    const aRes = await db.query(
      "SELECT * FROM applications WHERE id = $1 AND work_order_id = $2 AND status = 'pending' LIMIT 1",
      [id(ctx.params.appId) || 0, w.id]
    );
    const a = aRes.rows[0] || null;
    if (!a) return ctx.redirect(`/work-orders/${w.id}`, 'That bid is no longer available.', 'error');
    await db.query("UPDATE applications SET status = 'rejected' WHERE id = $1", [a.id]);
    await notify(db, a.tech_id, `Your bid on "${w.title}" was not selected.`, `/work-orders/${w.id}`);
    ctx.redirect(`/work-orders/${w.id}`, 'Bid declined.', 'ok');
  }, { roles: ['client'] });

  // ======================================================= tasks
  const locked = (w) => ['completed', 'cancelled'].includes(w.status);

  app.post('/work-orders/:id/tasks', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (locked(w)) return ctx.redirect(`/work-orders/${w.id}`, 'Tasks are locked on closed work orders.', 'error');
    const title = str(ctx.body.title, 200);
    if (title) {
      const cntRes = await db.query('SELECT COUNT(*)::int AS n FROM tasks WHERE work_order_id = $1', [w.id]);
      if ((cntRes.rows[0]?.n || 0) >= 30) return ctx.redirect(`/work-orders/${w.id}`, 'A work order can have up to 30 tasks.', 'error');
      await db.query('INSERT INTO tasks (work_order_id, title) VALUES ($1, $2)', [w.id, title]);
    }
    ctx.redirect(`/work-orders/${w.id}#tasks`);
  }, { roles: ['client'] });

  app.post('/work-orders/:id/tasks/:tid/delete', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (locked(w)) return ctx.redirect(`/work-orders/${w.id}`, 'Tasks are locked on closed work orders.', 'error');
    await db.query('DELETE FROM tasks WHERE id = $1 AND work_order_id = $2', [id(ctx.params.tid) || 0, w.id]);
    ctx.redirect(`/work-orders/${w.id}#tasks`);
  }, { roles: ['client'] });

  app.post('/work-orders/:id/tasks/:tid/toggle', async (ctx) => {
    const n = id(ctx.params.id);
    const w = n ? await getWO(n) : null;
    if (!w) return ctx.notFound();
    const isClient = ctx.user.role === 'client' && w.client_id === ctx.user.id;
    const isTech = ctx.user.role === 'tech' && w.assigned_tech_id === ctx.user.id;
    if (!isClient && !isTech) return ctx.forbidden();
    if (w.status !== 'running') return ctx.redirect(`/work-orders/${w.id}`, 'Tasks can only be changed while the work order is running.', 'error');
    await db.query('UPDATE tasks SET done = 1 - done WHERE id = $1 AND work_order_id = $2', [id(ctx.params.tid) || 0, w.id]);
    ctx.redirect(`/work-orders/${w.id}#tasks`);
  }, { roles: ['client', 'tech'] });

  // ======================================================= complete + review
  app.post('/work-orders/:id/complete', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (w.status !== 'running') return ctx.redirect(`/work-orders/${w.id}`, 'Only running work orders can be completed.', 'error');
    const p = await progress(w.id);
    if (p.done < p.total) return ctx.redirect(`/work-orders/${w.id}#tasks`, `${p.total - p.done} task${p.total - p.done === 1 ? ' is' : 's are'} still open. Finish or remove them first.`, 'error');
    await tx(async (client) => {
      await client.query("UPDATE work_orders SET status = 'completed', completed_at = $1 WHERE id = $2", [new Date().toISOString(), w.id]);
      await client.query("UPDATE change_requests SET status = 'cancelled', resolved_at = NOW() WHERE work_order_id = $1 AND status = 'pending'", [w.id]);
      const payRes = await client.query("SELECT amount FROM payments WHERE work_order_id = $1 AND status = 'held' LIMIT 1", [w.id]);
      const pay = payRes.rows[0] || null;
      if (pay) await client.query("UPDATE payments SET status = 'released', updated_at = NOW() WHERE work_order_id = $1", [w.id]);
      await notify(client, w.assigned_tech_id, `"${w.title}" was marked complete.${pay ? ' Payment of ' + money(pay.amount) + ' was released.' : ''}`, `/work-orders/${w.id}`);
    });
    ctx.redirect(`/work-orders/${w.id}`, 'Completed. Leave a review for the technician.', 'ok');
  }, { roles: ['client'] });

  app.post('/work-orders/:id/review', async (ctx) => {
    const w = await ownWO(ctx);
    if (!w) return ctx.notFound();
    if (w.status !== 'completed' || !w.assigned_tech_id) return ctx.redirect(`/work-orders/${w.id}`, 'You can review once the work is completed.', 'error');
    const rating = Number(ctx.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return ctx.redirect(`/work-orders/${w.id}`, 'Choose a rating from 1 to 5.', 'error');
    try {
      await db.query(
        'INSERT INTO reviews (work_order_id, client_id, tech_id, rating, comment) VALUES ($1, $2, $3, $4, $5)',
        [w.id, ctx.user.id, w.assigned_tech_id, rating, str(ctx.body.comment, 1000)]
      );
    } catch {
      return ctx.redirect(`/work-orders/${w.id}`, 'You already reviewed this work order.', 'error');
    }
    await notify(db, w.assigned_tech_id, `You received a ${rating}-star review on "${w.title}".`, `/work-orders/${w.id}`);
    ctx.redirect(`/work-orders/${w.id}`, 'Review submitted.', 'ok');
  }, { roles: ['client'] });

  // ======================================================= technician: bid / withdraw
  app.post('/work-orders/:id/apply', async (ctx) => {
    const n = id(ctx.params.id);
    const w = n ? await getWO(n) : null;
    if (!w || w.status !== 'open' || (await isBlocked(db, w.client_id, ctx.user.id))) return ctx.notFound();
    const pRes = await db.query('SELECT verified FROM tech_profiles WHERE user_id = $1 LIMIT 1', [ctx.user.id]);
    const p = pRes.rows[0];
    if (!p || !p.verified) return ctx.redirect(`/work-orders/${w.id}`, 'An admin must verify your profile before you can bid.', 'error');
    const rate = num(ctx.body.proposed_rate, { min: 0, max: 100000 });
    if (rate === undefined) return ctx.redirect(`/work-orders/${w.id}`, 'Enter your rate as a number.', 'error');
    const exRes = await db.query(
      'SELECT * FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1',
      [w.id, ctx.user.id]
    );
    const existing = exRes.rows[0] || null;
    if (existing && existing.status !== 'withdrawn') return ctx.redirect(`/work-orders/${w.id}`, 'You have already bid on this work order.', 'error');
    await tx(async (client) => {
      if (existing) {
        await client.query(
          "UPDATE applications SET status = 'pending', proposed_rate = $1, message = $2, created_at = NOW() WHERE id = $3",
          [rate, str(ctx.body.message, 1000), existing.id]
        );
      } else {
        await client.query(
          'INSERT INTO applications (work_order_id, tech_id, proposed_rate, message) VALUES ($1, $2, $3, $4)',
          [w.id, ctx.user.id, rate, str(ctx.body.message, 1000)]
        );
      }
      await client.query(
        "UPDATE invitations SET status = 'accepted' WHERE work_order_id = $1 AND tech_id = $2 AND status = 'pending'",
        [w.id, ctx.user.id]
      );
      await notify(client, w.client_id, `${ctx.user.name} bid on "${w.title}".`, `/work-orders/${w.id}`);
    });
    ctx.redirect(`/work-orders/${w.id}`, 'Bid submitted.', 'ok');
  }, { roles: ['tech'] });

  app.post('/work-orders/:id/withdraw', async (ctx) => {
    const n = id(ctx.params.id);
    const aRes = n ? await db.query(
      "SELECT * FROM applications WHERE work_order_id = $1 AND tech_id = $2 AND status = 'pending' LIMIT 1",
      [n, ctx.user.id]
    ) : { rows: [] };
    const a = aRes.rows[0] || null;
    if (!a) return ctx.redirect('/applications', 'There is no pending bid to withdraw.', 'error');
    await db.query("UPDATE applications SET status = 'withdrawn' WHERE id = $1", [a.id]);
    ctx.redirect(`/work-orders/${n}`, 'Bid withdrawn.', 'ok');
  }, { roles: ['tech'] });

  // ======================================================= messages on a work order
  app.post('/work-orders/:id/message', async (ctx) => {
    const n = id(ctx.params.id);
    const w = n ? await getWO(n) : null;
    if (!w) return ctx.notFound();
    const body = str(ctx.body.body, 2000);
    if (!body) return ctx.redirect(`/work-orders/${w.id}#messages`, 'Write a message first.', 'error');
    const talking = "status IN ('pending','accepted')";
    let recipient = null;
    if (ctx.user.role === 'client' && w.client_id === ctx.user.id) {
      const to = id(ctx.body.to);
      if (to) {
        const c1 = await db.query(`SELECT 1 FROM applications WHERE work_order_id = $1 AND tech_id = $2 AND ${talking} LIMIT 1`, [w.id, to]);
        const c2 = await db.query('SELECT 1 FROM work_orders WHERE id = $1 AND assigned_tech_id = $2 LIMIT 1', [w.id, to]);
        const c3 = await db.query("SELECT 1 FROM offers WHERE work_order_id = $1 AND tech_id = $2 AND status = 'pending' LIMIT 1", [w.id, to]);
        if (c1.rows.length || c2.rows.length || c3.rows.length) recipient = to;
      }
    } else if (ctx.user.role === 'tech') {
      const c1 = await db.query(`SELECT 1 FROM applications WHERE work_order_id = $1 AND tech_id = $2 AND ${talking} LIMIT 1`, [w.id, ctx.user.id]);
      const c3 = await db.query("SELECT 1 FROM offers WHERE work_order_id = $1 AND tech_id = $2 AND status = 'pending' LIMIT 1", [w.id, ctx.user.id]);
      if (c1.rows.length || w.assigned_tech_id === ctx.user.id || c3.rows.length) recipient = w.client_id;
    }
    if (!recipient) return ctx.forbidden();
    await db.query(
      'INSERT INTO messages (work_order_id, sender_id, recipient_id, body) VALUES ($1, $2, $3, $4)',
      [w.id, ctx.user.id, recipient, body]
    );
    ctx.redirect(`/work-orders/${w.id}#messages`);
  }, { roles: ['client', 'tech'] });

  // ======================================================= detail page (role aware)
  app.get('/work-orders/:id', async (ctx) => {
    const n = id(ctx.params.id);
    const w = n ? await getWO(n) : null;
    if (!w) return ctx.notFound();
    const u = ctx.user;
    const isOwner = u.role === 'client' && w.client_id === u.id;
    const isAdmin = u.role === 'admin';
    const isAssigned = u.role === 'tech' && w.assigned_tech_id === u.id;
    const myApp = u.role === 'tech'
      ? (await db.query('SELECT * FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [w.id, u.id])).rows[0] || null
      : null;
    const myOffer = u.role === 'tech'
      ? (await db.query('SELECT * FROM offers WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [w.id, u.id])).rows[0] || null
      : null;
    const myInvite = u.role === 'tech'
      ? (await db.query('SELECT * FROM invitations WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [w.id, u.id])).rows[0] || null
      : null;
    const involved = isAssigned || myApp || myOffer || myInvite;
    if (u.role === 'tech' && (await isBlocked(db, w.client_id, u.id)) && !isAssigned) return ctx.notFound();
    if (!isOwner && !isAdmin && !(u.role === 'tech' && (w.status === 'open' || involved))) return ctx.notFound();
    if (w.status === 'draft' && !isOwner && !isAdmin) return ctx.notFound();
    if (u.role === 'client' && !isOwner) return ctx.notFound();

    const tasks = (await db.query('SELECT * FROM tasks WHERE work_order_id = $1 ORDER BY id', [w.id])).rows;
    const prog = await progress(w.id);
    const apps = (isOwner || isAdmin)
      ? (await db.query(
          `SELECT a.*, u.name, p.headline, p.hourly_rate, p.city, p.state, p.verified,
            (SELECT COALESCE(AVG(rating), 0)::float FROM reviews WHERE tech_id = a.tech_id) AS avg,
            (SELECT COUNT(*)::int FROM reviews WHERE tech_id = a.tech_id) AS nrev
           FROM applications a JOIN users u ON u.id = a.tech_id LEFT JOIN tech_profiles p ON p.user_id = a.tech_id
           WHERE a.work_order_id = $1 AND a.status <> 'withdrawn' ORDER BY (a.status = 'accepted') DESC, a.id`,
          [w.id]
        )).rows
      : [];
    const outreach = isOwner
      ? (await db.query(
          `SELECT * FROM (
            SELECT 'Invitation' AS kind, i.id AS id, i.status AS status, i.created_at AS created_at, u.id AS tech_id, u.name AS name, NULL::numeric AS rate
              FROM invitations i JOIN users u ON u.id = i.tech_id WHERE i.work_order_id = $1
            UNION ALL
            SELECT 'Offer', o.id, o.status, o.created_at, u.id, u.name, o.rate
              FROM offers o JOIN users u ON u.id = o.tech_id WHERE o.work_order_id = $2
          ) sub ORDER BY created_at DESC`,
          [w.id, w.id]
        )).rows
      : [];
    const review = (await db.query('SELECT * FROM reviews WHERE work_order_id = $1 LIMIT 1', [w.id])).rows[0] || null;
    const pay = (isOwner || isAdmin || isAssigned)
      ? (await db.query('SELECT amount, status FROM payments WHERE work_order_id = $1 LIMIT 1', [w.id])).rows[0] || null
      : null;
    const changes = (await db.query(
      'SELECT cr.*, u.name AS by_name FROM change_requests cr JOIN users u ON u.id = cr.requested_by WHERE cr.work_order_id = $1 ORDER BY cr.id DESC LIMIT 10',
      [w.id]
    )).rows;
    const canChange = w.status === 'running' && (isOwner || isAssigned);

    let msgs = [];
    const msgSql = 'SELECT m.*, s.name AS sender FROM messages m JOIN users s ON s.id = m.sender_id WHERE m.work_order_id = $1';
    if (isOwner) {
      msgs = (await db.query(`${msgSql} ORDER BY m.id`, [w.id])).rows;
    } else if (u.role === 'tech') {
      msgs = (await db.query(`${msgSql} AND (m.sender_id = $2 OR m.recipient_id = $3) ORDER BY m.id`, [w.id, u.id, u.id])).rows;
    }
    if (msgs.length) {
      await db.query('UPDATE messages SET "read" = 1 WHERE work_order_id = $1 AND recipient_id = $2 AND "read" = 0', [w.id, u.id]);
    }

    const live = ['pending', 'accepted'];
    const talkTo = isOwner ? [...new Map([
      ...apps.filter((a) => live.includes(a.status)).map((a) => [a.tech_id, a.name]),
      ...(w.assigned_tech_id ? [[w.assigned_tech_id, w.tech_name]] : []),
      ...outreach.filter((o) => o.kind === 'Offer' && o.status === 'pending').map((o) => [o.tech_id, o.name]),
    ])] : [];
    const canMessage = isOwner ? talkTo.length > 0
      : u.role === 'tech' && ((myApp && live.includes(myApp.status)) || isAssigned || (myOffer && myOffer.status === 'pending'));

    const showClientContact = isAssigned && ['running', 'completed'].includes(w.status);
    const loc = place(w.city, w.state);
    const when = [w.start_date ? fmtDate(w.start_date) : '', w.start_time].filter(Boolean).join(' at ');

    const techProf = u.role === 'tech'
      ? (await db.query('SELECT verified, hourly_rate FROM tech_profiles WHERE user_id = $1 LIMIT 1', [u.id])).rows[0] || {}
      : {};

    ctx.render(w.title, html`
      <div class="page-head">
        <div>
          <a class="crumb" href="${isOwner ? '/work-orders' : u.role === 'tech' ? '/jobs' : '/admin/work-orders'}">${isOwner ? 'Work orders' : u.role === 'tech' ? 'Find work' : 'All work orders'}</a>
          <h1>${w.title}</h1>
          <p>${meta(ticketId(w.id), badge(w.status), `Published ${ago(w.published_at || w.created_at)}`)}</p>
        </div>
        <div class="actions">
          ${isOwner && w.status === 'draft' ? act(ctx, `/work-orders/${w.id}/publish`, 'Publish', { cls: 'btn' }) : ''}
          ${isOwner && ['draft', 'open'].includes(w.status) ? html`<a class="btn btn-sm btn-ghost" href="/work-orders/${w.id}/edit">${icon('edit')}Edit</a>` : ''}
          ${isOwner && w.status === 'running' ? act(ctx, `/work-orders/${w.id}/complete`, 'Mark complete') : ''}
          ${isOwner ? act(ctx, `/work-orders/${w.id}/save-template`, 'Save as template', { cls: 'btn btn-sm btn-ghost' }) : ''}
          ${isOwner && w.status === 'draft' ? act(ctx, `/work-orders/${w.id}/delete`, 'Delete draft', { cls: 'btn btn-sm btn-danger', confirm: 'Delete this draft permanently?' }) : ''}
          ${isOwner && ['open', 'running'].includes(w.status) ? act(ctx, `/work-orders/${w.id}/cancel`, 'Cancel work order', { cls: 'btn btn-sm btn-danger', confirm: 'Cancel this work order? Technicians will be notified.' }) : ''}
        </div>
      </div>

      <div class="split">
        <div>
          <section class="card">
            <h2>Scope of work</h2>
            <p class="pre">${w.description}</p>
            <dl class="kv">
              <dt>Category</dt><dd>${w.category || '—'}</dd>
              <dt>Location</dt><dd>${loc || '—'}</dd>
              <dt>Pay</dt><dd>${rateLabel(w.rate, w.rate_type)}</dd>
              <dt>Starts</dt><dd>${when || 'Not set'}</dd>
              ${w.duration ? html`<dt>Duration</dt><dd>${w.duration}</dd>` : ''}
              ${w.budget ? html`<dt>Total budget</dt><dd>${money(w.budget)}</dd>` : ''}
              ${pay ? html`<dt>Escrow</dt><dd>${money(pay.amount)} ${pay.status === 'held' ? badge('pending').toString() && html`<span class="badge b-pending">Held</span>` : pay.status === 'released' ? html`<span class="badge b-completed">Released</span>` : html`<span class="badge">Refunded</span>`}</dd>` : ''}
            </dl>
          </section>

          <section class="card" id="tasks">
            <div class="card-head"><h2>Tasks</h2><span class="check-row"><span class="muted">${prog.done} of ${prog.total} done</span><span class="progress"><i class="w-${prog.total ? Math.round((prog.done / prog.total) * 20) * 5 : 0}"></i></span></span></div>
            ${tasks.length ? html`<ul class="list">${tasks.map((t) => html`<li>
              <span class="${t.done ? 'done' : ''}">${icon(t.done ? 'check' : 'clock')} ${t.title}</span>
              <span class="actions">
                ${(isOwner || isAssigned) && w.status === 'running' ? act(ctx, `/work-orders/${w.id}/tasks/${t.id}/toggle`, t.done ? 'Undo' : 'Mark done', { cls: 'btn btn-xs btn-ghost' }) : ''}
                ${isOwner && !locked(w) ? act(ctx, `/work-orders/${w.id}/tasks/${t.id}/delete`, 'Remove', { cls: 'btn btn-xs btn-ghost' }) : ''}
              </span></li>`)}</ul>` : html`<p class="muted">No tasks yet.</p>`}
            ${isOwner && !locked(w) ? html`<form method="post" action="/work-orders/${w.id}/tasks" class="inline-form">${ctx.csrf()}
              <input name="title" maxlength="200" placeholder="Add a task" aria-label="New task" required><button class="btn btn-sm">Add task</button></form>` : ''}
          </section>
        </div>

        <div>
          <section class="card">
            <h2>People</h2>
            <div class="stack">
              <div class="person">${avatar(w.client_id)}<span><b>${w.client_company || w.client_name}</b><span class="muted">Client</span></span></div>
              ${w.assigned_tech_id && (isOwner || isAdmin || isAssigned) ? html`<div class="person">${avatar(w.assigned_tech_id)}<span><b>${isAssigned ? w.tech_name : html`<a href="/contractors/${w.assigned_tech_id}" data-quick>${w.tech_name}</a>`}</b><span class="muted">Assigned technician, ${ago(w.assigned_at)}</span></span></div>` : ''}
              ${showClientContact ? html`<dl class="kv"><dt>Contact</dt><dd>${w.client_name}<br>${w.client_phone || 'No phone listed'}<br>${w.client_email}</dd></dl>` : ''}
            </div>
          </section>

          ${canChange || changes.length ? changePanel(ctx, w, changes, canChange) : ''}
          ${u.role === 'tech' ? techPanel(ctx, w, { myApp, myOffer, myInvite, prof: techProf }) : ''}
        </div>
      </div>

      ${isOwner || isAdmin ? html`<section class="card">
        <div class="card-head"><h2>Bids</h2><span class="muted">${apps.length}</span></div>
        ${apps.length ? html`<div class="table-wrap"><table><thead><tr><th>Technician</th><th>Rating</th><th>Proposed</th><th>Message</th><th>Status</th><th></th></tr></thead>
          <tbody>${apps.map((a) => html`<tr>
            <td><span class="person">${avatar(a.tech_id)}<span><a href="/contractors/${a.tech_id}" data-quick>${a.name}</a>${a.verified ? '' : html` <span class="badge">Unverified</span>`}<br>
              <span class="muted">${[a.headline, place(a.city, a.state)].filter(Boolean).join(' · ')}</span></span></span></td>
            <td>${stars(a.avg, a.nrev)}</td>
            <td>${a.proposed_rate !== null ? rateLabel(a.proposed_rate, w.rate_type) : a.hourly_rate ? money(a.hourly_rate) + '/hr (profile)' : '—'}</td>
            <td class="pre">${a.message || '—'}</td>
            <td>${badge(a.status)}</td>
            <td><span class="actions">${isOwner && w.status === 'open' && a.status === 'pending' ? html`
              ${act(ctx, `/work-orders/${w.id}/accept/${a.id}`, 'Assign')}
              ${act(ctx, `/work-orders/${w.id}/reject/${a.id}`, 'Decline', { cls: 'btn btn-sm btn-ghost' })}` : ''}</span></td></tr>`)}</tbody></table></div>`
          : html`<p class="muted">${w.status === 'open' ? 'No bids yet. You can also invite a technician or send an offer from their profile.' : 'No bids were placed.'}</p>`}
      </section>` : ''}

      ${isOwner && outreach.length ? html`<section class="card"><h2>Invitations and offers</h2>
        <ul class="list">${outreach.map((o) => html`<li><span><a href="/contractors/${o.tech_id}" data-quick>${o.name}</a> <span class="muted">${o.kind}${o.rate !== null ? ' at ' + rateLabel(o.rate, w.rate_type) : ''}, sent ${ago(o.created_at)}</span></span>
          <span class="actions">${badge(o.status)}${o.kind === 'Offer' && o.status === 'pending' ? act(ctx, `/offers/${o.id}/withdraw`, 'Withdraw', { cls: 'btn btn-xs btn-ghost' }) : ''}</span></li>`)}</ul></section>` : ''}

      ${isOwner && w.status === 'completed' ? html`<section class="card"><h2>Review</h2>
        ${review ? html`<p><span class="stars">${'★'.repeat(review.rating)}${'☆'.repeat(5 - review.rating)}</span></p><p class="pre">${review.comment || ''}</p>`
          : html`<form method="post" action="/work-orders/${w.id}/review" class="stack form-card">${ctx.csrf()}
            <label>Rating <select name="rating"><option value="5">5, excellent</option><option value="4">4, good</option><option value="3">3, acceptable</option><option value="2">2, poor</option><option value="1">1, unacceptable</option></select></label>
            <label>Comment <textarea name="comment" rows="3" maxlength="1000"></textarea></label>
            <button class="btn">Submit review</button></form>`}</section>` : ''}
      ${!isOwner && review && (isAssigned || isAdmin) ? html`<section class="card"><h2>Client review</h2><p><span class="stars">${'★'.repeat(review.rating)}${'☆'.repeat(5 - review.rating)}</span></p><p class="pre">${review.comment || ''}</p></section>` : ''}

      ${(isOwner || u.role === 'tech') && (msgs.length || canMessage) ? html`<section class="card" id="messages">
        <h2>Messages</h2>
        ${msgs.length ? html`<div class="thread">${msgs.map((m) => html`<div class="msg ${m.sender_id === u.id ? 'mine' : ''}">
          <div class="when">${m.sender}, ${ago(m.created_at)}</div><div class="pre">${m.body}</div></div>`)}</div>` : html`<p class="muted">No messages yet.</p>`}
        ${canMessage ? html`<form method="post" action="/work-orders/${w.id}/message" class="stack">${ctx.csrf()}
          ${isOwner ? html`<label>To <select name="to">${talkTo.map(([tid, name]) => html`<option value="${tid}">${name}</option>`)}</select></label>` : ''}
          <textarea name="body" rows="3" maxlength="2000" required placeholder="Write a message" aria-label="Message"></textarea>
          <div><button class="btn btn-sm">${icon('send')}Send message</button></div></form>` : ''}
      </section>` : ''}`);
  }, { roles: ['client', 'tech', 'admin'] });

  // Progress bars use width classes so no inline styles are needed (the CSP forbids them).
  // w-0 ... w-100 in steps of 5 are defined in style.css.

  function changePanel(ctx, w, changes, canChange) {
    const u = ctx.user;
    const pendingKinds = new Set(changes.filter((c) => c.status === 'pending').map((c) => c.kind));
    const show = (c) => c.kind === 'schedule' ? fmtDate(c.new_value) : rateLabel(Number(c.new_value), w.rate_type);
    const before = (c) => c.kind === 'schedule' ? (c.old_value ? fmtDate(c.old_value) : 'no date') : rateLabel(c.old_value === null || c.old_value === '' ? null : Number(c.old_value), w.rate_type);
    return html`<section class="card" id="changes"><h2>Change requests</h2>
      ${changes.length ? html`<ul class="list">${changes.map((c) => html`<li>
        <span><span class="diff"><b>${c.kind === 'schedule' ? 'Start date' : 'Rate'}</b><span class="old">${before(c)}</span><span>${show(c)}</span></span>
          <span class="muted">${c.by_name}, ${ago(c.created_at)}${c.reason ? ': ' + c.reason : ''}</span></span>
        <span class="actions">${badge(c.status)}
          ${c.status === 'pending' && c.requested_by !== u.id ? html`${act(ctx, `/changes/${c.id}/approve`, 'Approve', { cls: 'btn btn-xs' })}${act(ctx, `/changes/${c.id}/decline`, 'Decline', { cls: 'btn btn-xs btn-ghost' })}` : ''}
          ${c.status === 'pending' && c.requested_by === u.id ? act(ctx, `/changes/${c.id}/cancel`, 'Cancel', { cls: 'btn btn-xs btn-ghost' }) : ''}
        </span></li>`)}</ul>` : html`<p class="muted">No change requests yet.</p>`}
      ${canChange ? html`<details><summary class="btn btn-sm btn-ghost">Request a change</summary>
        <div class="stack mt">
          ${pendingKinds.has('schedule') ? html`<p class="muted">A schedule change is already waiting for an answer.</p>` : html`<form method="post" action="/work-orders/${w.id}/changes" class="stack">${ctx.csrf()}<input type="hidden" name="kind" value="schedule">
            <label>New start date <input type="date" name="new_value" required></label>
            <label>Reason <span class="hint">Optional</span><input name="reason" maxlength="300"></label>
            <button class="btn btn-sm">Request schedule change</button></form>`}
          ${pendingKinds.has('budget') ? html`<p class="muted">A budget change is already waiting for an answer.</p>` : html`<form method="post" action="/work-orders/${w.id}/changes" class="stack">${ctx.csrf()}<input type="hidden" name="kind" value="budget">
            <label>New rate in USD <input type="number" name="new_value" min="0" max="100000" step="0.01" required></label>
            <label>Reason <span class="hint">Optional</span><input name="reason" maxlength="300"></label>
            <button class="btn btn-sm">Request budget change</button></form>`}
        </div></details>` : ''}
    </section>`;
  }

  function techPanel(ctx, w, { myApp, myOffer, myInvite, prof = {} }) {
    const parts = [];
    if (myOffer && myOffer.status === 'pending' && w.status === 'open') {
      parts.push(html`<section class="card"><h2>You have an offer</h2>
        <p>The client offered <b>${rateLabel(myOffer.rate !== null ? myOffer.rate : w.rate, w.rate_type)}</b> for this job.</p>
        ${myOffer.message ? html`<p class="pre muted">${myOffer.message}</p>` : ''}
        <div class="actions">${act(ctx, `/offers/${myOffer.id}/accept`, 'Accept and start', { cls: 'btn' })}${act(ctx, `/offers/${myOffer.id}/decline`, 'Decline', { cls: 'btn btn-ghost' })}</div></section>`);
    }
    if (w.status === 'open' && (!myApp || myApp.status === 'withdrawn')) {
      if (!prof.verified) {
        parts.push(html`<section class="card"><h2>Bid on this job</h2><p class="muted">An admin needs to verify your profile before you can bid. <a href="/profile">Review your profile</a>.</p></section>`);
      } else {
        parts.push(html`<section class="card"><h2>Bid on this job</h2>
          ${myInvite && myInvite.status === 'pending' ? html`<p class="muted">The client invited you to bid on this work order.</p>` : ''}
          <form method="post" action="/work-orders/${w.id}/apply" class="stack">${ctx.csrf()}
            <label>Your rate in USD ${w.rate_type === 'fixed' ? '' : html`<span class="hint">per hour</span>`}<input name="proposed_rate" type="number" min="0" max="100000" step="0.01" value="${w.rate ?? prof.hourly_rate ?? ''}"></label>
            <label>Message to the client <textarea name="message" rows="3" maxlength="1000" placeholder="Relevant experience, availability, tools you will bring"></textarea></label>
            <button class="btn">Submit bid</button></form></section>`);
      }
    } else if (myApp) {
      parts.push(html`<section class="card"><h2>Your bid</h2>
        <p>${badge(myApp.status)} ${myApp.proposed_rate !== null ? rateLabel(myApp.proposed_rate, w.rate_type) : ''}</p>
        ${myApp.message ? html`<p class="pre muted">${myApp.message}</p>` : ''}
        ${myApp.status === 'pending' && w.status === 'open' ? act(ctx, `/work-orders/${w.id}/withdraw`, 'Withdraw bid', { cls: 'btn btn-sm btn-ghost' }) : ''}
      </section>`);
    }
    return parts;
  }
};