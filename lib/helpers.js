'use strict';

const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const arr = (v) => (v === undefined ? [] : [].concat(v));

// Parse a positive integer id; returns null if invalid.
function id(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Parse an optional money/number field. Blank -> null; out of range or not a number -> undefined.
function num(v, { min = 0, max = 100000 } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return Math.round(n * 100) / 100;
}

function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;
}

function isDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

function isTime(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

async function notify(db, userId, body, link = null) {
  await db.query(
    'INSERT INTO notifications (user_id, body, link) VALUES ($1, $2, $3)',
    [userId, body, link]
  );
}

const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];

async function categories(db) {
  const res = await db.query('SELECT id, name FROM categories ORDER BY name');
  return res.rows;
}

// Average rating + count for a technician.
async function techRating(db, techId) {
  const res = await db.query(
    'SELECT COALESCE(AVG(rating), 0)::float AS avg, COUNT(*)::int AS n FROM reviews WHERE tech_id = $1',
    [techId]
  );
  return res.rows[0] || { avg: 0, n: 0 };
}

async function isBlocked(db, clientId, techId) {
  const res = await db.query(
    'SELECT 1 FROM blocked_profiles WHERE client_id = $1 AND tech_id = $2 LIMIT 1',
    [clientId, techId]
  );
  return res.rows.length > 0;
}

// SQL fragments shared by the list pages.
const TASK_DONE = '(SELECT COALESCE(SUM(done), 0)::int FROM tasks WHERE work_order_id = w.id)';
const TASK_TOTAL = '(SELECT COUNT(*)::int FROM tasks WHERE work_order_id = w.id)';

const PAGE = 24;
const pageOf = (q) => Math.max(1, Math.min(200, parseInt(q.page, 10) || 1));
const like = (s) => '%' + s.replace(/[\\%_]/g, (c) => '\\' + c) + '%';

module.exports = {
  str, arr, id, num, isEmail, isDate, isTime, notify, US_STATES, categories, techRating, isBlocked,
  TASK_DONE, TASK_TOTAL, PAGE, pageOf, like,
};