require('dotenv').config();
'use strict';
const crypto = require('node:crypto');
const { initDb } = require('./lib/db');
const { createApp } = require('./lib/app');
const auth = require('./lib/auth');

function buildApp(db, opts = {}) {
  const app = createApp(db, opts);
  require('./routes/public')(app, db);
  require('./routes/workorders')(app, db);
  require('./routes/features')(app, db);
  require('./routes/people')(app, db);
  return app;
}

async function ensureAdmin(db) {
  const email = (process.env.ADMIN_EMAIL || 'admin@example.com').toLowerCase();
  const existing = await db.query(
    'SELECT 1 FROM users WHERE email = $1 LIMIT 1',
    [email]
  );
  if (existing.rows.length > 0) return;

  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  await db.query(
    `INSERT INTO users (role, email, password_hash, name)
     VALUES ('admin', $1, $2, 'Administrator')
     ON CONFLICT (email) DO NOTHING`,
    [email, auth.hashPassword(password)]
  );
}

async function startServer() {
  const db = await initDb();
  await ensureAdmin(db);
  if (typeof auth.purgeExpired === 'function') {
    await auth.purgeExpired(db);
    setInterval(() => {
      auth.purgeExpired(db).catch((err) => console.error('Session cleanup error:', err));
    }, 3600 * 1000).unref();
  }
  const app = buildApp(db, { secureCookies: process.env.NODE_ENV === 'production' });
  const port = Number(process.env.PORT) || 3000;
  await new Promise((resolve) => app.server.listen(port, resolve));
  console.log(`Listening on http://localhost:${port}`);
  return { app, db };
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { buildApp, ensureAdmin, startServer };