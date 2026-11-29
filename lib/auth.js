'use strict';
const crypto = require('node:crypto');

// ---- passwords (scrypt, built in) ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(pw, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// ---- sessions (stored in Postgres) ----
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

async function newSession(db, userId = null) {
  const id = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + SESSION_TTL_MS;
  await db.query(
    'INSERT INTO sessions (id, user_id, csrf, expires) VALUES ($1, $2, $3, $4)',
    [id, userId, csrf, expires]
  );
  return { id, user_id: userId, csrf, flash: null };
}

async function loadSession(db, id) {
  if (!id || !/^[a-f0-9]{64}$/.test(id)) return null;
  const res = await db.query(
    'SELECT * FROM sessions WHERE id = $1 AND expires > $2 LIMIT 1',
    [id, Date.now()]
  );
  return res.rows[0] || null;
}

async function destroySession(db, id) {
  await db.query('DELETE FROM sessions WHERE id = $1', [id]);
}

// Swap the session id on login (prevents session fixation).
async function rotateSession(db, oldId, userId) {
  await destroySession(db, oldId);
  return newSession(db, userId);
}

async function purgeExpired(db) {
  await db.query('DELETE FROM sessions WHERE expires <= $1', [Date.now()]);
}

// ---- login throttling (in memory) ----
const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function throttled(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > WINDOW_MS) return false;
  return rec.count >= MAX_ATTEMPTS;
}
function noteFailure(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > WINDOW_MS) attempts.set(key, { first: now, count: 1 });
  else rec.count++;
}
function clearFailures(key) {
  attempts.delete(key);
}

module.exports = {
  hashPassword, verifyPassword,
  newSession, loadSession, destroySession, rotateSession, purgeExpired,
  throttled, noteFailure, clearFailures,
};