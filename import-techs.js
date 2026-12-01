require('dotenv').config();
const crypto = require('crypto');
const { initDb, closeDb } = require('./lib/db');

function cleanName(rawName, cid) {
  if (!rawName) return `Technician ${cid || ''}`.trim();
  return rawName.replace(/\s*\(#?\d+\)\s*$/, '').trim() || `Technician ${cid || ''}`.trim();
}
function parseRate(rawRate) {
  if (!rawRate) return null;
  const m = String(rawRate).replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= 100000 ? n : null;
}
function parseVerified(rawVer) {
  if (!rawVer) return 0;
  const v = String(rawVer).trim().toLowerCase();
  return v === 'yes' || v === 'true' || v === '1' || v === 'verified' ? 1 : 0;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runBatchWithRetry(db, chunk, startIndex) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const client = await db.connect();
    client.on('error', () => {});
    try {
      await client.query('BEGIN');
      const uVals = [];
      const uParams = [];
      chunk.forEach((item, idx) => {
        const b = idx * 4;
        uVals.push(`('tech', $${b + 1}, $${b + 2}, $${b + 3}, '', $${b + 4}, 'active', 1)`);
        uParams.push(item.email, item.password_hash, item.name, item.phone);
      });
      const uRes = await client.query(
        `INSERT INTO users (role, email, password_hash, name, company, phone, status, imported)
         VALUES ${uVals.join(', ')} RETURNING id`,
        uParams
      );

      // 11 parameters per row ($1..$11), plus hardcoded '' for bio and address (13 columns total)
      const pVals = [];
      const pParams = [];
      chunk.forEach((item, idx) => {
        const b = idx * 11;
        pVals.push(
          `($${b + 1}, $${b + 2}, '', $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, '')`
        );
        pParams.push(
          uRes.rows[idx].id,
          item.headline,
          item.hourly_rate,
          item.city,
          item.state,
          item.verified,
          item.contractor_id,
          item.country,
          item.specialty,
          item.availability,
          item.contact_email
        );
      });
      await client.query(
        `INSERT INTO tech_profiles (
           user_id, headline, bio, hourly_rate, city, state, verified,
           contractor_id, country, specialty, availability, contact_email, address
         ) VALUES ${pVals.join(', ')}`,
        pParams
      );

      await client.query('COMMIT');
      client.release();
      return;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      if (attempt === 3) throw err;
      console.log(`Batch at ${startIndex} hit ${err.message}, retrying (${attempt}/3)...`);
      await sleep(1500 * attempt);
    }
  }
}

(async () => {
  console.log('Connecting to Neon...');
  const db = await initDb();
  let inserted = 0;
  let skipped = 0;

  try {
    const usedEmails = new Set((await db.query('SELECT LOWER(email) AS em FROM users')).rows.map(r => r.em).filter(Boolean));
    const usedCids = new Set((await db.query('SELECT contractor_id FROM tech_profiles WHERE contractor_id IS NOT NULL')).rows.map(r => String(r.contractor_id)));
    const techRes = await db.query('SELECT * FROM technicians ORDER BY contractor_id NULLS LAST');
    console.log('Rows in technicians:', techRes.rows.length);

    const dummyHash = 'imported:' + crypto.randomBytes(16).toString('hex');
    const prepared = [];

    for (let i = 0; i < techRes.rows.length; i++) {
      const row = techRes.rows[i];
      const cidStr = row.contractor_id !== null && row.contractor_id !== undefined ? String(row.contractor_id).trim() : '';
      if (cidStr && usedCids.has(cidStr)) {
        skipped++;
        continue;
      }

      const name = cleanName(row.name, cidStr || (i + 1));
      let email = (row.email || '').trim().toLowerCase();
      if (!email || usedEmails.has(email)) {
        const suffix = cidStr ? `cid-${cidStr}` : `row-${i + 1}`;
        email = `imported-${suffix}@imported.local`;
        while (usedEmails.has(email)) {
          email = `imported-${suffix}-${crypto.randomBytes(2).toString('hex')}@imported.local`;
        }
      }
      usedEmails.add(email);
      if (cidStr) usedCids.add(cidStr);

      prepared.push({
        email,
        password_hash: dummyHash,
        name,
        phone: row.phone ? String(row.phone).trim() : '',
        headline: row.job_category ? String(row.job_category).trim() : '',
        hourly_rate: parseRate(row.hourly_rate),
        city: row.city ? String(row.city).trim() : '',
        state: row.state ? String(row.state).trim().toUpperCase() : '',
        verified: parseVerified(row.verified),
        contractor_id: cidStr || null,
        country: row.country ? String(row.country).trim() : '',
        specialty: row.job_category ? String(row.job_category).trim() : '',
        availability: row.availability ? String(row.availability).trim() : '',
        contact_email: (row.email || '').trim() || ''
      });
    }

    const batchSize = 250;
    for (let start = 0; start < prepared.length; start += batchSize) {
      const chunk = prepared.slice(start, start + batchSize);
      await runBatchWithRetry(db, chunk, start);
      inserted += chunk.length;
      console.log(`Committed ${inserted} / ${prepared.length} (${skipped} skipped)...`);
    }

    console.log(`Done. Inserted: ${inserted}, Skipped: ${skipped}`);
  } catch (err) {
    console.error('Import failed:', err);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
})();