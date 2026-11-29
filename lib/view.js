'use strict';
// Tiny auto-escaping template system: html`<p>${userText}</p>`.
// Interpolated values are escaped unless they came from html`` or raw().

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const raw = (s) => new Raw(String(s));

function esc(v) {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
}

function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += render(vals[i]) + strings[i + 1];
  return new Raw(out);
}

const BRAND = process.env.BRAND_NAME || 'FieldLink';

// ---------------------------------------------------------------- formatting
const money = (n) =>
  n === null || n === undefined || n === '' ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const rateLabel = (rate, type = 'hourly') =>
  rate === null || rate === undefined || rate === '' ? 'Open rate' : money(rate) + (type === 'fixed' ? ' fixed' : '/hr');

const fmtDate = (s) => (s ? String(s).slice(0, 10) : '—');
const fmtDateTime = (s) => (s ? String(s).slice(0, 16).replace('T', ' ') : '—');

function parseTs(s) {
  if (!s) return NaN;
  const str = String(s);
  return Date.parse(str.includes('T') ? str : str.replace(' ', 'T') + 'Z');
}

// "5 hours ago" style relative time for Postgres or ISO timestamps.
function ago(s) {
  const t = parseTs(s);
  if (Number.isNaN(t)) return '—';
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  const unit = (n, name) => `${n} ${name}${n === 1 ? '' : 's'} ago`;
  if (sec < 60) return 'just now';
  if (sec < 3600) return unit(Math.floor(sec / 60), 'minute');
  if (sec < 86400) return unit(Math.floor(sec / 3600), 'hour');
  if (sec < 86400 * 30) return unit(Math.floor(sec / 86400), 'day');
  return fmtDate(s);
}

const ticketId = (id) => 'WO-' + String(id).padStart(4, '0');

// ---------------------------------------------------------------- icons
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  dollar: '<path d="M12 3v18M16.5 7.5C16 6 14.4 5 12 5s-4.5 1.2-4.5 3.2c0 4.3 9 2.2 9 6.6 0 2-2 3.2-4.5 3.2s-4.2-1-4.8-2.7"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5c2 .7 3.5 2.4 3.5 5.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  bell: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 21h4"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  logout: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.2 8 8 9 4.8-1 8-4.5 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  swap: '<path d="M4 9a8 8 0 0 1 14-3l2 2M20 15a8 8 0 0 1-14 3l-2-2M20 4v4h-4M4 20v-4h4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  tool: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.3"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};

const icon = (name, cls = '') =>
  raw(`<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`);

const SPRITE = raw(`<svg class="sprite" width="0" height="0" aria-hidden="true" focusable="false">${Object.entries(ICONS)
  .map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${v}</symbol>`).join('')}</svg>`);

// ---------------------------------------------------------------- components
const STATUS_LABEL = {
  draft: 'Draft', open: 'Open', running: 'Running', completed: 'Completed', cancelled: 'Cancelled',
  pending: 'Pending', accepted: 'Accepted', rejected: 'Declined', withdrawn: 'Withdrawn',
  declined: 'Declined', approved: 'Approved',
};
const badge = (status) =>
  html`<span class="badge b-${status}">${STATUS_LABEL[status] || status}</span>`;

const stars = (avg, n) =>
  n ? html`<span class="stars" title="${Number(avg).toFixed(1)} of 5">${icon('star', 'i-sm')}${Number(avg).toFixed(1)}</span> <span class="muted">(${n})</span>`
    : html`<span class="muted">No reviews yet</span>`;

// Items separated by a CSS rule instead of typed punctuation.
const meta = (...items) => html`<span class="meta">${items.filter((x) => x !== null && x !== undefined && x !== '' && x !== false).map((x) => html`<span>${x}</span>`)}</span>`;

const avatar = (userId, cls = '') => html`<img class="avatar ${cls}" src="/avatar/${userId}" alt="" loading="lazy" width="40" height="40">`;

const place = (city, state) => [city, state].filter(Boolean).join(', ');

// The signature element: a work ticket. A stripe on its left edge carries the status colour.
function ticket(w, { quick = false, foot = '', href = null, plain = false } = {}) {
  const loc = place(w.city, w.state);
  const inner = html`
    <span class="t-top"><span class="t-id">${ticketId(w.id)}</span>${w.status ? badge(w.status) : ''}</span>
    <span class="t-title">${w.title}</span>
    <span class="t-meta">
      ${loc ? html`<span>${icon('pin', 'i-sm')}${loc}</span>` : ''}
      ${w.start_date ? html`<span>${icon('calendar', 'i-sm')}${fmtDate(w.start_date)}</span>` : ''}
      ${w.category ? html`<span>${icon('layers', 'i-sm')}${w.category}</span>` : ''}
    </span>
    <span class="t-foot"><span class="rate">${rateLabel(w.rate, w.rate_type)}</span><span>${foot}</span></span>`;
  // `plain` renders a non-interactive ticket (used for the sample board on the landing page).
  if (plain) return html`<div class="ticket s-${w.status}">${inner}</div>`;
  return html`<a class="ticket s-${w.status}" href="${href || '/work-orders/' + w.id}" ${quick ? raw('data-quick') : ''}>${inner}</a>`;
}

const empty = (title, text, action) => html`<div class="empty"><h3>${title}</h3><p class="muted">${text}</p>${action || ''}</div>`;

// ---------------------------------------------------------------- navigation
function navGroups(ctx) {
  const c = ctx.counts;
  const role = ctx.user.role;
  if (role === 'client') {
    return [
      [null, [['/client', 'grid', 'Dashboard'], ['/assignments', 'clipboard', 'Assignments'], ['/changes?kind=schedule', 'calendar', 'Schedule changes', c.changes_schedule], ['/changes?kind=budget', 'dollar', 'Budget changes', c.changes_budget]]],
      ['Work orders', [['/work-orders', 'briefcase', 'Work orders'], ['/drafts', 'edit', 'Drafts'], ['/templates', 'file', 'Templates']]],
      ['Track', [['/offers', 'send', 'Offers'], ['/invitations', 'mail', 'Invitations'], ['/notifications', 'bell', 'Notifications', c.notifications], ['/messages', 'message', 'Messages', c.messages]]],
      ['Technicians', [['/contractors', 'search', 'Find technicians'], ['/contractors?view=saved', 'bookmark', 'Saved profiles'], ['/blocked', 'ban', 'Blocked profiles'], ['/reviews', 'star', 'Reviews']]],
      ['Money', [['/payments', 'dollar', 'Payments']]],
    ];
  }
  if (role === 'tech') {
    return [
      [null, [['/tech', 'grid', 'Dashboard'], ['/jobs', 'search', 'Find work'], ['/assignments', 'clipboard', 'Assignments']]],
      ['My work', [['/applications', 'briefcase', 'My bids'], ['/offers', 'send', 'Offers', c.offers], ['/invitations', 'mail', 'Invitations', c.invitations]]],
      ['Changes', [['/changes?kind=schedule', 'calendar', 'Schedule changes', c.changes_schedule], ['/changes?kind=budget', 'dollar', 'Budget changes', c.changes_budget]]],
      ['Track', [['/notifications', 'bell', 'Notifications', c.notifications], ['/messages', 'message', 'Messages', c.messages], ['/reviews', 'star', 'Reviews'], ['/payments', 'dollar', 'Payments']]],
      ['Me', [['/profile', 'user', 'My profile']]],
    ];
  }
  return [
    [null, [['/admin', 'grid', 'Overview'], ['/contractors', 'search', 'Find technicians'], ['/admin/users', 'users', 'Users'], ['/admin/work-orders', 'briefcase', 'Work orders']]],
    ['Track', [['/notifications', 'bell', 'Notifications', c.notifications]]],
  ];
}

function sidebar(ctx) {
  const path = ctx.url.pathname;
  const full = path + ctx.url.search;
  const active = (href) => {
    const [p, q] = href.split('?');
    if (q) return full.startsWith(href);
    if (['/client', '/tech', '/admin'].includes(p)) return path === p;
    return path === p || path.startsWith(p + '/');
  };
  return html`${navGroups(ctx).map(([heading, items]) => html`
    <div class="nav-group">
      ${heading ? html`<div class="nav-h">${heading}</div>` : ''}
      ${items.map(([href, ic, label, n]) => html`<a class="nav-a ${active(href) ? 'on' : ''}" href="${href}">${icon(ic)}<span>${label}</span>${n ? html`<span class="pill">${n}</span>` : ''}</a>`)}
    </div>`)}`;
}

const THEMES = [['light', 'Light'], ['classic', 'Classic'], ['black', 'Dark black'], ['navy', 'Navy blue'], ['grey', 'Dark grey']];
// The picker appears in the header; the drawer and public footer get their own copies on small screens,
// so each copy needs its own id. All copies share the .theme class, which app.js keeps in sync.
const themePicker = (id = 'theme') => html`<label class="theme"><span class="sr">Theme</span>
  <select id="${id}" aria-label="Theme">${THEMES.map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select></label>`;

const brandMark = html`<span class="mark" aria-hidden="true"></span>`;

async function loadCounts(ctx) {
  const { db, user } = ctx;
  const c = ctx.counts;
  if (user.role === 'tech') {
    const oRes = await db.query("SELECT COUNT(*)::int AS n FROM offers WHERE tech_id = $1 AND status = 'pending'", [user.id]);
    const iRes = await db.query("SELECT COUNT(*)::int AS n FROM invitations WHERE tech_id = $1 AND status = 'pending'", [user.id]);
    c.offers = oRes.rows[0]?.n || 0;
    c.invitations = iRes.rows[0]?.n || 0;
  }
  if (user.role === 'client' || user.role === 'tech') {
    const crRes = await db.query(
      `SELECT cr.kind, COUNT(*)::int AS n
       FROM change_requests cr
       JOIN work_orders w ON w.id = cr.work_order_id
       WHERE cr.status = 'pending' AND cr.requested_by <> $1 AND (w.client_id = $2 OR w.assigned_tech_id = $3)
       GROUP BY cr.kind`,
      [user.id, user.id, user.id]
    );
    for (const r of crRes.rows) c['changes_' + r.kind] = r.n;
  }
}

async function layout(ctx, title, body) {
  if (ctx.query.partial === '1' && ctx.req.method === 'GET') return html`<div class="qv">${body}</div>`;
  const flash = ctx._flash !== undefined ? ctx._flash : await ctx.takeFlash();
  const u = ctx.user;
  const flashEl = flash ? html`<div class="flash flash-${flash.type}" role="status">${flash.msg}</div>` : '';
  const head = html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | ${BRAND}</title>
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75..125,500..900&family=Instrument+Sans:wght@400..700&display=swap">
<link rel="stylesheet" href="/static/style.css">
<script src="/static/theme.js"></script>`;

  if (!u) {
    return html`<!doctype html><html lang="en"><head>${head}</head>
<body class="public">${SPRITE}
<header class="pub-top">
  <a class="brand" href="/">${brandMark}${BRAND}</a>
  <nav>
    <a href="/#how">How it works</a>
    <a href="/login">Log in</a>
    <a class="btn btn-sm" href="/signup?role=client">Post a work order</a>
    ${themePicker()}
  </nav>
</header>
<main class="pub-main">${flashEl}${body}</main>
<footer class="pub-foot"><span>${BRAND}</span><span class="muted">On-site IT and field work, matched and tracked in one place.</span>${themePicker('theme-foot')}</footer>
<dialog id="qv"></dialog><script src="/static/app.js" defer></script></body></html>`;
  }

  await loadCounts(ctx);
  const searchAction = u.role === 'client' || u.role === 'admin' ? '/contractors' : '/jobs';
  return html`<!doctype html><html lang="en"><head>${head}</head>
<body class="app">${SPRITE}
<input type="checkbox" id="navtoggle" class="navtoggle" aria-label="Toggle menu">
<aside class="side">
  <a class="brand" href="/">${brandMark}${BRAND}</a>
  <nav>${sidebar(ctx)}</nav>
  <div class="side-theme">${themePicker('theme-drawer')}</div>
  <div class="side-foot">
    <a class="nav-a ${ctx.url.pathname === '/account' ? 'on' : ''}" href="/account">${icon('sliders')}<span>Account settings</span></a>
    <form method="post" action="/logout">${ctx.csrf()}<button class="nav-a nav-btn">${icon('logout')}<span>Log out</span></button></form>
  </div>
</aside>
<label for="navtoggle" class="scrim"></label>
<div class="main">
  <header class="topbar">
    <label for="navtoggle" class="menu-btn" aria-label="Open menu">${icon('menu')}</label>
    <form class="search" method="get" action="${searchAction}" role="search">
      ${icon('search')}<input name="q" placeholder="${u.role === 'client' || u.role === 'admin' ? 'Search technicians' : 'Search jobs'}" aria-label="Search">
    </form>
    <span class="grow"></span>
    ${themePicker()}
    <a class="top-link" href="/notifications">${icon('bell')}<span class="lbl">Notifications</span>${ctx.counts.notifications ? html`<span class="count">${ctx.counts.notifications > 999 ? '999+' : ctx.counts.notifications}</span>` : ''}</a>
    ${u.role !== 'admin' ? html`<a class="top-link" href="/messages">${icon('message')}<span class="lbl">Messages</span>${ctx.counts.messages ? html`<span class="count">${ctx.counts.messages}</span>` : ''}</a>` : ''}
    <a class="me" href="/account">${avatar(u.id, 'avatar-sm')}<span>Hi, ${u.name}</span></a>
  </header>
  <main class="content">${flashEl}${body}</main>
</div>
<dialog id="qv"></dialog><script src="/static/app.js" defer></script></body></html>`;
}

module.exports = {
  html, raw, esc, layout, money, rateLabel, fmtDate, fmtDateTime, ago, ticketId, badge, stars, meta,
  avatar, icon, ticket, empty, place, BRAND, SPRITE, themePicker, brandMark,
};