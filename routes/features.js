'use strict';
// Assignments, templates, offers, invitations, schedule/budget changes, blocked profiles and reviews.
const { html, money, rateLabel, fmtDate, ago, ticketId, badge, avatar, icon, empty, place } = require('../lib/view');
const { tx } = require('../lib/db');
const { str, id, num, isDate, notify, isBlocked, TASK_DONE, TASK_TOTAL } = require('../lib/helpers');

const pct = (done, total) => (total ? Math.round((done / total) * 20) * 5 : 0);

module.exports = (app, db) => {
  const act = (ctx, action, label, cls = 'btn btn-sm', confirm = '') => html`
    <form method="post" action="${action}" class="inline" ${confirm ? html`data-confirm="${confirm}"` : ''}>${ctx.csrf()}<button class="${cls}">${label}</button></form>`;

  const tableOrEmpty = (rows, head, body, emptyEl) => rows.length
    ? html`<div class="table-wrap"><table><thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${body}</tbody></table></div>`
    : emptyEl;

  // ============================================================ assignments
  app.get('/assignments', async (ctx) => {
    const isClient = ctx.user.role === 'client';
    const status = ['running', 'completed'].includes(ctx.query.status) ? ctx.query.status : null;
    const who = isClient ? 'w.client_id' : 'w.assigned_tech_id';
    const params = status ? [ctx.user.id, status] : [ctx.user.id];
    const statusFilter = status ? 'AND w.status = $2' : '';
    const res = await db.query(
      `SELECT w.id, w.title, w.status, w.assigned_at, w.rate, w.rate_type, ${TASK_DONE} AS done, ${TASK_TOTAL} AS total,
        p.id AS pid, p.name AS pname, (SELECT COUNT(*)::int FROM reviews WHERE tech_id = p.id) AS nrev
       FROM work_orders w JOIN users p ON p.id = ${isClient ? 'w.assigned_tech_id' : 'w.client_id'}
       WHERE ${who} = $1 AND w.assigned_tech_id IS NOT NULL AND w.status IN ('running','completed') ${statusFilter}
       ORDER BY w.id DESC LIMIT 200`,
      params
    );
    const rows = res.rows;
    ctx.render('Assignments', html`
      <div class="page-head"><div><h1>Assignments</h1><p>${isClient ? 'Technicians working on your jobs.' : 'Jobs you have been assigned.'}</p></div></div>
      <div class="tabs"><a class="${!status ? 'active' : ''}" href="/assignments">All</a>
        <a class="${status === 'running' ? 'active' : ''}" href="/assignments?status=running">Running</a>
        <a class="${status === 'completed' ? 'active' : ''}" href="/assignments?status=completed">Completed</a></div>
      ${tableOrEmpty(rows, ['Assignment', isClient ? 'Contractor' : 'Client', 'Tasks', 'Pay', 'Assigned', 'Status'], rows.map((r) => html`<tr>
        <td><a href="/work-orders/${r.id}">${r.title}</a><br><span class="muted">${ticketId(r.id)}</span></td>
        <td><span class="person">${avatar(r.pid)}<span>${isClient ? html`<a href="/contractors/${r.pid}" data-quick>${r.pname}</a>` : r.pname}<br>${isClient ? html`<span class="muted">${r.nrev} review${r.nrev === 1 ? '' : 's'}</span>` : ''}</span></span></td>
        <td><span class="muted">${r.done}/${r.total}</span><br><span class="progress"><i class="w-${pct(r.done, r.total)}"></i></span></td>
        <td>${rateLabel(r.rate, r.rate_type)}</td><td>${ago(r.assigned_at)}</td><td>${badge(r.status)}</td></tr>`),
      empty('No assignments yet', isClient ? 'Assign a technician to a bid and the job shows up here.' : 'When a client assigns you to a job it will show up here.'))}`);
  }, { roles: ['client', 'tech'] });

  // ============================================================ templates
  app.get('/templates', async (ctx) => {
    const res = await db.query('SELECT id, name, data, created_at FROM templates WHERE client_id = $1 ORDER BY id DESC', [ctx.user.id]);
    const rows = res.rows;
    ctx.render('Templates', html`
      <div class="page-head"><div><h1>Templates</h1><p>Reuse the jobs you post often. A template keeps the scope, rate, location and task list.</p></div></div>
      ${tableOrEmpty(rows, ['Template', 'Location', 'Pay', 'Saved', ''], rows.map((t) => {
        let d = {}; try { d = typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}); } catch { /* keep empty */ }
        return html`<tr><td><b>${t.name}</b></td><td>${place(d.city, d.state) || '—'}</td><td>${rateLabel(d.rate, d.rate_type)}</td><td>${ago(t.created_at)}</td>
          <td><span class="actions"><a class="btn btn-sm" href="/work-orders/new?template=${t.id}">Use template</a>${act(ctx, `/templates/${t.id}/delete`, 'Delete', 'btn btn-sm btn-ghost', 'Delete this template?')}</span></td></tr>`;
      }), empty('No templates yet', 'On the new work order form choose "Save as template", or save one from any work order.', html`<a class="btn btn-sm" href="/work-orders/new">New work order</a>`))}`);
  }, { roles: ['client'] });

  app.post('/templates/:id/delete', async (ctx) => {
    await db.query('DELETE FROM templates WHERE id = $1 AND client_id = $2', [id(ctx.params.id) || 0, ctx.user.id]);
    ctx.redirect('/templates', 'Template deleted.', 'ok');
  }, { roles: ['client'] });

  // ============================================================ invite / offer (from a technician's profile)
  const eligible = async (clientId, techId) => {
    const res = await db.query(
      'SELECT u.id, u.status, p.verified FROM users u JOIN tech_profiles p ON p.user_id = u.id WHERE u.id = $1 LIMIT 1',
      [techId]
    );
    const t = res.rows[0];
    return !!t && t.status === 'active' && !!t.verified && !(await isBlocked(db, clientId, techId));
  };
  const ownOpenWO = async (ctx) => {
    const n = id(ctx.body.work_order_id);
    if (!n) return null;
    const res = await db.query(
      "SELECT * FROM work_orders WHERE id = $1 AND client_id = $2 AND status = 'open' LIMIT 1",
      [n, ctx.user.id]
    );
    return res.rows[0] || null;
  };

  app.post('/contractors/:id/invite', async (ctx) => {
    const tid = id(ctx.params.id);
    const back = `/contractors/${tid}`;
    const w = await ownOpenWO(ctx);
    if (!tid || !w) return ctx.redirect(back, 'Choose one of your open work orders.', 'error');
    if (!(await eligible(ctx.user.id, tid))) return ctx.redirect(back, 'This technician can’t be invited right now.', 'error');
    const bidRes = await db.query(
      "SELECT 1 FROM applications WHERE work_order_id = $1 AND tech_id = $2 AND status IN ('pending','accepted') LIMIT 1",
      [w.id, tid]
    );
    if (bidRes.rows.length > 0) {
      return ctx.redirect(back, 'This technician has already bid on that work order.', 'error');
    }
    const prevRes = await db.query(
      'SELECT * FROM invitations WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1',
      [w.id, tid]
    );
    const prev = prevRes.rows[0] || null;
    if (prev && prev.status === 'pending') return ctx.redirect(back, 'You have already invited this technician to that work order.', 'error');
    const msg = str(ctx.body.message, 500);
    if (prev) {
      await db.query("UPDATE invitations SET status = 'pending', message = $1, created_at = NOW() WHERE id = $2", [msg, prev.id]);
    } else {
      await db.query('INSERT INTO invitations (work_order_id, tech_id, message) VALUES ($1, $2, $3)', [w.id, tid, msg]);
    }
    await notify(db, tid, `You were invited to bid on "${w.title}".`, `/work-orders/${w.id}`);
    ctx.redirect(back, 'Invitation sent.', 'ok');
  }, { roles: ['client'] });

  app.post('/contractors/:id/offer', async (ctx) => {
    const tid = id(ctx.params.id);
    const back = `/contractors/${tid}`;
    const w = await ownOpenWO(ctx);
    if (!tid || !w) return ctx.redirect(back, 'Choose one of your open work orders.', 'error');
    if (!(await eligible(ctx.user.id, tid))) return ctx.redirect(back, 'This technician can’t receive an offer right now.', 'error');
    const rate = num(ctx.body.rate, { min: 0, max: 100000 });
    if (rate === undefined) return ctx.redirect(back, 'Enter the offer as a number.', 'error');
    const prevRes = await db.query(
      'SELECT * FROM offers WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1',
      [w.id, tid]
    );
    const prev = prevRes.rows[0] || null;
    if (prev && prev.status === 'pending') return ctx.redirect(back, 'An offer to this technician is already waiting for an answer.', 'error');
    const msg = str(ctx.body.message, 500);
    if (prev) {
      await db.query("UPDATE offers SET status = 'pending', rate = $1, message = $2, created_at = NOW() WHERE id = $3", [rate, msg, prev.id]);
    } else {
      await db.query('INSERT INTO offers (work_order_id, tech_id, rate, message) VALUES ($1, $2, $3, $4)', [w.id, tid, rate, msg]);
    }
    await notify(db, tid, `You received an offer for "${w.title}".`, `/work-orders/${w.id}`);
    ctx.redirect(back, 'Offer sent.', 'ok');
  }, { roles: ['client'] });

  // ============================================================ offers
  app.get('/offers', async (ctx) => {
    const isClient = ctx.user.role === 'client';
    const res = await db.query(
      `SELECT o.id, o.rate, o.message, o.status, o.created_at, w.id AS wid, w.title, w.rate_type, w.status AS wstatus,
        p.id AS pid, p.name AS pname
       FROM offers o JOIN work_orders w ON w.id = o.work_order_id
       JOIN users p ON p.id = ${isClient ? 'o.tech_id' : 'w.client_id'}
       WHERE ${isClient ? 'w.client_id' : 'o.tech_id'} = $1 ORDER BY o.id DESC LIMIT 200`,
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('Offers', html`
      <div class="page-head"><div><h1>Offers</h1><p>${isClient ? 'Direct offers you sent to technicians.' : 'Direct offers from clients. Accept one to start the job right away.'}</p></div></div>
      ${tableOrEmpty(rows, ['Work order', isClient ? 'Technician' : 'Client', 'Offer', 'Sent', 'Status', ''], rows.map((o) => html`<tr>
        <td><a href="/work-orders/${o.wid}">${o.title}</a><br><span class="muted">${ticketId(o.wid)}</span></td>
        <td><span class="person">${avatar(o.pid)}<span>${o.pname}</span></span></td>
        <td>${rateLabel(o.rate, o.rate_type)}${o.message ? html`<br><span class="muted pre">${o.message}</span>` : ''}</td><td>${ago(o.created_at)}</td><td>${badge(o.status)}</td>
        <td><span class="actions">${o.status === 'pending' ? (isClient ? act(ctx, `/offers/${o.id}/withdraw`, 'Withdraw', 'btn btn-sm btn-ghost')
          : html`${act(ctx, `/offers/${o.id}/accept`, 'Accept')}${act(ctx, `/offers/${o.id}/decline`, 'Decline', 'btn btn-sm btn-ghost')}`) : ''}</span></td></tr>`),
      empty('No offers yet', isClient ? 'Open a technician’s profile and choose "Make an offer".' : 'Offers from clients will show up here.'))}`);
  }, { roles: ['client', 'tech'] });

  const loadOffer = async (ctx, who) => {
    const res = await db.query(
      'SELECT o.*, w.client_id, w.title, w.status AS wstatus FROM offers o JOIN work_orders w ON w.id = o.work_order_id WHERE o.id = $1 LIMIT 1',
      [id(ctx.params.id) || 0]
    );
    const o = res.rows[0] || null;
    if (!o) return null;
    if (who === 'tech' && (ctx.user.role !== 'tech' || o.tech_id !== ctx.user.id)) return null;
    if (who === 'client' && (ctx.user.role !== 'client' || o.client_id !== ctx.user.id)) return null;
    return o;
  };

  app.post('/offers/:id/accept', async (ctx) => {
    const o = await loadOffer(ctx, 'tech');
    if (!o) return ctx.notFound();
    if (o.status !== 'pending' || o.wstatus !== 'open') return ctx.redirect('/offers', 'This offer is no longer available.', 'error');
    if (await isBlocked(db, o.client_id, ctx.user.id)) return ctx.notFound();
    const pRes = await db.query('SELECT verified FROM tech_profiles WHERE user_id = $1 LIMIT 1', [ctx.user.id]);
    const p = pRes.rows[0];
    if (!p || !p.verified) return ctx.redirect('/offers', 'An admin must verify your profile before you can accept work.', 'error');
    const wRes = await db.query('SELECT * FROM work_orders WHERE id = $1 LIMIT 1', [o.work_order_id]);
    const w = wRes.rows[0];
    await tx(async (client) => {
      if (typeof app.assign === 'function') await app.assign(w, ctx.user.id, o.rate, client);
      await client.query("UPDATE offers SET status = 'accepted' WHERE id = $1", [o.id]);
      await notify(client, w.client_id, `${ctx.user.name} accepted your offer for "${w.title}".`, `/work-orders/${w.id}`);
    });
    ctx.redirect(`/work-orders/${w.id}`, 'Offer accepted. The job is now running.', 'ok');
  }, { roles: ['tech'] });

  app.post('/offers/:id/decline', async (ctx) => {
    const o = await loadOffer(ctx, 'tech');
    if (!o) return ctx.notFound();
    if (o.status === 'pending') {
      await db.query("UPDATE offers SET status = 'declined' WHERE id = $1", [o.id]);
      await notify(db, o.client_id, `${ctx.user.name} declined your offer for "${o.title}".`, `/work-orders/${o.work_order_id}`);
    }
    ctx.redirect('/offers', 'Offer declined.', 'ok');
  }, { roles: ['tech'] });

  app.post('/offers/:id/withdraw', async (ctx) => {
    const o = await loadOffer(ctx, 'client');
    if (!o) return ctx.notFound();
    if (o.status === 'pending') await db.query("UPDATE offers SET status = 'withdrawn' WHERE id = $1", [o.id]);
    ctx.redirect(ctx.req.headers.referer && new URL(ctx.req.headers.referer, 'http://x').pathname === '/offers' ? '/offers' : `/work-orders/${o.work_order_id}`, 'Offer withdrawn.', 'ok');
  }, { roles: ['client'] });

  // ============================================================ invitations
  app.get('/invitations', async (ctx) => {
    const isClient = ctx.user.role === 'client';
    const res = await db.query(
      `SELECT i.id, i.message, i.status, i.created_at, w.id AS wid, w.title, w.status AS wstatus, p.id AS pid, p.name AS pname
       FROM invitations i JOIN work_orders w ON w.id = i.work_order_id
       JOIN users p ON p.id = ${isClient ? 'i.tech_id' : 'w.client_id'}
       WHERE ${isClient ? 'w.client_id' : 'i.tech_id'} = $1 ORDER BY i.id DESC LIMIT 200`,
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('Invitations', html`
      <div class="page-head"><div><h1>Invitations</h1><p>${isClient ? 'Technicians you invited to bid.' : 'Clients who asked you to bid on their work.'}</p></div></div>
      ${tableOrEmpty(rows, ['Work order', isClient ? 'Technician' : 'Client', 'Sent', 'Status', ''], rows.map((i) => html`<tr>
        <td><a href="/work-orders/${i.wid}" ${isClient ? '' : html`data-quick`}>${i.title}</a>${i.message ? html`<br><span class="muted pre">${i.message}</span>` : ''}</td>
        <td><span class="person">${avatar(i.pid)}<span>${i.pname}</span></span></td><td>${ago(i.created_at)}</td><td>${badge(i.status)}</td>
        <td><span class="actions">${!isClient && i.status === 'pending' && i.wstatus === 'open' ? html`<a class="btn btn-sm" href="/work-orders/${i.wid}">View and bid</a>${act(ctx, `/invitations/${i.id}/decline`, 'Decline', 'btn btn-sm btn-ghost')}` : ''}</span></td></tr>`),
      empty('No invitations yet', isClient ? 'Open a technician’s profile and choose "Invite to bid".' : 'When a client invites you to bid, it will show up here.'))}`);
  }, { roles: ['client', 'tech'] });

  app.post('/invitations/:id/decline', async (ctx) => {
    await db.query(
      "UPDATE invitations SET status = 'declined' WHERE id = $1 AND tech_id = $2 AND status = 'pending'",
      [id(ctx.params.id) || 0, ctx.user.id]
    );
    ctx.redirect('/invitations', 'Invitation declined.', 'ok');
  }, { roles: ['tech'] });

  // ============================================================ schedule + budget changes
  const involved = (w, user) => (user.role === 'client' && w.client_id === user.id) || (user.role === 'tech' && w.assigned_tech_id === user.id);

  app.post('/work-orders/:id/changes', async (ctx) => {
    const wRes = await db.query('SELECT * FROM work_orders WHERE id = $1 LIMIT 1', [id(ctx.params.id) || 0]);
    const w = wRes.rows[0] || null;
    if (!w || !involved(w, ctx.user)) return ctx.notFound();
    const back = `/work-orders/${w.id}#changes`;
    if (w.status !== 'running') return ctx.redirect(back, 'Changes can only be requested while the work order is running.', 'error');
    const kind = ctx.body.kind === 'budget' ? 'budget' : ctx.body.kind === 'schedule' ? 'schedule' : null;
    if (!kind) return ctx.redirect(back, 'Choose a schedule or budget change.', 'error');
    let value;
    if (kind === 'schedule') {
      value = str(ctx.body.new_value, 10);
      if (!isDate(value)) return ctx.redirect(back, 'Enter a valid date.', 'error');
    } else {
      const n = num(ctx.body.new_value, { min: 0, max: 100000 });
      if (n === undefined || n === null) return ctx.redirect(back, 'Enter the new rate as a number.', 'error');
      value = String(n);
    }
    const dupRes = await db.query(
      "SELECT 1 FROM change_requests WHERE work_order_id = $1 AND kind = $2 AND status = 'pending' LIMIT 1",
      [w.id, kind]
    );
    if (dupRes.rows.length > 0) {
      return ctx.redirect(back, `A ${kind} change is already waiting for an answer.`, 'error');
    }
    const old = kind === 'schedule' ? w.start_date : w.rate;
    await db.query(
      'INSERT INTO change_requests (work_order_id, kind, requested_by, old_value, new_value, reason) VALUES ($1, $2, $3, $4, $5, $6)',
      [w.id, kind, ctx.user.id, old === null || old === undefined ? null : String(old), value, str(ctx.body.reason, 300)]
    );
    await notify(db, ctx.user.role === 'client' ? w.assigned_tech_id : w.client_id, `${ctx.user.name} requested a ${kind} change on "${w.title}".`, `/work-orders/${w.id}#changes`);
    ctx.redirect(back, 'Change requested. The other side has been notified.', 'ok');
  }, { roles: ['client', 'tech'] });

  const loadChange = async (ctx) => {
    const res = await db.query(
      'SELECT cr.*, w.client_id, w.assigned_tech_id, w.title, w.status AS wstatus FROM change_requests cr JOIN work_orders w ON w.id = cr.work_order_id WHERE cr.id = $1 LIMIT 1',
      [id(ctx.params.id) || 0]
    );
    const c = res.rows[0] || null;
    if (!c || !involved(c, ctx.user)) return null;
    return c;
  };
  const resolve = (qClient, c, status) =>
    qClient.query("UPDATE change_requests SET status = $1, resolved_at = NOW() WHERE id = $2 AND status = 'pending'", [status, c.id]);
  const back = (c) => `/work-orders/${c.work_order_id}#changes`;

  app.post('/changes/:id/approve', async (ctx) => {
    const c = await loadChange(ctx);
    if (!c) return ctx.notFound();
    if (c.status !== 'pending' || c.requested_by === ctx.user.id || c.wstatus !== 'running') return ctx.redirect(back(c), 'That request can’t be approved.', 'error');
    await tx(async (client) => {
      if (c.kind === 'schedule') {
        await client.query('UPDATE work_orders SET start_date = $1 WHERE id = $2', [c.new_value, c.work_order_id]);
      } else {
        await client.query('UPDATE work_orders SET rate = $1 WHERE id = $2', [Number(c.new_value), c.work_order_id]);
        // Fixed-price jobs: the new price is the new budget, and any escrow still held follows it.
        const curRes = await client.query('SELECT rate_type FROM work_orders WHERE id = $1 LIMIT 1', [c.work_order_id]);
        const cur = curRes.rows[0];
        if (cur && cur.rate_type === 'fixed') {
          await client.query('UPDATE work_orders SET budget = $1 WHERE id = $2', [Number(c.new_value), c.work_order_id]);
          await client.query("UPDATE payments SET amount = $1, updated_at = NOW() WHERE work_order_id = $2 AND status = 'held'", [Number(c.new_value), c.work_order_id]);
        }
      }
      await resolve(client, c, 'approved');
      await notify(client, c.requested_by, `Your ${c.kind} change on "${c.title}" was approved.`, back(c));
    });
    ctx.redirect(back(c), 'Change approved and applied.', 'ok');
  }, { roles: ['client', 'tech'] });

  app.post('/changes/:id/decline', async (ctx) => {
    const c = await loadChange(ctx);
    if (!c) return ctx.notFound();
    if (c.status !== 'pending' || c.requested_by === ctx.user.id) return ctx.redirect(back(c), 'That request can’t be declined.', 'error');
    await resolve(db, c, 'declined');
    await notify(db, c.requested_by, `Your ${c.kind} change on "${c.title}" was declined.`, back(c));
    ctx.redirect(back(c), 'Change declined.', 'ok');
  }, { roles: ['client', 'tech'] });

  app.post('/changes/:id/cancel', async (ctx) => {
    const c = await loadChange(ctx);
    if (!c) return ctx.notFound();
    if (c.status === 'pending' && c.requested_by === ctx.user.id) await resolve(db, c, 'cancelled');
    ctx.redirect(back(c), 'Request cancelled.', 'ok');
  }, { roles: ['client', 'tech'] });

  app.get('/changes', async (ctx) => {
    const kind = ctx.query.kind === 'budget' ? 'budget' : 'schedule';
    const res = await db.query(
      `SELECT cr.*, w.id AS wid, w.title, w.rate_type, u.name AS by_name
       FROM change_requests cr
       JOIN work_orders w ON w.id = cr.work_order_id JOIN users u ON u.id = cr.requested_by
       WHERE cr.kind = $1 AND (w.client_id = $2 OR w.assigned_tech_id = $3)
       ORDER BY (cr.status = 'pending') DESC, cr.id DESC LIMIT 200`,
      [kind, ctx.user.id, ctx.user.id]
    );
    const rows = res.rows;
    const val = (r, v) => (v === null || v === undefined || v === '' ? 'Not set' : kind === 'schedule' ? fmtDate(v) : rateLabel(Number(v), r.rate_type));
    ctx.render(kind === 'schedule' ? 'Schedule changes' : 'Budget changes', html`
      <div class="page-head"><div><h1>${kind === 'schedule' ? 'Schedule changes' : 'Budget changes'}</h1>
        <p>${kind === 'schedule' ? 'Requests to move the start date of a running job.' : 'Requests to change the pay on a running job.'} Both sides must agree before anything changes.</p></div></div>
      <div class="tabs"><a class="${kind === 'schedule' ? 'active' : ''}" href="/changes?kind=schedule">Schedule</a><a class="${kind === 'budget' ? 'active' : ''}" href="/changes?kind=budget">Budget</a></div>
      ${tableOrEmpty(rows, ['Work order', 'Change', 'Requested by', 'Status', ''], rows.map((r) => html`<tr>
        <td><a href="/work-orders/${r.wid}">${r.title}</a><br><span class="muted">${ticketId(r.wid)}</span></td>
        <td><span class="diff"><span class="old">${val(r, r.old_value)}</span><span>${val(r, r.new_value)}</span></span>${r.reason ? html`<br><span class="muted">${r.reason}</span>` : ''}</td>
        <td>${r.by_name}<br><span class="muted">${ago(r.created_at)}</span></td><td>${badge(r.status)}</td>
        <td><span class="actions">${r.status === 'pending' && r.requested_by !== ctx.user.id ? html`${act(ctx, `/changes/${r.id}/approve`, 'Approve')}${act(ctx, `/changes/${r.id}/decline`, 'Decline', 'btn btn-sm btn-ghost')}` : ''}
          ${r.status === 'pending' && r.requested_by === ctx.user.id ? act(ctx, `/changes/${r.id}/cancel`, 'Cancel request', 'btn btn-sm btn-ghost') : ''}</span></td></tr>`),
      empty(`No ${kind} changes`, 'Open a running work order and choose "Request a change".'))}`);
  }, { roles: ['client', 'tech'] });

  // ============================================================ blocked profiles
  app.post('/contractors/:id/block', async (ctx) => {
    const tid = id(ctx.params.id);
    const tRes = tid ? await db.query("SELECT 1 FROM users WHERE id = $1 AND role = 'tech' LIMIT 1", [tid]) : { rows: [] };
    if (!tid || tRes.rows.length === 0) return ctx.notFound();
    await tx(async (client) => {
      await client.query('INSERT INTO blocked_profiles (client_id, tech_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ctx.user.id, tid]);
      await client.query('DELETE FROM saved_profiles WHERE client_id = $1 AND tech_id = $2', [ctx.user.id, tid]);
      const open = "work_order_id IN (SELECT id FROM work_orders WHERE client_id = $2 AND status = 'open')";
      await client.query(`UPDATE applications SET status = 'rejected' WHERE tech_id = $1 AND status = 'pending' AND ${open}`, [tid, ctx.user.id]);
      await client.query(`UPDATE offers SET status = 'withdrawn' WHERE tech_id = $1 AND status = 'pending' AND ${open}`, [tid, ctx.user.id]);
      await client.query(`UPDATE invitations SET status = 'declined' WHERE tech_id = $1 AND status = 'pending' AND ${open}`, [tid, ctx.user.id]);
    });
    ctx.redirect('/blocked', 'Technician blocked. They can no longer see or bid on your open work orders.', 'ok');
  }, { roles: ['client'] });

  app.post('/contractors/:id/unblock', async (ctx) => {
    await db.query('DELETE FROM blocked_profiles WHERE client_id = $1 AND tech_id = $2', [ctx.user.id, id(ctx.params.id) || 0]);
    ctx.redirect('/blocked', 'Technician unblocked.', 'ok');
  }, { roles: ['client'] });

  app.get('/blocked', async (ctx) => {
    const res = await db.query(
      `SELECT u.id, u.name, p.headline, b.created_at
       FROM blocked_profiles b JOIN users u ON u.id = b.tech_id
       LEFT JOIN tech_profiles p ON p.user_id = u.id
       WHERE b.client_id = $1 ORDER BY b.created_at DESC`,
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('Blocked profiles', html`
      <div class="directory-head"><div><span class="eyebrow">YOUR DIRECTORY</span><h1>Blocked profiles</h1><p>Blocked technicians don't appear in your search and can't bid on your work orders.</p></div></div>
      <nav class="directory-tabs"><a href="/contractors">${icon('users','i-sm')} All technicians</a><a href="/contractors?view=saved">${icon('bookmark','i-sm')} Saved profiles</a><a class="active" href="/blocked">${icon('ban','i-sm')} Blocked profiles</a></nav>
      ${rows.length ? html`<div class="technician-list">${rows.map(t => html`<article class="technician-card"><div class="tech-avatar-column">${avatar(t.id,'avatar-xl')}</div><div class="tech-main"><div class="tech-card-top"><div><h3>${t.name}</h3><p class="tech-headline">${t.headline || 'Field technician'}</p></div></div><div class="tech-card-bottom"><span class="tech-location">Blocked ${ago(t.created_at)}</span>${act(ctx, `/contractors/${t.id}/unblock`, 'Unblock', 'btn btn-sm btn-ghost')}</div></div></article>`)}</div>` : empty('No blocked profiles', 'You can block a technician from their profile page.')}`);
  }, { roles: ['client'] });

  // ============================================================ reviews
  app.get('/reviews', async (ctx) => {
    const isClient = ctx.user.role === 'client';
    const res = await db.query(
      `SELECT r.rating, r.comment, r.created_at, w.id AS wid, w.title, p.id AS pid, p.name AS pname
       FROM reviews r JOIN work_orders w ON w.id = r.work_order_id JOIN users p ON p.id = ${isClient ? 'r.tech_id' : 'r.client_id'}
       WHERE ${isClient ? 'r.client_id' : 'r.tech_id'} = $1 ORDER BY r.id DESC LIMIT 200`,
      [ctx.user.id]
    );
    const rows = res.rows;
    ctx.render('Reviews', html`
      <div class="page-head"><div><h1>Reviews</h1><p>${isClient ? 'Reviews you have left for technicians.' : 'What clients said about your work.'}</p></div></div>
      ${rows.length ? html`<section class="card">${rows.map((r) => html`<div class="review">
        <div class="person">${avatar(r.pid)}<span><b>${r.pname}</b><span class="muted"><a href="/work-orders/${r.wid}">${r.title}</a>, ${ago(r.created_at)}</span></span></div>
        <p><span class="stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span></p><p class="pre">${r.comment || ''}</p></div>`)}</section>`
        : empty('No reviews yet', isClient ? 'Complete a work order to review the technician.' : 'Reviews appear here after a client completes one of your jobs.')}`);
  }, { roles: ['client', 'tech'] });

  // ============================================================ payments (bookkeeping only)
  const NOTE = html`<div class="flash flash-info">This is a ledger only. ${'FieldLink'} records what is held in escrow, released and refunded, but no real money moves until a payment provider is connected.</div>`;
  const looksLikeNumber = (s) => /\d[\d\s-]{7,}\d/.test(s);

  app.get('/payments', async (ctx) => {
    const isClient = ctx.user.role === 'client';
    const res = await db.query(
      `SELECT p.*, w.title, w.id AS wid, u.id AS pid, u.name AS pname
       FROM payments p JOIN work_orders w ON w.id = p.work_order_id
       JOIN users u ON u.id = ${isClient ? 'p.tech_id' : 'p.client_id'}
       WHERE ${isClient ? 'p.client_id' : 'p.tech_id'} = $1 ORDER BY p.id DESC LIMIT 200`,
      [ctx.user.id]
    );
    const rows = res.rows;
    const sum = (st) => rows.filter((r) => r.status === st).reduce((a, r) => a + Number(r.amount || 0), 0);
    const accRes = isClient
      ? await db.query('SELECT * FROM payment_accounts WHERE client_id = $1 ORDER BY id', [ctx.user.id])
      : { rows: [] };
    const accounts = accRes.rows;
    const KIND = { bank: 'Bank account', card: 'Card', invoice: 'Invoice terms' };
    ctx.render('Payments', html`
      <div class="page-head"><div><h1>Payments</h1><p>${isClient ? 'Escrow and payouts for your work orders.' : 'What you have earned and what is still held.'}</p></div></div>
      ${NOTE}
      <div class="stats">
        <div class="stat"><b>${money(sum('held'))}</b><span>${isClient ? 'Escrow balance' : 'Held in escrow'}</span></div>
        <div class="stat"><b>${money(sum('released'))}</b><span>${isClient ? 'Spent' : 'Paid out'}</span></div>
        <div class="stat"><b>${money(sum('refunded'))}</b><span>Refunded</span></div>
      </div>
      ${isClient ? html`<section class="card"><h2>Payment accounts</h2>
        ${accounts.length ? html`<ul class="list">${accounts.map((a) => html`<li><span><b>${a.label}</b><br><span class="muted">${KIND[a.kind]}</span></span>${act(ctx, `/payments/accounts/${a.id}/delete`, 'Remove', 'btn btn-xs btn-ghost', 'Remove this payment account?')}</li>`)}</ul>` : html`<p class="muted">No payment accounts yet.</p>`}
        <form method="post" action="/payments/accounts" class="inline-form">${ctx.csrf()}
          <input name="label" maxlength="60" required placeholder="Name, e.g. Company bank account" aria-label="Account name">
          <select name="kind" aria-label="Type"><option value="bank">Bank account</option><option value="card">Card</option><option value="invoice">Invoice terms</option></select>
          <button class="btn btn-sm">Add account</button></form>
        <p class="hint mt">Use a name only. Never type card or bank numbers here.</p></section>` : ''}
      ${tableOrEmpty(rows, ['Work order', isClient ? 'Technician' : 'Client', 'Amount', 'Status', 'Updated'], rows.map((p) => html`<tr>
        <td><a href="/work-orders/${p.wid}">${p.title}</a><br><span class="muted">${ticketId(p.wid)}</span></td>
        <td><span class="person">${avatar(p.pid)}<span>${p.pname}</span></span></td><td><b>${money(p.amount)}</b></td>
        <td>${p.status === 'held' ? html`<span class="badge b-pending">Held in escrow</span>` : p.status === 'released' ? html`<span class="badge b-completed">Released</span>` : html`<span class="badge">Refunded</span>`}</td>
        <td>${ago(p.updated_at)}</td></tr>`),
      empty('No payments yet', isClient ? 'When you assign a technician to a job with a budget, the amount is held in escrow here.' : 'Payments appear here when a client assigns you to a job with a budget.'))}`);
  }, { roles: ['client', 'tech'] });

  app.post('/payments/accounts', async (ctx) => {
    const label = str(ctx.body.label, 60);
    const kind = ['bank', 'card', 'invoice'].includes(ctx.body.kind) ? ctx.body.kind : 'bank';
    if (!label) return ctx.redirect('/payments', 'Enter a name for the account.', 'error');
    if (looksLikeNumber(label)) return ctx.redirect('/payments', 'That looks like an account or card number. Use a name instead, such as "Company bank account".', 'error');
    const cntRes = await db.query('SELECT COUNT(*)::int AS n FROM payment_accounts WHERE client_id = $1', [ctx.user.id]);
    if ((cntRes.rows[0]?.n || 0) >= 10) return ctx.redirect('/payments', 'You can keep up to 10 payment accounts.', 'error');
    await db.query('INSERT INTO payment_accounts (client_id, label, kind) VALUES ($1, $2, $3)', [ctx.user.id, label, kind]);
    ctx.redirect('/payments', 'Payment account added.', 'ok');
  }, { roles: ['client'] });

  app.post('/payments/accounts/:id/delete', async (ctx) => {
    await db.query('DELETE FROM payment_accounts WHERE id = $1 AND client_id = $2', [id(ctx.params.id) || 0, ctx.user.id]);
    ctx.redirect('/payments', 'Payment account removed.', 'ok');
  }, { roles: ['client'] });
};