import 'dotenv/config';
import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import pg from 'pg';

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const csvText = fs.readFileSync('technicians_full - Technicians.csv', 'utf8');
const records = parse(csvText, {
  columns: true,
  skip_empty_lines: true,
});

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
    values.push(
      Number(row['Contractor ID']),
      cleanText(row['Name']),
      cleanText(row['Email']),
      cleanPhone(row['Phone']),
      cleanText(row['Job Category']),
      cleanText(row['Hourly Rate']),
      cleanText(row['Verified']),
      cleanText(row['City']),
      cleanText(row['State']),
      cleanText(row['Country']),
      cleanText(row['Availability'])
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
console.log('Import complete!');