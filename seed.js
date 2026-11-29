'use strict';
// Demo data for local development. Never run this against a real deployment:
// every account it creates shares the password "demo1234".
const { db, initDb, tx, closeDb } = require('./lib/db');
const { ensureAdmin } = require('./server');
const auth = require('./lib/auth');

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data when NODE_ENV=production.');
  process.exit(1);
}

async function seed() {
  await initDb();
  await ensureAdmin(db);

  const existing = await db.query(
    "SELECT 1 FROM users WHERE email = 'client@demo.local' LIMIT 1"
  );
  if (existing.rows.length > 0) {
    console.log('Demo data already present — nothing to do.');
    return;
  }

  await tx(async (clientConn) => {
    const pw = await auth.hashPassword('demo1234');

    const addUser = async (role, email, name, company, phone) => {
      const res = await clientConn.query(
        'INSERT INTO users (role, email, password_hash, name, company, phone) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [role, email, pw, name, company, phone]
      );
      return Number(res.rows[0].id);
    };

    const cat = async (name) => {
      const res = await clientConn.query('SELECT id FROM categories WHERE name = $1 LIMIT 1', [name]);
      if (!res.rows[0]) throw new Error(`Missing category: ${name}`);
      return Number(res.rows[0].id);
    };

    const clientId = await addUser('client', 'client@demo.local', 'Casey Client', 'Demo Dispatch Co.', '555-0100');
    await clientConn.query(
      'INSERT INTO payment_accounts (client_id, label, kind) VALUES ($1, $2, $3)',
      [clientId, 'Demo Dispatch bank account', 'bank']
    );

    const techSpecs = [
      ['alex@demo.local', 'Alex Rivera', 'CompTIA A+ field technician', 'Boston', 'MA', 45, ['Help Desk / Desktop Support', 'Laptop Repair/Replace', 'Computer Refresh'], 1],
      ['sam@demo.local', 'Sam Patel', 'Network and cabling specialist', 'Philadelphia', 'PA', 55, ['Low Voltage Cabling (Cat 5/6)', 'Network Support', 'Access Point Install/Troubleshooting'], 1],
      ['jo@demo.local', 'Jo Nguyen', 'AV and conference room installs', 'Seattle', 'WA', 50, ['Audio/Visual', 'Cameras - IP'], 1],
      ['new@demo.local', 'Newly Registered', '', '', '', null, [], 0],
    ];

    const techs = [];
    for (const [email, name, headline, city, state, rate, skills, verified] of techSpecs) {
      const techId = await addUser('tech', email, name, null, '555-0111');
      await clientConn.query(
        'INSERT INTO tech_profiles (user_id, headline, bio, hourly_rate, city, state, verified) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [techId, headline, headline ? 'Experienced, reliable, and communicative.' : '', rate, city, state, verified]
      );
      for (const s of skills) {
        const cid = await cat(s);
        await clientConn.query(
          'INSERT INTO tech_skills (user_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [techId, cid]
        );
      }
      techs.push(techId);
    }

    const wo = async (title, category, city, state, rate, status, tech = null, tasks = [], rateType = 'hourly', start = '2026-11-12') => {
      const cid = await cat(category);
      const assignedExpr = tech ? "NOW() - INTERVAL '1 day'" : 'NULL';
      const ins = await clientConn.query(
        `INSERT INTO work_orders (
           client_id, title, description, category_id, city, state, rate, rate_type,
           start_date, start_time, duration, status, assigned_tech_id, assigned_at, published_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, ${assignedExpr}, NOW() - INTERVAL '5 hours')
         RETURNING id`,
        [
          clientId,
          title,
          `${title}. Please bring standard tools; a site contact will meet you on arrival.`,
          cid,
          city,
          state,
          rate,
          rateType,
          start,
          '09:00',
          rateType === 'fixed' ? 'One day' : '2 to 4 hours',
          status,
          tech,
        ]
      );
      const woId = Number(ins.rows[0].id);

      for (const [t, done] of tasks) {
        await clientConn.query(
          'INSERT INTO tasks (work_order_id, title, done) VALUES ($1, $2, $3)',
          [woId, t, done]
        );
      }

      const budget = rateType === 'fixed' ? rate : Math.round(rate * 8);
      await clientConn.query('UPDATE work_orders SET budget = $1 WHERE id = $2', [budget, woId]);

      if (tech && ['running', 'completed'].includes(status)) {
        await clientConn.query(
          'INSERT INTO payments (work_order_id, client_id, tech_id, amount, status) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
          [woId, clientId, tech, budget, status === 'completed' ? 'released' : 'held']
        );
      }
      return woId;
    };

    const bid = async (w, t, rate, msg, status = 'pending') => {
      await clientConn.query(
        'INSERT INTO applications (work_order_id, tech_id, proposed_rate, message, status) VALUES ($1, $2, $3, $4, $5)',
        [w, t, rate, msg, status]
      );
    };

    const w1 = await wo('Desktop support engineer – break-fix, imaging', 'Help Desk / Desktop Support', 'State College', 'PA', 30, 'open');
    const w2 = await wo('Conference room AV install – Boston', 'Audio/Visual', 'Boston', 'MA', 50, 'open');
    await bid(w2, techs[2], 50, 'I have done 40+ room installs, available Thursday.');
    await bid(w2, techs[0], 48, 'Can start tomorrow.');

    const w3 = await wo(
      'Cat6 drop installation – 12 ports',
      'Low Voltage Cabling (Cat 5/6)',
      'Philadelphia',
      'PA',
      55,
      'running',
      techs[1],
      [['Survey site', 1], ['Pull cable', 1], ['Terminate and label', 0], ['Test and document', 0]]
    );
    await bid(w3, techs[1], 55, 'Certified, own tools.', 'accepted');

    const w4 = await wo(
      'Laptop refresh – 8 units',
      'Computer Refresh',
      'Boston',
      'MA',
      45,
      'completed',
      techs[0],
      [['Image devices', 1], ['Deploy on site', 1]]
    );
    await bid(w4, techs[0], 45, 'Done this many times.', 'accepted');
    await clientConn.query(
      'INSERT INTO reviews (work_order_id, client_id, tech_id, rating, comment) VALUES ($1, $2, $3, $4, $5)',
      [w4, clientId, techs[0], 5, 'On time, tidy, great communication.']
    );

    await wo('Printer setup (draft)', 'Office Equipment - Printer', 'Austin', 'TX', 40, 'draft');
    const w5 = await wo('Network printer and webcam setup – Boston', 'Office Equipment - Printer', 'Boston', 'MA', 180, 'open', null, [], 'fixed', '2026-11-18');
    await clientConn.query(
      'INSERT INTO invitations (work_order_id, tech_id, message) VALUES ($1, $2, $3)',
      [w5, techs[0], 'Your reviews look great. Can you bid?']
    );
    await clientConn.query(
      'INSERT INTO offers (work_order_id, tech_id, rate, message) VALUES ($1, $2, $3, $4)',
      [w2, techs[2], 52, 'Direct offer, no need to bid.']
    );
    await clientConn.query(
      'INSERT INTO change_requests (work_order_id, kind, requested_by, old_value, new_value, reason) VALUES ($1, $2, $3, $4, $5, $6)',
      [w3, 'schedule', techs[1], '2026-11-12', '2026-11-19', 'Waiting on a conduit delivery']
    );
    await clientConn.query(
      'INSERT INTO change_requests (work_order_id, kind, requested_by, old_value, new_value, reason) VALUES ($1, $2, $3, $4, $5, $6)',
      [w3, 'budget', clientId, '55', '60', 'Extra drops added']
    );

    const avCatId = await cat('Audio/Visual');
    await clientConn.query(
      'INSERT INTO templates (client_id, name, data) VALUES ($1, $2, $3)',
      [
        clientId,
        'Conference room AV install',
        JSON.stringify({
          title: 'Conference room AV install',
          category_id: avCatId,
          description: 'Install display, camera and speakerphone.',
          city: 'Boston',
          state: 'MA',
          rate: 50,
          rate_type: 'hourly',
          duration: '4 hours',
          start_time: '09:00',
          tasks: 'Mount display\nInstall camera\nTest a call',
        }),
      ]
    );

    // Extra volume so lists, pagination and dashboards look like a working dispatch desk.
    const jobs = [
      ['Laptop repair/replace, on-site', 'Laptop Repair/Replace', 'Seattle', 'WA', 35],
      ['Access point install and survey', 'Access Point Install/Troubleshooting', 'Denver', 'CO', 48],
      ['IP camera installation, 6 units', 'Cameras - IP', 'Dallas', 'TX', 52],
      ['Desktop support, imaging and deployment', 'Help Desk / Desktop Support', 'State College', 'PA', 30],
      ['Server rack cleanup and labelling', 'Server & Backup', 'Chicago', 'IL', 58],
      ['Computer migration, 12 workstations', 'Computer Migration', 'Phoenix', 'AZ', 44],
      ['Printer setup and driver deployment', 'Office Equipment - Printer', 'Atlanta', 'GA', 38],
      ['Cat6 cabling, new office floor', 'Low Voltage Cabling (Cat 5/6)', 'Newark', 'NJ', 55],
      ['Remote IT support block, evenings', 'Remote IT', 'Portland', 'OR', 42],
      ['Conference room AV troubleshooting', 'Audio/Visual', 'Miami', 'FL', 50],
    ];
    const states = ['open', 'open', 'open', 'running', 'running', 'completed', 'completed', 'completed', 'cancelled'];
    for (let i = 0; i < 40; i++) {
      const [t, c, city, st, r] = jobs[i % jobs.length];
      const status = states[i % states.length];
      const tech = ['running', 'completed'].includes(status) ? techs[i % 3] : null;
      const tasks = status === 'running'
        ? [['Arrive on site', 1], ['Do the work', i % 2], ['Test and hand over', 0]]
        : status === 'completed'
          ? [['Arrive on site', 1], ['Do the work', 1]]
          : [];
      const w = await wo(`${t} (${city})`, c, city, st, r + (i % 5) * 2, status, tech, tasks);
      if (status === 'open') {
        for (let k = 0; k < (i % 4); k++) {
          await bid(w, techs[k % 3], r + k, 'Available this week.');
        }
      }
      if (status === 'completed' && i % 2) {
        await clientConn.query(
          'INSERT INTO reviews (work_order_id, client_id, tech_id, rating, comment) VALUES ($1, $2, $3, $4, $5)',
          [w, clientId, tech, 4 + (i % 2), 'Solid work, clear updates.']
        );
      }
    }
  });

  console.log('Demo data created. All demo accounts use the password: demo1234');
  console.log('  client:      client@demo.local');
  console.log('  technicians: alex@demo.local, sam@demo.local, jo@demo.local (verified), new@demo.local (unverified)');
}

seed()
  .then(async () => {
    await closeDb();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    await closeDb();
    process.exit(1);
  });