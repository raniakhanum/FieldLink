import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const jsonPath = path.resolve('data/technicians.json');
const rawData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const records = Array.isArray(rawData) ? rawData : rawData.records || rawData.technicians || [];

const cleanPhone = (val) => {
  if (!val) return null;
  const cleaned = String(val).split('\n')[0].trim();
  return cleaned || null;
};

const cleanText = (val) => {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
};

const cleanRate = (val) => {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(String(val).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)?.[0]);
  if (!Number.isFinite(num) || num <= 0 || num > 1000) return null;
  return String(num);
};

// Adjust property names below if your JSON keys use camelCase or slightly different names
const pick = (row, keys) => {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
      return row[k];
    }
  }
  return null;
};

const BATCH_SIZE = 250;
let inserted = 0;

for (let i = 0; i < records.length; i += BATCH_SIZE) {
  const batch = records.slice(i, i + BATCH_SIZE);
  const values = [];
  const placeholders = [];

  batch.forEach((row, idx) => {
    const base = idx * 11;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`
    );
    const cidRaw = pick(row, ['contractor_id', 'Contractor ID', 'id']);
    values.push(
      cidRaw !== null ? Number(cidRaw) : null,
      cleanText(pick(row, ['name', 'Name'])),
      cleanText(pick(row, ['email', 'Email'])),
      cleanPhone(pick(row, ['phone', 'Phone'])),
      cleanText(pick(row, ['job_category', 'Job Category', 'specialty'])),
      cleanRate(pick(row, ['hourly_rate', 'Hourly Rate', 'rate'])),
      cleanText(pick(row, ['verified', 'Verified'])),
      cleanText(pick(row, ['city', 'City'])),
      cleanText(pick(row, ['state', 'State'])),
      cleanText(pick(row, ['country', 'Country'])),
      cleanText(pick(row, ['availability', 'Availability']))
    );
  });

  const query = `
    INSERT INTO technicians (
      contractor_id, name, email, phone, job_category,
      hourly_rate, verified, city, state, country, availability
    )
    VALUES ${placeholders.join(', ')}
    ON CONFLICT (contractor_id) DO NOTHING
  `;

  await pool.query(query, values);
  inserted += batch.length;
  console.log(`Processed ${inserted} / ${records.length} rows...`);
}

await pool.end();
console.log('JSON import complete!');