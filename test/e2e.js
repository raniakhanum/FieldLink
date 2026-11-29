'use strict';
// End-to-end test: boots the app on a random port against Postgres and drives it over HTTP.
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
const assert = require('node:assert/strict');
const { db, initDb, closeDb } = require('../lib/db');
const { buildApp, ensureAdmin } = require('../server');

class Agent {
  constructor(base) {
    this.base = base;
    this.cookie = '';
    this.token = null;
  }

  async req(method, path, form) {
    const headers = { cookie: this.cookie };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        for (const x of [].concat(v)) p.append(k, x);
      }
      body = p.toString();
    }
    const r = await fetch(this.base + path, { method, headers, body, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await r.text();
    return { status: r.status, text, location: r.headers.get('location') };
  }

  get(path) {
    return this.req('GET', path);
  }

  async csrf(path = '/login') {
    const r = await this.get(path);
    const m = /name="_csrf" value="([a-f0-9]+)"/.exec(r.text);
    assert.ok(m, `no csrf token on ${path}`);
    this.token = m[1];
    return this.token;
  }

  // POST using a CSRF token scraped from `from` (any page that has a form while logged in/out)
  async post(path, form = {}, from = '/') {
    const token = this.token || (await this.csrf(from));
    return this.req('POST', path, { _csrf: token, ...form });
  }

  async follow(r) {
    assert.ok([301, 302, 303].includes(r.status), `expected redirect, got ${r.status}`);
    return this.get(r.location);
  }
}

let passed = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  passed++;
  console.log('  ✓', msg);
};
const eq = (a, b, msg) => {
  assert.equal(a, b, msg);
  passed++;
  console.log('  ✓', msg);
};

async function one(sql, params = []) {
  const res = await db.query(sql, params);
  return res.rows[0] || null;
}

async function all(sql, params = []) {
  const res = await db.query(sql, params);
  return res.rows;
}

(async () => {
  const db = await initDb();
  await ensureAdmin(db);
  const app = await buildApp(db);
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const idOf = async (email) => (await one('SELECT id FROM users WHERE email = $1 LIMIT 1', [email])).id;

  console.log('Public + security');
  const anon = new Agent(base);
  let r = await anon.get('/');
  eq(r.status, 200, 'home page loads');
  r = await anon.req('POST', '/login', { email: 'x@y.z', password: 'nope' });
  eq(r.status, 403, 'POST without CSRF token is rejected');
  r = await anon.get('/client');
  eq(r.status, 303, 'dashboard redirects anonymous users');
  eq((await anon.get('/static/../server.js')).status, 404, 'static path traversal blocked');

  console.log('Signup + login');
  const client = new Agent(base);
  const tech = new Agent(base);
  const tech2 = new Agent(base);
  const client2 = new Agent(base);
  const admin = new Agent(base);

  const signup = async (a, role, name, email) => {
    a.token = null;
    await a.csrf('/signup');
    return a.post('/signup', { role, name, email, password: 'password123', phone: '555-0100' }, '/signup');
  };

  r = await signup(client, 'client', 'Acme Dispatch', 'client@test.local');
  eq(r.status, 303, 'client signs up');
  eq((await signup(tech, 'tech', 'Tina Tech', 'tina@test.local')).status, 303, 'technician signs up');
  eq((await signup(tech2, 'tech', 'Tom Tech', 'tom@test.local')).status, 303, 'second technician signs up');
  eq((await signup(client2, 'client', 'Other Co', 'other@test.local')).status, 303, 'second client signs up');
  r = await signup(new Agent(base), 'client', 'Dup', 'client@test.local');
  eq(r.status, 400, 'duplicate email rejected');
  for (const a of [client, tech, tech2, client2]) a.token = null;

  admin.token = null;
  await admin.csrf('/login');
  r = await admin.post('/login', { email: 'admin@test.local', password: 'admin-pass-123' }, '/login');
  eq(r.status, 303, 'admin logs in');
  admin.token = null;

  console.log('Technician profile + verification');
  for (const [a, rate] of [[tech, '45'], [tech2, '30']]) {
    a.token = null;
    r = await a.post('/profile', {
      name: a === tech ? 'Tina Tech' : 'Tom Tech',
      phone: '555-0101',
      headline: 'Field tech',
      bio: 'Experienced',
      city: 'Boston',
      state: 'MA',
      hourly_rate: rate,
      skills: ['1', '2'],
    }, '/profile');
    eq(r.status, 303, 'technician saves profile');
    a.token = null;
  }

const testAdminId = await idOf('admin@test.local');
const adminNotes = (await one(
  'SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1',
  [testAdminId]
)).n;
ok(adminNotes >= 2, 'admin notified that profiles are ready');

  // Create a job and confirm an unverified tech cannot bid
  console.log('Work order lifecycle');
  client.token = null;
  r = await client.post('/work-orders', {
    title: '<script>alert(1)</script> Printer setup',
    category_id: '12',
    description: 'Install and configure a network printer.',
    city: 'Boston',
    state: 'MA',
    rate: '50',
    start_date: '2026-11-15',
    tasks: 'Arrive on site\nInstall printer\nTest and hand over',
    intent: 'publish',
  }, '/work-orders/new');
  client.token = null;
  eq(r.status, 303, 'client publishes a work order');
  const woId = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);
  const detail = await client.get(`/work-orders/${woId}`);
  ok(!detail.text.includes('<script>alert(1)</script>') && detail.text.includes('&lt;script&gt;'), 'user-supplied HTML is escaped');
  eq((await one('SELECT COUNT(*)::int AS n FROM tasks WHERE work_order_id = $1', [woId])).n, 3, 'three tasks created from the checklist');

  tech.token = null;
  r = await tech.post(`/work-orders/${woId}/apply`, { proposed_rate: '48', message: 'Available' }, '/jobs');
  tech.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM applications WHERE work_order_id = $1', [woId])).n, 0, 'unverified technician cannot bid');

  for (const email of ['tina@test.local', 'tom@test.local']) {
    admin.token = null;
    r = await admin.post(`/admin/users/${await idOf(email)}/verify`, {}, '/admin');
    admin.token = null;
    eq(r.status, 303, `admin verifies ${email}`);
  }
  eq((await tech.get('/jobs')).text.includes('Printer setup'), true, 'verified technician sees the open job');

  tech.token = null;
  r = await tech.post(`/work-orders/${woId}/apply`, { proposed_rate: '48', message: 'Available this week' }, '/jobs');
  tech.token = null;
  eq(r.status, 303, 'technician bids');

  tech.token = null;
  r = await tech.post(`/work-orders/${woId}/apply`, { proposed_rate: '40' }, '/jobs');
  tech.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM applications WHERE work_order_id = $1', [woId])).n, 1, 'duplicate bid is not created');

  tech2.token = null;
  r = await tech2.post(`/work-orders/${woId}/apply`, { proposed_rate: '35', message: 'Cheaper' }, '/jobs');
  tech2.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM applications WHERE work_order_id = $1', [woId])).n, 2, 'second technician bids');
  ok((await client.get(`/work-orders/${woId}`)).text.includes('Tina Tech'), 'client sees bids');

  console.log('Messaging + access control');
  const tinaId = await idOf('tina@test.local');
  const tomId = await idOf('tom@test.local');

  client.token = null;
  r = await client.post(`/work-orders/${woId}/message`, { to: String(tinaId), body: 'Can you start Monday?' }, `/work-orders/${woId}`);
  client.token = null;
  eq(r.status, 303, 'client messages a bidder');
  ok((await tech.get(`/work-orders/${woId}`)).text.includes('Can you start Monday?'), 'technician sees their message');
  ok(!(await tech2.get(`/work-orders/${woId}`)).text.includes('Can you start Monday?'), "other bidder cannot see someone else's thread");

  tech2.token = null;
  r = await tech2.post(`/work-orders/${woId}/message`, { body: 'hi' }, `/work-orders/${woId}`);
  tech2.token = null;
  eq(r.status, 303, 'bidder can message the client');
  eq((await client2.get(`/work-orders/${woId}`)).status, 404, "another client cannot open someone else's work order");

  client2.token = null;
  eq((await client2.post(`/work-orders/${woId}/cancel`, {}, '/client')).status, 404, "another client cannot cancel it");
  client2.token = null;
  eq((await tech.get('/admin')).status, 403, 'technician cannot open admin');
  eq((await client.get('/jobs')).status, 403, 'client cannot open the technician job board');

  console.log('Assignment + completion');
  const appId = (await one('SELECT id FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [woId, tinaId])).id;
  const tinaContactBefore = (await client.get(`/contractors/${tinaId}`)).text;
  ok(tinaContactBefore.includes('tina@test.local'), 'client can view technician contact before assignment');
  ok(tinaContactBefore.includes('555-0101'), 'client can view technician phone before assignment');

  client.token = null;
  r = await client.post(`/work-orders/${woId}/accept/${appId}`, {}, `/work-orders/${woId}`);
  client.token = null;
  eq(r.status, 303, 'client assigns the technician');

  const row = await one('SELECT status, assigned_tech_id, rate FROM work_orders WHERE id = $1 LIMIT 1', [woId]);
  eq(row.status, 'running', 'work order is running');
  eq(row.assigned_tech_id, tinaId, 'assigned to the chosen technician');
  eq(Number(row.rate), 48, 'rate updated to the accepted bid');
  eq((await one("SELECT status FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1", [woId, tomId])).status, 'rejected', 'other bid auto-declined');
  ok((await client.get(`/contractors/${tinaId}`)).text.includes('tina@test.local'), 'technician contact remains visible after assignment');
  ok((await tech.get(`/work-orders/${woId}`)).text.includes('client@test.local'), 'assigned technician sees client contact');
  ok(!(await tech2.get(`/work-orders/${woId}`)).text.includes('client@test.local'), 'rejected technician does not see client contact');

  const tasks = await all('SELECT id FROM tasks WHERE work_order_id = $1 ORDER BY id', [woId]);
  tech2.token = null;
  eq((await tech2.post(`/work-orders/${woId}/tasks/${tasks[0].id}/toggle`, {}, '/jobs')).status, 403, 'non-assigned technician cannot toggle tasks');
  tech2.token = null;

  client.token = null;
  r = await client.post(`/work-orders/${woId}/complete`, {}, `/work-orders/${woId}`);
  client.token = null;
  eq((await one('SELECT status FROM work_orders WHERE id = $1 LIMIT 1', [woId])).status, 'running', 'cannot complete with open tasks');

  for (const t of tasks) {
    tech.token = null;
    await tech.post(`/work-orders/${woId}/tasks/${t.id}/toggle`, {}, '/tech');
  }
  tech.token = null;
  eq((await one('SELECT COALESCE(SUM(done), 0)::int AS n FROM tasks WHERE work_order_id = $1', [woId])).n, 3, 'technician completes all tasks');

  client.token = null;
  r = await client.post(`/work-orders/${woId}/complete`, {}, `/work-orders/${woId}`);
  client.token = null;
  eq((await one('SELECT status FROM work_orders WHERE id = $1 LIMIT 1', [woId])).status, 'completed', 'client completes the work order');

  client.token = null;
  r = await client.post(`/work-orders/${woId}/review`, { rating: '5', comment: 'Great job' }, `/work-orders/${woId}`);
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM reviews WHERE work_order_id = $1', [woId])).n, 1, 'review saved');

  client.token = null;
  r = await client.post(`/work-orders/${woId}/review`, { rating: '1', comment: 'again' }, `/work-orders/${woId}`);
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM reviews WHERE work_order_id = $1', [woId])).n, 1, 'second review blocked');

  ok((await client.get('/contractors')).text.includes('Tina Tech'), 'verified technician appears in search with rating');
  ok((await tech.get('/notifications')).text.includes('assigned'), 'technician was notified of assignment');

  console.log('Other client flows');
  client.token = null;
  r = await client.post('/work-orders', { title: 'Draft job', category_id: '1', description: 'x', city: 'Austin', state: 'TX', intent: 'draft' }, '/work-orders/new');
  client.token = null;
  const draftId = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);
  eq((await tech.get(`/work-orders/${draftId}`)).status, 404, 'drafts are hidden from technicians');

  client.token = null;
  r = await client.post('/work-orders', { title: '', category_id: '1', description: 'x', city: 'Austin', state: 'TX', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  eq(r.status, 400, 'invalid work order is rejected');

  client.token = null;
  r = await client.post(`/contractors/${tinaId}/save`, {}, '/contractors');
  client.token = null;
  ok((await client.get('/saved')).text.includes('Tina Tech'), 'client can save a technician');

  client.token = null;
  r = await client.post(`/work-orders/${draftId}/cancel`, {}, '/client');
  client.token = null;
  eq((await one('SELECT status FROM work_orders WHERE id = $1 LIMIT 1', [draftId])).status, 'cancelled', 'client can cancel a draft');
  ok((await client.get('/client')).text.includes('Total work orders'), 'client dashboard renders');
  ok((await tech.get('/tech')).text.includes('Completed jobs'), 'technician dashboard renders');
  ok((await admin.get('/admin/users')).text.includes('Tina Tech'), 'admin user list renders');
  ok((await admin.get('/admin/work-orders')).text.includes('Printer setup'), 'admin work order list renders');

  r = await admin.get('/contractors?q=Tina');
  eq(r.status, 200, 'admin can open technician search directory');
  ok(r.text.includes('Find the right technician') && r.text.includes('Tina Tech'), 'admin technician directory supports keyword search');
  ok(r.text.includes('href="/contractors"') && r.text.includes('Find technicians'), 'admin sidebar includes technician search');

  r = await admin.get('/admin/work-orders?q=Printer%20setup&city=Boston&state=MA&status=completed');
  eq(r.status, 200, 'admin refined work order search renders');
  ok(r.text.includes('Printer setup') && r.text.includes('Boston, MA'), 'admin work order filters match keyword, city, state and status');

  console.log('Suspension + login throttling');
  admin.token = null;
  r = await admin.post(`/admin/users/${tomId}/suspend`, {}, '/admin');
  admin.token = null;
  eq((await one('SELECT status FROM users WHERE id = $1 LIMIT 1', [tomId])).status, 'suspended', 'admin suspends a user');
  eq((await tech2.get('/jobs')).status, 303, 'suspended user is logged out immediately');

  const brute = new Agent(base);
  let last;
  for (let i = 0; i < 11; i++) {
    brute.token = null;
    last = await brute.post('/login', { email: 'nobody@test.local', password: 'wrong' + i }, '/login');
  }
  eq(last.status, 429, 'repeated failed logins are throttled');

  console.log('FSN-style features');
  admin.token = null;
  r = await admin.post(`/admin/users/${tomId}/activate`, {}, '/admin');
  admin.token = null;
  tech2.token = null;
  await tech2.csrf('/login');
  r = await tech2.post('/login', { email: 'tom@test.local', password: 'password123' }, '/login');
  tech2.token = null;
  eq(r.status, 303, 'reactivated technician can log in again');

  // every page renders for every role
  const pages = {
    client: ['/client', '/work-orders', '/drafts', '/templates', '/assignments', '/offers', '/invitations', '/changes?kind=schedule', '/changes?kind=budget',
      '/blocked', '/saved', '/reviews', '/messages', '/notifications', '/contractors', '/work-orders/new', '/account'],
    tech: ['/tech', '/jobs', '/assignments', '/applications', '/offers', '/invitations', '/changes?kind=schedule', '/changes?kind=budget', '/reviews', '/messages', '/notifications', '/profile', '/account'],
    admin: ['/admin', '/admin/users', '/admin/work-orders', '/notifications', '/account'],
  };
  const agents = { client, tech, admin };
  for (const [role, list] of Object.entries(pages)) {
    for (const p of list) {
      const res = await agents[role].get(p);
      assert.equal(res.status, 200, `${role} ${p} returned ${res.status}`);
      assert.ok(!/Something went wrong/.test(res.text), `${role} ${p} hit an error page`);
    }
    ok(true, `all ${list.length} ${role} pages render`);
  }
  ok((await anon.get('/')).text.includes('Post a work order'), 'landing page renders for visitors');

  // templates + drafts
  client.token = null;
  r = await client.post('/work-orders', { title: 'Template job', category_id: '1', description: 'Standard visit', city: 'Austin', state: 'TX', rate: '40', rate_type: 'fixed', intent: 'template', tasks: 'One\nTwo' }, '/work-orders/new');
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM templates')).n, 1, 'work order saved as a template');
  const tplId = (await one('SELECT id FROM templates ORDER BY id DESC LIMIT 1')).id;
  ok((await client.get(`/work-orders/new?template=${tplId}`)).text.includes('Template job'), 'new work order is pre-filled from a template');

  client.token = null;
  r = await client.post('/work-orders', { title: 'Throwaway draft', category_id: '1', description: 'x', city: 'Austin', state: 'TX', intent: 'draft' }, '/work-orders/new');
  client.token = null;
  const delDraft = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);
  ok((await client.get('/drafts')).text.includes('Throwaway draft'), 'drafts page lists drafts');

  client.token = null;
  r = await client.post(`/work-orders/${delDraft}/delete`, {}, '/drafts');
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM work_orders WHERE id = $1', [delDraft])).n, 0, 'draft can be deleted');

  // invitation -> bid
  client.token = null;
  r = await client.post('/work-orders', { title: 'Invite job', category_id: '2', description: 'Needs a tech', city: 'Boston', state: 'MA', rate: '50', start_date: '2026-12-01', tasks: 'Do it', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  const inviteWo = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);

  client.token = null;
  r = await client.post(`/contractors/${tinaId}/invite`, { work_order_id: String(inviteWo), message: 'Please bid' }, '/contractors');
  client.token = null;
  eq((await one('SELECT status FROM invitations WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [inviteWo, tinaId])).status, 'pending', 'client invites a technician');
  ok((await tech.get('/invitations')).text.includes('Invite job'), 'technician sees the invitation');

  tech.token = null;
  r = await tech.post(`/work-orders/${inviteWo}/apply`, { proposed_rate: '50', message: 'On it' }, '/jobs');
  tech.token = null;
  eq((await one('SELECT status FROM invitations WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [inviteWo, tinaId])).status, 'accepted', 'bidding marks the invitation accepted');

  // offer -> accept (starts the job)
  client.token = null;
  r = await client.post('/work-orders', { title: 'Offer job', category_id: '2', description: 'Direct offer', city: 'Boston', state: 'MA', rate: '60', tasks: 'Go', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  const offerWo = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);

  client.token = null;
  r = await client.post(`/contractors/${tomId}/offer`, { work_order_id: String(offerWo), rate: '55', message: 'Take it?' }, '/contractors');
  client.token = null;
  eq((await one('SELECT status FROM offers WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [offerWo, tomId])).status, 'pending', 'client sends an offer');

  const offerRow = await one('SELECT id FROM offers WHERE work_order_id = $1 LIMIT 1', [offerWo]);
  tech.token = null;
  r = await tech.post(`/offers/${offerRow.id}/accept`, {}, '/offers');
  tech.token = null;
  eq((await one('SELECT assigned_tech_id FROM work_orders WHERE id = $1 LIMIT 1', [offerWo])).assigned_tech_id, null, "another technician can't accept someone else's offer");

  tech2.token = null;
  r = await tech2.post(`/offers/${offerRow.id}/accept`, {}, '/offers');
  tech2.token = null;
  const ow = await one('SELECT status, assigned_tech_id, rate FROM work_orders WHERE id = $1 LIMIT 1', [offerWo]);
  eq(ow.status, 'running', 'accepting an offer starts the job');
  eq(ow.assigned_tech_id, tomId, 'offer assigns the technician');
  eq(Number(ow.rate), 55, 'offer rate becomes the job rate');
  eq((await one('SELECT status FROM offers WHERE id = $1 LIMIT 1', [offerRow.id])).status, 'accepted', 'offer is marked accepted');

  // schedule + budget change requests (client asks, technician answers; and the reverse)
  client.token = null;
  r = await client.post(`/work-orders/${offerWo}/changes`, { kind: 'schedule', new_value: '2026-12-15', reason: 'Site not ready' }, `/work-orders/${offerWo}`);
  client.token = null;
  eq((await one("SELECT COUNT(*)::int AS n FROM change_requests WHERE work_order_id = $1 AND status = 'pending'", [offerWo])).n, 1, 'client requests a schedule change');

  client.token = null;
  r = await client.post(`/work-orders/${offerWo}/changes`, { kind: 'schedule', new_value: '2026-12-20' }, `/work-orders/${offerWo}`);
  client.token = null;
  eq((await one("SELECT COUNT(*)::int AS n FROM change_requests WHERE work_order_id = $1 AND kind = 'schedule'", [offerWo])).n, 1, 'only one pending change per kind');

  const crId = (await one("SELECT id FROM change_requests WHERE work_order_id = $1 AND kind = 'schedule' LIMIT 1", [offerWo])).id;
  client.token = null;
  r = await client.post(`/changes/${crId}/approve`, {}, '/client');
  client.token = null;
  eq((await one('SELECT status FROM change_requests WHERE id = $1 LIMIT 1', [crId])).status, 'pending', 'requester cannot approve their own change');

  tech2.token = null;
  r = await tech2.post(`/changes/${crId}/approve`, {}, '/changes');
  tech2.token = null;
  eq((await one('SELECT start_date FROM work_orders WHERE id = $1 LIMIT 1', [offerWo])).start_date, '2026-12-15', 'approved schedule change is applied');

  tech2.token = null;
  r = await tech2.post(`/work-orders/${offerWo}/changes`, { kind: 'budget', new_value: '65', reason: 'More hours' }, `/work-orders/${offerWo}`);
  tech2.token = null;
  const crB = (await one("SELECT id FROM change_requests WHERE work_order_id = $1 AND kind = 'budget' LIMIT 1", [offerWo])).id;

  tech.token = null;
  eq((await tech.post(`/changes/${crB}/approve`, {}, '/changes')).status, 404, 'uninvolved technician cannot answer a change');
  tech.token = null;

  client.token = null;
  r = await client.post(`/changes/${crB}/decline`, {}, '/changes');
  client.token = null;
  eq(Number((await one('SELECT rate FROM work_orders WHERE id = $1 LIMIT 1', [offerWo])).rate), 55, 'declined budget change leaves the rate alone');
  ok((await client.get('/changes?kind=budget')).text.includes('Declined'), 'budget changes page shows the outcome');

  // blocking
  const inviteApp = await one('SELECT id FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [inviteWo, tinaId]);
  client.token = null;
  r = await client.post(`/work-orders/${inviteWo}/accept/${inviteApp.id}`, {}, '/client');
  client.token = null;

  client.token = null;
  r = await client.post('/work-orders', { title: 'After block', category_id: '1', description: 'x', city: 'Austin', state: 'TX', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  const blockWo = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);

  tech.token = null;
  await tech.post(`/work-orders/${blockWo}/apply`, { proposed_rate: '30' }, '/jobs');
  tech.token = null;
  eq((await one("SELECT COUNT(*)::int AS n FROM applications WHERE work_order_id = $1 AND status = 'pending'", [blockWo])).n, 1, 'bid placed before the block');

  client.token = null;
  r = await client.post(`/contractors/${tinaId}/block`, {}, '/contractors');
  client.token = null;
  eq((await one('SELECT status FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [blockWo, tinaId])).status, 'rejected', 'blocking rejects the pending bid');
  ok(!(await client.get('/contractors')).text.includes('Tina Tech'), 'blocked technician is hidden from search');
  ok((await client.get('/blocked')).text.includes('Tina Tech'), 'blocked list shows them');
  ok(!(await tech.get('/jobs')).text.includes('After block'), "blocked technician no longer sees the client's jobs");
  eq((await tech.get(`/work-orders/${blockWo}`)).status, 404, 'blocked technician cannot open the work order');

  tech.token = null;
  await tech.post(`/work-orders/${blockWo}/apply`, { proposed_rate: '30' }, '/jobs');
  tech.token = null;
  eq((await one("SELECT COUNT(*)::int AS n FROM applications WHERE work_order_id = $1 AND status = 'pending'", [blockWo])).n, 0, 'blocked technician cannot bid');

  client.token = null;
  r = await client.post(`/contractors/${tinaId}/unblock`, {}, '/blocked');
  client.token = null;
  ok((await client.get('/contractors')).text.includes('Tina Tech'), 'unblocking brings them back');

  // quick view partial, account settings
  const partial = await client.get(`/contractors/${tinaId}?partial=1`);
  ok(partial.status === 200 && !partial.text.includes('<html') && partial.text.includes('Tina Tech'), 'quick view returns a fragment without the page shell');

  client.token = null;
  r = await client.post('/account', { name: 'Acme Dispatch Inc', company: 'Acme', phone: '555-0199', avatar_data: 'data:image/png;base64,AAAA' }, '/account');
  client.token = null;
  eq((await one("SELECT name FROM users WHERE email = 'client@test.local' LIMIT 1")).name, 'Acme Dispatch Inc', 'account details save');
  eq((await one("SELECT avatar FROM users WHERE email = 'client@test.local' LIMIT 1")).avatar, null, 'a fake image is not stored as an avatar');

  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64');
  client.token = null;
  await client.post('/account', { name: 'Acme Dispatch Inc', avatar_data: png }, '/account');
  client.token = null;
  const av = await fetch(`${base}/avatar/${await idOf('client@test.local')}`, { headers: { cookie: client.cookie } });
  eq(av.headers.get('content-type'), 'image/png', 'a valid uploaded avatar is served');

  const svgAv = await fetch(`${base}/avatar/${tinaId}`, { headers: { cookie: client.cookie } });
  eq(svgAv.headers.get('content-type'), 'image/svg+xml', 'users without a photo get a generated initials avatar');
  eq((await fetch(`${base}/avatar/${tinaId}`)).status, 404, 'avatars are not served to logged-out visitors');

  client.token = null;
  r = await client.post('/account/password', { current: 'wrong-one', password: 'newpassword1' }, '/account');
  client.token = null;
  ok(r.text.includes('current password is incorrect'), 'password change requires the current password');

  client.token = null;
  r = await client.post('/account/password', { current: 'password123', password: 'newpassword1' }, '/account');
  client.token = null;
  const relog = new Agent(base);
  await relog.csrf('/login');
  eq((await relog.post('/login', { email: 'client@test.local', password: 'newpassword1' }, '/login')).status, 303, 'new password works');

  console.log('Escrow ledger');
  client.token = null;
  r = await client.post('/work-orders', { title: 'Escrow job', category_id: '1', description: 'Fixed price work', city: 'Austin', state: 'TX', rate: '200', rate_type: 'fixed', budget: '250', tasks: 'Only task', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  const escWo = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);

  tech.token = null;
  await tech.post(`/work-orders/${escWo}/apply`, { proposed_rate: '200' }, '/jobs');
  tech.token = null;
  const escApp = (await one('SELECT id FROM applications WHERE work_order_id = $1 AND tech_id = $2 LIMIT 1', [escWo, tinaId])).id;

  client.token = null;
  await client.post(`/work-orders/${escWo}/accept/${escApp}`, {}, '/client');
  client.token = null;
  const pay = await one('SELECT amount, status FROM payments WHERE work_order_id = $1 LIMIT 1', [escWo]);
  ok(pay && Number(pay.amount) === 250 && pay.status === 'held', 'assigning holds the budget in escrow');
  ok((await client.get('/payments')).text.includes('Held in escrow'), 'client payments page shows the hold');
  ok((await tech.get('/payments')).text.includes('Held in escrow'), 'technician sees the held amount');

  client.token = null;
  await client.post(`/work-orders/${escWo}/changes`, { kind: 'budget', new_value: '300' }, `/work-orders/${escWo}`);
  client.token = null;
  const escCr = (await one("SELECT id FROM change_requests WHERE work_order_id = $1 AND kind = 'budget' LIMIT 1", [escWo])).id;

  tech.token = null;
  await tech.post(`/changes/${escCr}/approve`, {}, '/changes');
  tech.token = null;
  eq(Number((await one('SELECT amount FROM payments WHERE work_order_id = $1 LIMIT 1', [escWo])).amount), 300, 'approved budget change updates the escrow amount');

  const escTask = (await one('SELECT id FROM tasks WHERE work_order_id = $1 LIMIT 1', [escWo])).id;
  tech.token = null;
  await tech.post(`/work-orders/${escWo}/tasks/${escTask}/toggle`, {}, '/tech');
  tech.token = null;

  client.token = null;
  await client.post(`/work-orders/${escWo}/complete`, {}, `/work-orders/${escWo}`);
  client.token = null;
  eq((await one('SELECT status FROM payments WHERE work_order_id = $1 LIMIT 1', [escWo])).status, 'released', 'completing the job releases the payment');

  // cancel path refunds
  client.token = null;
  r = await client.post('/work-orders', { title: 'Refund job', category_id: '1', description: 'x', city: 'Austin', state: 'TX', rate: '90', rate_type: 'fixed', intent: 'publish' }, '/work-orders/new');
  client.token = null;
  const refWo = Number(/\/work-orders\/(\d+)/.exec(r.location)[1]);

  tech.token = null;
  await tech.post(`/work-orders/${refWo}/apply`, { proposed_rate: '90' }, '/jobs');
  tech.token = null;
  const refApp = (await one('SELECT id FROM applications WHERE work_order_id = $1 LIMIT 1', [refWo])).id;

  client.token = null;
  await client.post(`/work-orders/${refWo}/accept/${refApp}`, {}, '/client');
  client.token = null;
  await client.post(`/work-orders/${refWo}/cancel`, {}, '/client');
  client.token = null;
  eq((await one('SELECT status FROM payments WHERE work_order_id = $1 LIMIT 1', [refWo])).status, 'refunded', 'cancelling refunds the escrow');

  // payment accounts: names only
  client.token = null;
  r = await client.post('/payments/accounts', { label: 'Company bank account', kind: 'bank' }, '/payments');
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM payment_accounts')).n, 1, 'payment account can be added');

  client.token = null;
  r = await client.post('/payments/accounts', { label: '4111 1111 1111 1111', kind: 'card' }, '/payments');
  client.token = null;
  eq((await one('SELECT COUNT(*)::int AS n FROM payment_accounts')).n, 1, 'card-number-looking labels are rejected');

  ok((await client.get('/client')).text.includes('Escrow balance'), 'dashboard shows escrow and spend');

  console.log(`\nAll ${passed} checks passed.`);
  app.server.close();
  await closeDb();
  process.exit(0);
})().catch(async (e) => {
  console.error('\nFAILED:', e.message);
  console.error(e.stack ? e.stack.split('\n').slice(1, 4).join('\n') : '');
  await closeDb().catch(() => {});
  process.exit(1);
});