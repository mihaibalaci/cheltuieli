const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const https = require('https');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const Database = require('better-sqlite3');
const db = require('./db');
const { parseABNAMROFile } = require('./parser');
const { buildOwnAccountNeedles, detectIsTransferByText, redetectTransfers } = require('./transfers');

const app = express();
const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || 'cheltuieli-change-this-secret';
const APP_URL = process.env.APP_URL || 'http://172.16.10.26:3001';

// Global crash protection — log but don't exit the process
process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[FATAL] Unhandled rejection at:', promise, 'reason:', reason);
});
// ===================== EMAIL =====================

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: process.env.SMTP_SECURE === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

async function sendResetEmail(to, username, token) {
  const resetUrl = `${APP_URL}/?reset_token=${token}`;
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject: 'Cheltuieli — Password Reset',
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="color:#c8f135">Cheltuieli Finance Tracker</h2>
        <p>Hi <strong>${username}</strong>,</p>
        <p>Someone requested a password reset for your account. Click the button below to set a new password:</p>
        <p style="margin:28px 0">
          <a href="${resetUrl}" style="background:#c8f135;color:#0f0f0f;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600">
            Reset my password
          </a>
        </p>
        <p style="color:#888;font-size:13px">This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email.</p>
      </div>
    `,
  });
}

app.use(cors());
app.use(express.json());

// Seed default admin user if no users exist
const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
if (userCount === 0) {
  const hash = bcrypt.hashSync('admin', 10);
  db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('admin', hash);
  console.log('\n⚠️  Default user created: admin / admin — please change this password!\n');
}

// Recompute transfer flags at boot so existing databases pick up pair matching
// without waiting for the next import. Cheap no-op on an empty database.
try {
  const txCount = db.prepare('SELECT COUNT(*) as c FROM transactions').get().c;
  if (txCount > 0) {
    const result = redetectTransfers(db, { matchDays: getAccountRoles().transferMatchDays });
    console.log(`🔁 Transfer detection: ${result.flagged} flagged (${result.pairs} matched pairs) of ${result.scanned} scanned`);
  }
} catch (e) {
  console.error('Transfer detection at boot failed:', e.message);
}

// ===================== AUTH =====================

function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
  try {
    req.user = jwt.verify(header.slice(7), JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Protect all /api routes except public auth endpoints
const PUBLIC_PATHS = ['/auth/login', '/auth/forgot-password', '/auth/reset-password'];
app.use('/api', (req, res, next) => {
  if (PUBLIC_PATHS.includes(req.path)) return next();
  requireAuth(req, res, next);
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, username: user.username } });
});

app.get('/api/auth/me', (req, res) => {
  const user = db.prepare('SELECT id, username, created_at FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(user);
});

app.post('/api/auth/users', (req, res) => {
  const { username, password } = req.body;
  if (!username?.trim() || !password) return res.status(400).json({ error: 'Username and password required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  try {
    const hash = bcrypt.hashSync(password, 10);
    const result = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username.trim(), hash);
    res.json({ id: result.lastInsertRowid, username: username.trim() });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Username already taken' });
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/auth/users', (req, res) => {
  const users = db.prepare('SELECT id, username, created_at FROM users ORDER BY created_at').all();
  res.json(users);
});

app.delete('/api/auth/users/:id', (req, res) => {
  if (req.user.id === parseInt(req.params.id)) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Update user email or reset their password (any authenticated user)
app.put('/api/auth/users/:id', (req, res) => {
  const { email, password } = req.body;
  const id = parseInt(req.params.id);
  if (password !== undefined) {
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), id);
  }
  if (email !== undefined) {
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, id);
  }
  res.json(db.prepare('SELECT id, username, email, created_at FROM users WHERE id = ?').get(id));
});

// Change own password (requires current password)
app.put('/api/auth/password', (req, res) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) return res.status(400).json({ error: 'Both passwords required' });
  if (new_password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(current_password, user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(new_password, 10), req.user.id);
  res.json({ ok: true });
});

// Forgot password — public (no auth required, excluded via middleware)
app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email required' });
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  // Always respond OK to avoid leaking whether the email exists
  if (!user) return res.json({ ok: true });
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 3600000).toISOString(); // 1 hour
  db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(user.id);
  db.prepare('INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES (?, ?, ?)').run(user.id, token, expires);
  try {
    await sendResetEmail(user.email, user.username, token);
    res.json({ ok: true });
  } catch (e) {
    console.error('Email send failed:', e.message);
    res.status(500).json({ error: 'Failed to send reset email. Check SMTP configuration.' });
  }
});

// Reset password with token — public
app.post('/api/auth/reset-password', (req, res) => {
  const { token, new_password } = req.body;
  if (!token || !new_password) return res.status(400).json({ error: 'Token and new password required' });
  if (new_password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const record = db.prepare('SELECT * FROM password_reset_tokens WHERE token = ?').get(token);
  if (!record || new Date(record.expires_at) < new Date()) {
    return res.status(400).json({ error: 'Reset link is invalid or has expired' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(new_password, 10), record.user_id);
  db.prepare('DELETE FROM password_reset_tokens WHERE token = ?').run(token);
  res.json({ ok: true });
});

// Serve React frontend in production
app.use(express.static(path.join(__dirname, '../frontend/dist')));

// File upload config
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (req, file, cb) => {
    const allowed = ['.csv', '.xlsx', '.xls', '.txt', '.mt940', '.tab'];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext) || ext === '');
  }
});

// ===================== SETTINGS =====================

app.get('/api/settings', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = {};
  rows.forEach(r => obj[r.key] = r.value);
  res.json(obj);
});

app.put('/api/settings', (req, res) => {
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const update = db.transaction((data) => {
    for (const [key, value] of Object.entries(data)) {
      upsert.run(key, String(value));
    }
  });
  update(req.body);
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = {};
  rows.forEach(r => obj[r.key] = r.value);
  res.json(obj);
});

// Fetch live ECB rates and update settings. ECB publishes daily EUR base rates.
// Returns { updated: true, rates: {...} } or throws on failure.
function fetchECBRates() {
  return new Promise((resolve, reject) => {
    const url = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
    https.get(url, { timeout: 8000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          // ECB XML: <Cube currency='USD' rate='1.0823'/>
          // Rates are units-per-1-EUR, so invert to get EUR-per-unit
          const currencies = ['RON', 'USD', 'EUR'];
          const upsert = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
          const rates = {};

          for (const cur of currencies) {
            if (cur === 'EUR') {
              rates['fx_EUR'] = 1.0;
              upsert.run('fx_EUR', '1.0000');
              continue;
            }
            const m = data.match(new RegExp(`currency='${cur}'\\s+rate='([\\d.]+)'`));
            if (m) {
              const perEur = parseFloat(m[1]);
              const eurPer = (1 / perEur).toFixed(6);
              rates[`fx_${cur}`] = parseFloat(eurPer);
              upsert.run(`fx_${cur}`, eurPer);
            }
          }

          upsert.run('fx_updated_at', new Date().toISOString());
          resolve({ updated: true, rates });
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject).on('timeout', () => reject(new Error('ECB request timed out')));
  });
}

app.post('/api/settings/refresh-rates', async (req, res) => {
  try {
    const result = await fetchECBRates();
    res.json(result);
  } catch (e) {
    res.status(502).json({ error: 'Failed to fetch ECB rates: ' + e.message });
  }
});

// Helper: build SQL CASE expression for FX-converting amount to EUR
function fxCaseExpr(amountCol = 't.amount') {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'fx_%'").all();
  if (!rows.length) return amountCol;
  const cases = rows.map(r => {
    const cur = r.key.replace('fx_', '');
    return `WHEN t.currency = '${cur}' THEN ${amountCol} * ${parseFloat(r.value)}`;
  }).join(' ');
  return `CASE ${cases} ELSE ${amountCol} END`;
}

// Helper: read account role settings (spending_account_id, income_account_id, salary_keywords)
function getAccountRoles() {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('spending_account_id','salary_keywords','exclude_transfers','include_rent_income','rent_keywords','transfer_match_days')").all();
  const m = {};
  rows.forEach(r => m[r.key] = r.value);
  return {
    spendingId: m.spending_account_id ? parseInt(m.spending_account_id) : null,
    salaryKeywords: (m.salary_keywords || 'Amazon,Workiva').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
    excludeTransfers: m.exclude_transfers !== '0', // default true
    includeRentIncome: m.include_rent_income === '1', // default false
    rentKeywords: (m.rent_keywords || 'Huur,Rent').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
    transferMatchDays: m.transfer_match_days ? parseInt(m.transfer_match_days) : 3,
  };
}

// Helper: build SQL condition that excludes inter-account transfers.
// Uses the pre-computed is_transfer column (set at import time and backfilled at startup).
// A transaction is a transfer when counterparty or description contains any of your own account IBANs.
// When exclude_transfers setting is off, this returns a no-op (always true).
function notTransferExpr() {
  const { excludeTransfers } = getAccountRoles();
  if (!excludeTransfers) return '1=1';
  return 't.is_transfer = 0';
}



// Build SQL expression for "is this transaction income?" based on account roles
// Income = salary credits (by keyword) into spending/current account.
// Optionally includes rent income when include_rent_income is enabled.
// Inter-account transfers are excluded when exclude_transfers is enabled.
function incomeExpr(fx) {
  const { spendingId, salaryKeywords, includeRentIncome, rentKeywords } = getAccountRoles();
  const noTransfer = notTransferExpr();

  // Build salary condition
  const salaryLike = salaryKeywords.length
    ? salaryKeywords.map(k => `LOWER(t.counterparty) LIKE '%${k.replace(/'/g, "''")}%'`).join(' OR ')
    : null;

  // Build rent condition (only if enabled)
  const rentLike = (includeRentIncome && rentKeywords.length)
    ? rentKeywords.map(k => `LOWER(t.counterparty) LIKE '%${k.replace(/'/g, "''")}%' OR LOWER(t.description) LIKE '%${k.replace(/'/g, "''")}%'`).join(' OR ')
    : null;

  // Combine salary + rent into a single OR group
  const incomeConds = [salaryLike, rentLike].filter(Boolean);
  if (!incomeConds.length) {
    return `CASE WHEN 0 THEN ${fx} ELSE 0 END`; // no keywords = no income
  }
  const combined = incomeConds.map(c => `(${c})`).join(' OR ');

  if (!spendingId) {
    // Fallback: no spending account set — count matching credits from any account
    return `CASE WHEN t.transaction_type='credit' AND (${combined}) AND (${noTransfer}) THEN ${fx} ELSE 0 END`;
  }

  // With spending account set: salary must come into spending account, rent can come from any account
  if (rentLike) {
    const salaryExpr = salaryLike
      ? `(t.account_id = ${spendingId} AND (${salaryLike}))`
      : '0';
    const rentExpr = `(${rentLike})`;
    return `CASE WHEN t.transaction_type='credit' AND (${salaryExpr} OR ${rentExpr}) AND (${noTransfer}) THEN ${fx} ELSE 0 END`;
  }

  // Salary only, restricted to spending account
  return `CASE WHEN t.transaction_type='credit' AND t.account_id = ${spendingId} AND (${salaryLike}) AND (${noTransfer}) THEN ${fx} ELSE 0 END`;
}

// Build SQL expression for "is this transaction spending?"
//
// Spending is money that actually LEAVES the household: any debit to an external
// party, from any account, excluding inter-account transfers.
//
// This deliberately ignores spending_account_id. Restricting spend to a single
// account hides real outflow — a vendor paid from savings, or a subscription
// charged to a secondary account, is money gone just the same. spending_account_id
// now only scopes salary detection (see incomeExpr).
function spentExpr(fx) {
  const noTransfer = notTransferExpr();
  return `CASE WHEN t.transaction_type='debit' AND (${noTransfer}) THEN ${fx} ELSE 0 END`;
}

// ===================== ACCOUNTS =====================

app.get('/api/accounts', (req, res) => {
  res.json(db.prepare('SELECT * FROM accounts ORDER BY name').all());
});

app.post('/api/accounts', (req, res) => {
  const { name, iban, color } = req.body;
  if (!name?.trim() || !iban?.trim()) return res.status(400).json({ error: 'Name and IBAN required' });
  const normalized = iban.replace(/\s+/g, '');
  try {
    const r = db.prepare('INSERT INTO accounts (name, iban, color) VALUES (?, ?, ?)').run(name.trim(), normalized, color || '#6366f1');
    res.json(db.prepare('SELECT * FROM accounts WHERE id = ?').get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'IBAN already exists' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/accounts/:id', (req, res) => {
  const { name, iban, color } = req.body;
  const normalized = iban ? iban.replace(/\s+/g, '') : undefined;
  try {
    db.prepare('UPDATE accounts SET name = COALESCE(?, name), iban = COALESCE(?, iban), color = COALESCE(?, color) WHERE id = ?')
      .run(name || null, normalized || null, color || null, req.params.id);
    res.json(db.prepare('SELECT * FROM accounts WHERE id = ?').get(req.params.id));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'IBAN already exists' });
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/accounts/:id', (req, res) => {
  db.prepare('UPDATE transactions SET account_id = NULL WHERE account_id = ?').run(req.params.id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ===================== CATEGORIES =====================

app.get('/api/categories', (req, res) => {
  const cats = db.prepare(`
    SELECT c.*,
           p.name as parent_name, p.icon as parent_icon, p.color as parent_color,
           COUNT(t.id) as transaction_count,
           COALESCE(SUM(CASE WHEN t.transaction_type='debit' THEN t.amount ELSE 0 END), 0) as total_spent
    FROM categories c
    LEFT JOIN categories p ON c.parent_id = p.id
    LEFT JOIN transactions t ON t.category_id = c.id
    GROUP BY c.id
    ORDER BY COALESCE(p.name, c.name), c.parent_id IS NULL DESC, c.name
  `).all();
  res.json(cats);
});

app.post('/api/categories', (req, res) => {
  const { name, color, icon, parent_id } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: 'Name required' });
  try {
    const result = db.prepare(
      'INSERT INTO categories (name, color, icon, parent_id) VALUES (?, ?, ?, ?)'
    ).run(name.trim(), color || '#6366f1', icon || '📦', parent_id || null);
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid);
    res.json(cat);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Category already exists' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/categories/:id', (req, res) => {
  const { name, color, icon, parent_id } = req.body;
  const { id } = req.params;
  try {
    db.prepare(`
      UPDATE categories SET 
        name = COALESCE(?, name),
        color = COALESCE(?, color),
        icon = COALESCE(?, icon),
        parent_id = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(name, color, icon, parent_id || null, id);
    res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Name already taken' });
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/categories/:id', (req, res) => {
  const { id } = req.params;
  const other = db.prepare("SELECT id FROM categories WHERE name = 'Other'").get();
  const fallbackId = other ? other.id : null;
  
  db.prepare('UPDATE transactions SET category_id = ? WHERE category_id = ?').run(fallbackId, id);
  db.prepare('UPDATE auto_rules SET category_id = ? WHERE category_id = ?').run(fallbackId, id);
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ===================== TRANSACTIONS =====================

app.get('/api/transactions', (req, res) => {
  const { month, year, category_id, type, search, account_id, sort, limit = 500, offset = 0 } = req.query;

  let where = [];
  let params = [];

  if (month && year) {
    where.push("strftime('%Y-%m', date) = ?");
    params.push(`${year}-${String(month).padStart(2, '0')}`);
  } else if (year) {
    where.push("strftime('%Y', date) = ?");
    params.push(year);
  }

  if (category_id) {
    if (category_id === 'none') {
      where.push('t.category_id IS NULL');
    } else {
      where.push('t.category_id = ?');
      params.push(category_id);
    }
  }

  if (type) {
    where.push('t.transaction_type = ?');
    params.push(type);
  }

  if (search) {
    where.push('(t.description LIKE ? OR t.counterparty LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  if (account_id) {
    where.push('t.account_id = ?');
    params.push(account_id);
  }

  const whereStr = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = db.prepare(`SELECT COUNT(*) as c FROM transactions t ${whereStr}`).get(...params).c;
  const rows = db.prepare(`
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon,
           a.name as account_name, a.color as account_color, a.iban as account_iban
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN accounts a ON t.account_id = a.id
    ${whereStr}
    ORDER BY t.date ${sort === 'asc' ? 'ASC' : 'DESC'}, t.id ${sort === 'asc' ? 'ASC' : 'DESC'}
    LIMIT ? OFFSET ?
  `).all(...params, parseInt(limit), parseInt(offset));

  res.json({ transactions: rows, total, limit: parseInt(limit), offset: parseInt(offset) });
});

app.put('/api/transactions/:id', (req, res) => {
  const { category_id, description, counterparty } = req.body;
  const sets = [
    'category_id = COALESCE(?, category_id)',
    'description = COALESCE(?, description)',
    'counterparty = COALESCE(?, counterparty)',
  ];
  const params = [category_id, description, counterparty];
  if ('details' in req.body) { sets.push('details = ?'); params.push(req.body.details ?? null); }
  params.push(req.params.id);
  db.prepare(`UPDATE transactions SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  res.json(db.prepare(`
    SELECT t.*, c.name as category_name, c.color as category_color, c.icon as category_icon
    FROM transactions t LEFT JOIN categories c ON t.category_id = c.id
    WHERE t.id = ?
  `).get(req.params.id));
});

app.put('/api/transactions/bulk/categorize', (req, res) => {
  const { ids, category_id } = req.body;
  if (!ids?.length) return res.status(400).json({ error: 'No IDs provided' });
  const stmt = db.prepare('UPDATE transactions SET category_id = ? WHERE id = ?');
  const update = db.transaction((ids) => ids.forEach(id => stmt.run(category_id, id)));
  update(ids);
  res.json({ updated: ids.length });
});

app.delete('/api/transactions/month', (req, res) => {
  const { year, month } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  const period = `${year}-${String(month).padStart(2, '0')}`;
  const result = db.prepare("DELETE FROM transactions WHERE strftime('%Y-%m', date) = ?").run(period);
  res.json({ deleted: result.changes });
});

app.get('/api/transactions/count', (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.json({ count: 0 });
  const { c } = db.prepare('SELECT COUNT(*) as c FROM transactions WHERE date >= ? AND date <= ?').get(from, to);
  res.json({ count: c });
});

app.delete('/api/transactions/range', (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to dates required' });
  const result = db.prepare('DELETE FROM transactions WHERE date >= ? AND date <= ?').run(from, to);
  res.json({ deleted: result.changes });
});

app.delete('/api/transactions/:id', (req, res) => {
  db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ===================== IMPORT =====================

app.post('/api/import', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  // Optional account_id override — if provided, all transactions get assigned to this account
  const overrideAccountId = req.body.account_id ? parseInt(req.body.account_id) : null;

  try {
    const transactions = parseABNAMROFile(req.file.buffer, req.file.originalname);
    
    if (!transactions.length) {
      return res.status(400).json({ error: 'No transactions found in file. Check file format.' });
    }

    const batchId = crypto.randomUUID();
    const rules = db.prepare('SELECT keyword, category_id FROM auto_rules ORDER BY priority DESC').all();

    // Build account number → account_id lookup (normalize: strip spaces)
    const accountMap = {};
    db.prepare('SELECT id, iban FROM accounts').all().forEach(a => {
      const normalized = a.iban.replace(/\s+/g, '');
      accountMap[normalized] = a.id;
    });
    const ownNeedles = buildOwnAccountNeedles(db);
    
    // Auto-categorize function
    function autoCategory(tx) {
      const text = `${tx.description || ''} ${tx.counterparty || ''}`.toLowerCase();
      for (const rule of rules) {
        if (text.includes(rule.keyword.toLowerCase())) return rule.category_id;
      }
      return null;
    }

    // Duplicate detection, counted as a multiset rather than a boolean.
    //
    // Bank statements legitimately contain repeated identical lines — three €500
    // transfers on the same day to the same account are three real movements, and
    // a plain "does a match exist?" check would silently discard two of them,
    // making month-end reconciliation impossible.
    //
    // So: count how many matching rows already exist, and skip only that many
    // occurrences from the incoming file. Re-importing the same statement still
    // skips everything; importing a statement that overlaps partially inserts
    // exactly the rows that are genuinely new.
    const countExistingStmt = db.prepare(`
      SELECT COUNT(*) as c FROM transactions
      WHERE date = ? AND amount = ? AND description = ? AND account_number = ? AND transaction_type = ?
    `);
    const existingCounts = new Map();
    const seenInFile = new Map();
    const dedupKey = (tx, acctNum) => [
      tx.date, tx.amount, tx.description || '', acctNum, tx.transaction_type || 'debit',
    ].join('\u0000');

    const insertStmt = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, category_id, account_number, account_id, currency, transaction_type, source, import_batch, is_transfer, balance_before, balance_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?, ?, ?)
    `);

    let inserted = 0;
    let skipped = 0;
    
    // Detect month/year from transactions
    const dates = transactions.map(t => t.date).filter(Boolean).sort();
    const firstDate = dates[0] ? new Date(dates[0]) : new Date();

    const doImport = db.transaction(() => {
      for (const tx of transactions) {
        const acctNum = tx.account_number || '';
        const key = dedupKey(tx, acctNum);

        if (!existingCounts.has(key)) {
          existingCounts.set(key, countExistingStmt.get(
            tx.date, tx.amount, tx.description || '', acctNum, tx.transaction_type || 'debit'
          ).c);
        }
        const alreadyHandled = seenInFile.get(key) || 0;
        seenInFile.set(key, alreadyHandled + 1);
        if (alreadyHandled < existingCounts.get(key)) { skipped++; continue; }

        const normalizedIban = acctNum.replace(/\s+/g, '');
        const accountId = overrideAccountId || accountMap[normalizedIban] || null;
        const isTransfer = detectIsTransferByText(tx, ownNeedles, accountId);
        insertStmt.run(
          tx.date, tx.amount, tx.description || '', tx.counterparty || '',
          autoCategory(tx), tx.account_number || '', accountId, tx.currency || 'EUR',
          tx.transaction_type || 'debit', batchId, isTransfer,
          tx.balance_before ?? null, tx.balance_after ?? null
        );
        inserted++;
      }
    });

    doImport();

    // Re-run transfer detection across all accounts. Pair matching needs both legs
    // present, and the matching leg often arrives in a different file than the one
    // just imported, so this has to look at the whole dataset rather than this batch.
    const { transferMatchDays } = getAccountRoles();
    const transferResult = redetectTransfers(db, { matchDays: transferMatchDays });

    // Record batch
    db.prepare(`
      INSERT INTO import_batches (id, filename, file_type, transaction_count, month, year)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      batchId,
      req.file.originalname,
      path.extname(req.file.originalname),
      inserted,
      firstDate.getMonth() + 1,
      firstDate.getFullYear()
    );

    res.json({ 
      batchId, 
      inserted, 
      skipped, 
      total: transactions.length,
      transfers: transferResult.flagged,
      withBalances: transactions.filter(t => t.balance_after != null).length,
      message: `Imported ${inserted} transactions (${skipped} duplicates skipped)`
    });

  } catch (e) {
    console.error('Import error:', e);
    res.status(500).json({ error: `Parse failed: ${e.message}` });
  }
});

app.get('/api/import/batches', (req, res) => {
  res.json(db.prepare('SELECT * FROM import_batches ORDER BY imported_at DESC').all());
});

// Recompute inter-account transfer flags on demand.
// Needed after adding or re-IBANing an account, since historical rows were
// flagged against the account list as it existed at import time.
app.post('/api/transactions/redetect-transfers', (req, res) => {
  const { transferMatchDays } = getAccountRoles();
  const matchDays = req.body?.match_days != null ? parseInt(req.body.match_days) : transferMatchDays;
  try {
    const result = redetectTransfers(db, { matchDays });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: 'Transfer detection failed: ' + e.message });
  }
});

// ===================== AUTO RULES =====================

app.get('/api/rules', (req, res) => {
  res.json(db.prepare(`
    SELECT r.*,
           c.name as category_name, c.color as category_color, c.icon as category_icon,
           p.name as parent_name, p.icon as parent_icon
    FROM auto_rules r
    LEFT JOIN categories c ON r.category_id = c.id
    LEFT JOIN categories p ON c.parent_id = p.id
    ORDER BY r.priority DESC, r.keyword
  `).all());
});

app.post('/api/rules', (req, res) => {
  const { keyword, category_id, match_field, priority } = req.body;
  if (!keyword || !category_id) return res.status(400).json({ error: 'keyword and category_id required' });
  const result = db.prepare(
    'INSERT INTO auto_rules (keyword, category_id, match_field, priority) VALUES (?, ?, ?, ?)'
  ).run(keyword, category_id, match_field || 'description', priority || 0);
  res.json(db.prepare('SELECT * FROM auto_rules WHERE id = ?').get(result.lastInsertRowid));
});

app.put('/api/rules/:id', (req, res) => {
  const { keyword, category_id, match_field, priority } = req.body;
  if (!keyword || !category_id) return res.status(400).json({ error: 'keyword and category_id required' });
  db.prepare(`
    UPDATE auto_rules SET keyword = ?, category_id = ?, match_field = ?, priority = COALESCE(?, priority)
    WHERE id = ?
  `).run(keyword, category_id, match_field || 'description', priority ?? null, req.params.id);
  res.json(db.prepare(`
    SELECT r.*, c.name as category_name, c.color as category_color, c.icon as category_icon
    FROM auto_rules r LEFT JOIN categories c ON r.category_id = c.id
    WHERE r.id = ?
  `).get(req.params.id));
});

app.delete('/api/rules/:id', (req, res) => {
  db.prepare('DELETE FROM auto_rules WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Apply rules retroactively
app.post('/api/rules/apply', (req, res) => {
  const rules = db.prepare('SELECT * FROM auto_rules ORDER BY priority DESC').all();
  let updated = 0;
  const stmt = db.prepare('UPDATE transactions SET category_id = ? WHERE id = ?');
  
  const txs = db.prepare('SELECT id, description, counterparty FROM transactions WHERE category_id IS NULL').all();
  
  db.transaction(() => {
    for (const tx of txs) {
      const text = `${tx.description || ''} ${tx.counterparty || ''}`.toLowerCase();
      for (const rule of rules) {
        if (text.includes(rule.keyword.toLowerCase())) {
          stmt.run(rule.category_id, tx.id);
          updated++;
          break;
        }
      }
    }
  })();

  res.json({ updated });
});

// ===================== REPORTS =====================

// Monthly spending per category over last N months (for trend charts + insights)
app.get('/api/reports/category-trend', (req, res) => {
  const n = Math.min(parseInt(req.query.months || 12), 60);
  const fx = fxCaseExpr();
  const spent = spentExpr(fx);
  const rows = db.prepare(`
    SELECT
      strftime('%Y-%m', t.date) as month,
      c.id, c.name, c.color, c.icon,
      SUM(${spent}) as spent
    FROM transactions t
    INNER JOIN categories c ON t.category_id = c.id
    WHERE t.date >= date('now', '-${n} months')
    GROUP BY month, c.id
    ORDER BY month ASC
  `).all();

  const monthSet = [...new Set(rows.map(r => r.month))].sort();
  const catMap = {};
  for (const r of rows) {
    if (!catMap[r.id]) catMap[r.id] = { id: r.id, name: r.name, color: r.color, icon: r.icon, byMonth: {} };
    catMap[r.id].byMonth[r.month] = r.spent;
  }
  const categories = Object.values(catMap).map(c => ({
    id: c.id, name: c.name, color: c.color, icon: c.icon,
    monthly: monthSet.map(m => ({ month: m, spent: c.byMonth[m] || 0 })),
    total: monthSet.reduce((sum, m) => sum + (c.byMonth[m] || 0), 0),
  })).sort((a, b) => b.total - a.total);

  res.json({ months: monthSet, categories });
});

// Year-over-year comparison grouped by calendar month
app.get('/api/reports/yoy', (req, res) => {
  const fx = fxCaseExpr();
  const spent = spentExpr(fx);
  const income = incomeExpr(fx);
  const rows = db.prepare(`
    SELECT
      strftime('%Y', t.date) as year,
      strftime('%m', t.date) as month,
      SUM(${spent}) as spent,
      SUM(${income}) as income,
      COUNT(*) as transactions
    FROM transactions t
    GROUP BY year, month
    ORDER BY year ASC, month ASC
  `).all();

  const years = [...new Set(rows.map(r => r.year))].sort();
  const byMonth = {};
  for (const r of rows) {
    if (!byMonth[r.month]) byMonth[r.month] = { month: r.month };
    byMonth[r.month][r.year + '_spent'] = r.spent;
    byMonth[r.month][r.year + '_income'] = r.income;
  }
  const allMonths = ['01','02','03','04','05','06','07','08','09','10','11','12'];
  const data = allMonths
    .filter(m => byMonth[m])
    .map(m => ({ ...byMonth[m], monthName: new Date(2000, parseInt(m) - 1).toLocaleString('en', { month: 'short' }) }));

  res.json({ years, data });
});

app.get('/api/reports/summary', (req, res) => {
  const { month, year } = req.query;
  const fx = fxCaseExpr();
  const spent = spentExpr(fx);
  const income = incomeExpr(fx);

  let dateFilter = '';
  let params = [];
  if (month && year) {
    dateFilter = "AND strftime('%Y-%m', t.date) = ?";
    params = [`${year}-${String(month).padStart(2, '0')}`];
  } else if (year) {
    dateFilter = "AND strftime('%Y', t.date) = ?";
    params = [year];
  }

  const byCategory = db.prepare(`
    SELECT
      c.id, c.name, c.color, c.icon,
      COUNT(t.id) as count,
      SUM(${spent}) as spent,
      SUM(${income}) as income
    FROM categories c
    LEFT JOIN transactions t ON t.category_id = c.id ${dateFilter}
    GROUP BY c.id
    HAVING count > 0
    ORDER BY spent DESC
  `).all(...params);

  const totals = db.prepare(`
    SELECT
      SUM(${spent}) as total_spent,
      SUM(${income}) as total_income,
      COUNT(*) as total_transactions
    FROM transactions t WHERE 1=1 ${dateFilter}
  `).get(...params);

  // Income breakdown: salary + optionally rent
  const { spendingId, salaryKeywords, includeRentIncome, rentKeywords } = getAccountRoles();
  let salaryIncome = 0;
  let rentIncome = 0;

  if (salaryKeywords.length) {
    const like = salaryKeywords.map(k => `LOWER(t.counterparty) LIKE '%${k.replace(/'/g, "''")}%'`).join(' OR ');
    const accountFilter = spendingId ? `AND t.account_id = ${spendingId}` : '';
    const r = db.prepare(`
      SELECT COALESCE(SUM(${fx}), 0) as total FROM transactions t
      WHERE t.transaction_type='credit' ${accountFilter} AND (${like}) ${dateFilter}
    `).get(...params);
    salaryIncome = r.total;
  }

  if (includeRentIncome && rentKeywords.length) {
    const rentLike = rentKeywords.map(k => `LOWER(t.counterparty) LIKE '%${k.replace(/'/g, "''")}%' OR LOWER(t.description) LIKE '%${k.replace(/'/g, "''")}%'`).join(' OR ');
    const r = db.prepare(`
      SELECT COALESCE(SUM(${fx}), 0) as total FROM transactions t
      WHERE t.transaction_type='credit' AND (${rentLike}) ${dateFilter}
    `).get(...params);
    rentIncome = r.total;
  }

  const uncategorized = db.prepare(`
    SELECT COUNT(*) as c FROM transactions t WHERE t.category_id IS NULL ${dateFilter}
  `).get(...params).c;

  res.json({ byCategory, totals, uncategorized, incomeBreakdown: { salary: salaryIncome, rent: rentIncome } });
});

app.get('/api/reports/monthly-trend', (req, res) => {
  const { months = 12 } = req.query;
  const fx = fxCaseExpr();
  const spent = spentExpr(fx);
  const income = incomeExpr(fx);
  const trend = db.prepare(`
    SELECT
      strftime('%Y-%m', t.date) as month,
      SUM(${spent}) as spent,
      SUM(${income}) as income,
      COUNT(*) as transactions
    FROM transactions t
    WHERE t.date >= date('now', '-${parseInt(months)} months')
    GROUP BY strftime('%Y-%m', t.date)
    ORDER BY month ASC
  `).all();
  res.json(trend);
});

app.get('/api/reports/available-periods', (req, res) => {
  const periods = db.prepare(`
    SELECT DISTINCT 
      strftime('%Y', date) as year,
      strftime('%m', date) as month,
      strftime('%Y-%m', date) as period,
      COUNT(*) as count
    FROM transactions
    GROUP BY strftime('%Y-%m', date)
    ORDER BY period DESC
  `).all();
  res.json(periods);
});

// ===================== STATS =====================

app.get('/api/stats/top-merchants', (req, res) => {
  const { month, year, limit = 10 } = req.query;
  const fx = fxCaseExpr();
  let dateFilter = '', params = [];
  if (month && year) {
    dateFilter = "AND strftime('%Y-%m', t.date) = ?";
    params = [`${year}-${String(month).padStart(2, '0')}`];
  }
  // Merchants are external parties across all accounts, so this mirrors spentExpr:
  // no single-account restriction, and inter-account transfers are excluded rather
  // than showing up as a "merchant" named after your own account.
  const noTransfer = notTransferExpr();
  const merchants = db.prepare(`
    SELECT t.counterparty, SUM(${fx}) as total, COUNT(*) as count
    FROM transactions t
    WHERE t.transaction_type='debit' AND t.counterparty != '' AND (${noTransfer}) ${dateFilter}
    GROUP BY t.counterparty
    ORDER BY total DESC
    LIMIT ?
  `).all(...params, parseInt(limit));
  res.json(merchants);
});

// ===================== ACCOUNT BALANCES =====================

app.get('/api/reports/account-balances', (req, res) => {
  const { month, year } = req.query;
  const fx = fxCaseExpr();

  let dateFilter = '';
  let params = [];
  if (month && year) {
    dateFilter = "AND strftime('%Y-%m', t.date) = ?";
    params = [`${year}-${String(month).padStart(2, '0')}`];
  } else if (year) {
    dateFilter = "AND strftime('%Y', t.date) = ?";
    params = [year];
  }

  const balances = db.prepare(`
    SELECT
      a.id, a.name, a.color, a.iban,
      SUM(CASE WHEN t.transaction_type='credit' THEN ${fx} ELSE 0 END) as total_in,
      SUM(CASE WHEN t.transaction_type='debit' THEN ${fx} ELSE 0 END) as total_out,
      SUM(CASE WHEN t.transaction_type='credit' THEN ${fx} ELSE -${fx} END) as balance,
      COUNT(t.id) as transactions
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id ${dateFilter}
    GROUP BY a.id
    ORDER BY a.name
  `).all(...params);

  const total = balances.reduce((sum, b) => sum + (b.balance || 0), 0);
  res.json({ accounts: balances, total });
});

// Account balances over time — monthly running totals per account
app.get('/api/reports/balance-history', (req, res) => {
  const { months = 12 } = req.query;
  const fx = fxCaseExpr();
  const accountIds = db.prepare('SELECT id, name, color FROM accounts ORDER BY name').all();

  if (!accountIds.length) return res.json({ months: [], accounts: [], data: [] });

  const rows = db.prepare(`
    SELECT
      strftime('%Y-%m', t.date) as month,
      t.account_id,
      SUM(CASE WHEN t.transaction_type='credit' THEN ${fx} ELSE -${fx} END) as net
    FROM transactions t
    WHERE t.account_id IS NOT NULL
    GROUP BY month, t.account_id
    ORDER BY month ASC
  `).all();

  // Build monthly net per account
  const monthlyNet = {};
  for (const r of rows) {
    if (!monthlyNet[r.month]) monthlyNet[r.month] = {};
    monthlyNet[r.month][r.account_id] = r.net;
  }

  const allMonths = Object.keys(monthlyNet).sort();
  const sliced = allMonths.slice(-parseInt(months));

  // Compute running balance
  const running = {};
  accountIds.forEach(a => { running[a.id] = 0; });

  const data = [];
  for (const m of allMonths) {
    for (const a of accountIds) {
      running[a.id] += (monthlyNet[m]?.[a.id] || 0);
    }
    if (sliced.includes(m)) {
      const point = { month: m };
      let total = 0;
      for (const a of accountIds) {
        point[`acc_${a.id}`] = Math.round(running[a.id] * 100) / 100;
        total += running[a.id];
      }
      point.total = Math.round(total * 100) / 100;
      data.push(point);
    }
  }

  res.json({
    months: sliced,
    accounts: accountIds.map(a => ({ id: a.id, name: a.name, color: a.color, key: `acc_${a.id}` })),
    data,
  });
});

// Helper: resolve month/year query params into an inclusive ISO date range.
// Returns nulls when no period is given, meaning "all time".
function resolvePeriod({ month, year }) {
  if (month && year) {
    const y = parseInt(year);
    const m = parseInt(month);
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { start, end, label: `${y}-${String(m).padStart(2, '0')}` };
  }
  if (year) {
    const y = parseInt(year);
    return { start: `${y}-01-01`, end: `${y}-12-31`, label: String(y) };
  }
  return { start: null, end: null, label: 'all' };
}

// ===================== SPEND DETAIL =====================

// Detailed breakdown of external spending: who got the money, under which
// category, from which account. Transfers between own accounts are excluded, so
// every euro here genuinely left the household.
app.get('/api/reports/spend-detail', (req, res) => {
  const { month, year } = req.query;
  const limit = Math.min(parseInt(req.query.limit || 100), 500);
  const fx = fxCaseExpr();
  const noTransfer = notTransferExpr();
  const { start, end, label } = resolvePeriod({ month, year });

  const where = [`t.transaction_type = 'debit'`, `(${noTransfer})`];
  const params = [];
  if (start) { where.push('t.date >= ? AND t.date <= ?'); params.push(start, end); }
  const whereStr = 'WHERE ' + where.join(' AND ');

  const vendors = db.prepare(`
    SELECT
      CASE WHEN t.counterparty IS NULL OR t.counterparty = '' THEN '(unknown)' ELSE t.counterparty END as vendor,
      SUM(${fx}) as total,
      COUNT(*) as count,
      AVG(${fx}) as avg_amount,
      MIN(t.date) as first_date,
      MAX(t.date) as last_date,
      MAX(c.name) as category_name,
      MAX(c.color) as category_color,
      MAX(c.icon) as category_icon
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    ${whereStr}
    GROUP BY vendor
    ORDER BY total DESC
    LIMIT ?
  `).all(...params, limit);

  const byCategory = db.prepare(`
    SELECT
      c.id, c.name, c.color, c.icon,
      p.name as parent_name,
      SUM(${fx}) as total,
      COUNT(*) as count
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN categories p ON c.parent_id = p.id
    ${whereStr}
    GROUP BY c.id
    ORDER BY total DESC
  `).all(...params);

  const byAccount = db.prepare(`
    SELECT
      a.id, a.name, a.color,
      SUM(${fx}) as total,
      COUNT(*) as count
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    ${whereStr}
    GROUP BY a.id
    ORDER BY total DESC
  `).all(...params);

  const totals = db.prepare(`
    SELECT
      COALESCE(SUM(${fx}), 0) as total_spent,
      COUNT(*) as transaction_count,
      COUNT(DISTINCT CASE WHEN t.counterparty = '' THEN NULL ELSE t.counterparty END) as vendor_count,
      COALESCE(SUM(CASE WHEN t.category_id IS NULL THEN ${fx} ELSE 0 END), 0) as uncategorized_total,
      COUNT(CASE WHEN t.category_id IS NULL THEN 1 END) as uncategorized_count
    FROM transactions t
    ${whereStr}
  `).get(...params);

  // How much moved internally in the same period — reported separately so the
  // number is visible without ever being mistaken for spending.
  const internal = db.prepare(`
    SELECT COALESCE(SUM(${fx}), 0) as total, COUNT(*) as count
    FROM transactions t
    WHERE t.transaction_type = 'debit' AND t.is_transfer = 1
    ${start ? 'AND t.date >= ? AND t.date <= ?' : ''}
  `).get(...(start ? [start, end] : []));

  const withShare = (rows) => rows.map(r => ({
    ...r,
    share: totals.total_spent > 0 ? (r.total / totals.total_spent) * 100 : 0,
  }));

  res.json({
    period: label,
    totals,
    internalTransfers: internal,
    vendors: withShare(vendors),
    byCategory: withShare(byCategory),
    byAccount: withShare(byAccount),
  });
});

// Recurring charges (subscriptions, rent, insurance, memberships).
//
// A vendor is treated as recurring when it charges across at least `minMonths`
// distinct months with a roughly stable amount. Stability is measured by relative
// spread rather than exact equality, since real subscriptions drift with price
// changes and VAT, while one-off purchases at the same shop vary wildly.
app.get('/api/reports/recurring', (req, res) => {
  const months = Math.min(parseInt(req.query.months || 12), 60);
  const minMonths = Math.max(parseInt(req.query.min_months || 3), 2);
  const tolerance = 0.25; // max coefficient of variation to still count as stable
  const fx = fxCaseExpr();
  const noTransfer = notTransferExpr();

  const rows = db.prepare(`
    SELECT
      t.counterparty as vendor,
      strftime('%Y-%m', t.date) as month,
      t.date,
      ${fx} as amount,
      c.name as category_name, c.color as category_color, c.icon as category_icon
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    WHERE t.transaction_type = 'debit'
      AND t.counterparty IS NOT NULL AND t.counterparty != ''
      AND (${noTransfer})
      AND t.date >= date('now', '-${months} months')
    ORDER BY t.date ASC
  `).all();

  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.vendor)) {
      groups.set(row.vendor, {
        vendor: row.vendor,
        category_name: row.category_name,
        category_color: row.category_color,
        category_icon: row.category_icon,
        charges: [],
        months: new Set(),
      });
    }
    const g = groups.get(row.vendor);
    g.charges.push({ date: row.date, amount: row.amount });
    g.months.add(row.month);
  }

  const latestDate = rows.length ? rows[rows.length - 1].date : null;

  const recurring = [];
  for (const g of groups.values()) {
    const monthCount = g.months.size;
    if (monthCount < minMonths) continue;

    const amounts = g.charges.map(c => c.amount);
    const mean = amounts.reduce((a, b) => a + b, 0) / amounts.length;
    if (mean <= 0) continue;
    const variance = amounts.reduce((sum, a) => sum + (a - mean) ** 2, 0) / amounts.length;
    const cv = Math.sqrt(variance) / mean;
    if (cv > tolerance) continue;

    const lastCharge = g.charges[g.charges.length - 1];
    // Monthly-ish if it hits most months in its own active span
    const sortedMonths = [...g.months].sort();
    const spanMonths = monthsBetween(sortedMonths[0], sortedMonths[sortedMonths.length - 1]) + 1;
    const coverage = monthCount / spanMonths;
    const daysSinceLast = latestDate ? daysBetweenIso(lastCharge.date, latestDate) : null;

    recurring.push({
      vendor: g.vendor,
      category_name: g.category_name,
      category_color: g.category_color,
      category_icon: g.category_icon,
      charge_count: g.charges.length,
      month_count: monthCount,
      typical_amount: Math.round(mean * 100) / 100,
      min_amount: Math.round(Math.min(...amounts) * 100) / 100,
      max_amount: Math.round(Math.max(...amounts) * 100) / 100,
      total: Math.round(amounts.reduce((a, b) => a + b, 0) * 100) / 100,
      last_charge: lastCharge.date,
      last_amount: Math.round(lastCharge.amount * 100) / 100,
      variability: Math.round(cv * 1000) / 1000,
      cadence: coverage >= 0.8 ? 'monthly' : 'irregular',
      // Two missed cycles is a reasonable signal the subscription lapsed
      active: daysSinceLast == null ? true : daysSinceLast <= 70,
    });
  }

  recurring.sort((a, b) => b.typical_amount - a.typical_amount);

  const activeOnes = recurring.filter(r => r.active);
  res.json({
    recurring,
    summary: {
      count: recurring.length,
      active_count: activeOnes.length,
      monthly_estimate: Math.round(activeOnes.reduce((sum, r) => sum + r.typical_amount, 0) * 100) / 100,
      annual_estimate: Math.round(activeOnes.reduce((sum, r) => sum + r.typical_amount, 0) * 12 * 100) / 100,
    },
  });
});

function monthsBetween(monthA, monthB) {
  const [ya, ma] = monthA.split('-').map(Number);
  const [yb, mb] = monthB.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma);
}

function daysBetweenIso(a, b) {
  const ta = Date.parse(a + 'T00:00:00Z');
  const tb = Date.parse(b + 'T00:00:00Z');
  if (isNaN(ta) || isNaN(tb)) return null;
  return Math.abs(tb - ta) / 86400000;
}

// ===================== MONTH-END RECONCILIATION =====================

// Answers "how much money is actually in the bank at the end of this period, and
// does the statement agree with the transactions I imported?"
//
// Amounts here are deliberately RAW, not FX-converted: balance_before/after come
// from the bank in the account's own currency, so converting the flows while
// leaving the balances native would break the arithmetic. The response reports
// which currencies are present so the caller can flag a mixed-currency total.
app.get('/api/reports/reconciliation', (req, res) => {
  const { month, year } = req.query;
  const { start, end, label } = resolvePeriod({ month, year });
  const accounts = db.prepare('SELECT id, name, color, iban FROM accounts ORDER BY name').all();

  // Latest known statement balance at or before a cutoff. Carries forward, so an
  // account with no activity this month still reports the cash sitting in it.
  const balanceAt = db.prepare(`
    SELECT balance_after FROM transactions
    WHERE account_id = ? AND balance_after IS NOT NULL ${end ? 'AND date <= ?' : ''}
    ORDER BY date DESC, id DESC LIMIT 1
  `);
  const balanceBefore = db.prepare(`
    SELECT balance_after FROM transactions
    WHERE account_id = ? AND balance_after IS NOT NULL AND date < ?
    ORDER BY date DESC, id DESC LIMIT 1
  `);

  const flowStmt = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN transaction_type = 'credit' THEN amount ELSE 0 END), 0) as money_in,
      COALESCE(SUM(CASE WHEN transaction_type = 'debit'  THEN amount ELSE 0 END), 0) as money_out,
      COALESCE(SUM(CASE WHEN transaction_type = 'debit'  AND is_transfer = 0 THEN amount ELSE 0 END), 0) as external_out,
      COALESCE(SUM(CASE WHEN transaction_type = 'credit' AND is_transfer = 0 THEN amount ELSE 0 END), 0) as external_in,
      COALESCE(SUM(CASE WHEN transaction_type = 'debit'  AND is_transfer = 1 THEN amount ELSE 0 END), 0) as internal_out,
      COALESCE(SUM(CASE WHEN transaction_type = 'credit' AND is_transfer = 1 THEN amount ELSE 0 END), 0) as internal_in,
      COUNT(*) as transactions,
      COUNT(balance_after) as with_balances
    FROM transactions
    WHERE account_id = ? ${start ? 'AND date >= ? AND date <= ?' : ''}
  `);

  const currencyStmt = db.prepare(`
    SELECT DISTINCT currency FROM transactions WHERE account_id = ? AND currency IS NOT NULL
  `);

  const round2 = (n) => Math.round(n * 100) / 100;
  const results = [];

  for (const acc of accounts) {
    const flowParams = start ? [acc.id, start, end] : [acc.id];
    const flow = flowStmt.get(...flowParams);

    const closingRow = end ? balanceAt.get(acc.id, end) : balanceAt.get(acc.id);
    const openingRow = start ? balanceBefore.get(acc.id, start) : null;

    const closingStatement = closingRow ? round2(closingRow.balance_after) : null;
    const openingStatement = openingRow ? round2(openingRow.balance_after) : null;

    const netFlow = round2(flow.money_in - flow.money_out);
    const derivedClosing = openingStatement != null ? round2(openingStatement + netFlow) : null;
    const difference = (closingStatement != null && derivedClosing != null)
      ? round2(closingStatement - derivedClosing)
      : null;

    const currencies = currencyStmt.all(acc.id).map(r => r.currency);

    results.push({
      id: acc.id,
      name: acc.name,
      color: acc.color,
      iban: acc.iban,
      currency: currencies.length === 1 ? currencies[0] : (currencies[0] || 'EUR'),
      currencies,
      opening_balance: openingStatement,
      closing_balance: closingStatement,
      money_in: round2(flow.money_in),
      money_out: round2(flow.money_out),
      net_flow: netFlow,
      external_spend: round2(flow.external_out),
      external_income: round2(flow.external_in),
      internal_in: round2(flow.internal_in),
      internal_out: round2(flow.internal_out),
      derived_closing: derivedClosing,
      difference,
      // Within a cent is a clean reconciliation; anything larger means the imported
      // transactions do not fully explain the movement the bank recorded.
      reconciled: difference == null ? null : Math.abs(difference) < 0.01,
      transactions: flow.transactions,
      has_statement_balances: flow.with_balances > 0 || closingStatement != null,
    });
  }

  const known = results.filter(r => r.closing_balance != null);
  const allCurrencies = [...new Set(results.flatMap(r => r.currencies))];

  res.json({
    period: label,
    period_start: start,
    period_end: end,
    accounts: results,
    totals: {
      // Total money in the bank: the sum of each account's closing statement balance
      total_balance: round2(known.reduce((sum, r) => sum + r.closing_balance, 0)),
      accounts_with_balance: known.length,
      accounts_missing_balance: results.length - known.length,
      money_in: round2(results.reduce((sum, r) => sum + r.money_in, 0)),
      money_out: round2(results.reduce((sum, r) => sum + r.money_out, 0)),
      external_spend: round2(results.reduce((sum, r) => sum + r.external_spend, 0)),
      external_income: round2(results.reduce((sum, r) => sum + r.external_income, 0)),
      internal_moved: round2(results.reduce((sum, r) => sum + r.internal_out, 0)),
      unreconciled: results.filter(r => r.reconciled === false).length,
      mixed_currency: allCurrencies.length > 1,
      currencies: allCurrencies,
    },
  });
});

// ===================== BACKUP & RESTORE =====================

const restoreUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

// --- Full database backup/restore ---

app.get('/api/backup', async (req, res) => {
  const dbPath = process.env.DB_PATH || path.join(__dirname, '../data/cheltuieli.db');
  const backupPath = path.join(os.tmpdir(), `cheltuieli_backup_${Date.now()}.db`);
  try {
    await db.backup(backupPath);
    const filename = `cheltuieli-backup-${new Date().toISOString().slice(0, 10)}.db`;
    res.download(backupPath, filename, () => {
      try { fs.unlinkSync(backupPath); } catch {}
    });
  } catch (e) {
    res.status(500).json({ error: 'Backup failed: ' + e.message });
  }
});

app.post('/api/restore', restoreUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const dbPath = process.env.DB_PATH || path.join(__dirname, '../data/cheltuieli.db');
  const tmpPath = path.join(os.tmpdir(), `cheltuieli_restore_${Date.now()}.db`);
  try {
    fs.writeFileSync(tmpPath, req.file.buffer);
    const testDb = new Database(tmpPath, { readonly: true });
    const check = testDb.pragma('integrity_check');
    const tables = testDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
    testDb.close();
    if (check[0]?.integrity_check !== 'ok') {
      fs.unlinkSync(tmpPath);
      return res.status(400).json({ error: 'Integrity check failed — not a valid SQLite database' });
    }
    const required = ['transactions', 'categories', 'users'];
    if (!required.every(t => tables.includes(t))) {
      fs.unlinkSync(tmpPath);
      return res.status(400).json({ error: 'Invalid backup — missing required tables' });
    }
    db.close();
    fs.copyFileSync(tmpPath, dbPath);
    try { fs.unlinkSync(tmpPath); } catch {}
    res.json({ ok: true, message: 'Database restored. Server is restarting…' });
    setTimeout(() => process.exit(1), 800);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch {}
    res.status(400).json({ error: 'Restore failed: ' + e.message });
  }
});

// --- Configuration export/import (settings, accounts, categories, rules — no transactions) ---

app.get('/api/config/export', (req, res) => {
  const config = {
    version: 1,
    exported_at: new Date().toISOString(),
    settings: db.prepare('SELECT key, value FROM settings').all(),
    accounts: db.prepare('SELECT name, iban, color FROM accounts').all(),
    categories: db.prepare('SELECT name, color, icon, parent_id FROM categories').all().map(c => {
      if (c.parent_id) {
        const parent = db.prepare('SELECT name FROM categories WHERE id = ?').get(c.parent_id);
        c.parent_name = parent ? parent.name : null;
      }
      delete c.parent_id;
      return c;
    }),
    rules: db.prepare(`
      SELECT r.keyword, r.match_field, r.priority, c.name as category_name
      FROM auto_rules r LEFT JOIN categories c ON r.category_id = c.id
    `).all(),
  };
  res.setHeader('Content-Disposition', `attachment; filename="cheltuieli-config-${new Date().toISOString().slice(0, 10)}.json"`);
  res.setHeader('Content-Type', 'application/json');
  res.json(config);
});

app.post('/api/config/import', express.json({ limit: '5mb' }), (req, res) => {
  const config = req.body;
  if (!config || !config.version) {
    return res.status(400).json({ error: 'Invalid configuration file' });
  }

  const results = { settings: 0, accounts: 0, categories: 0, rules: 0 };

  try {
    db.transaction(() => {
      // Import settings
      if (config.settings?.length) {
        const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        for (const s of config.settings) {
          upsert.run(s.key, s.value);
          results.settings++;
        }
      }

      // Import accounts
      if (config.accounts?.length) {
        const insert = db.prepare('INSERT OR IGNORE INTO accounts (name, iban, color) VALUES (?, ?, ?)');
        for (const a of config.accounts) {
          const r = insert.run(a.name, a.iban, a.color || '#6366f1');
          if (r.changes) results.accounts++;
        }
      }

      // Import categories (parents first, then children)
      if (config.categories?.length) {
        const parents = config.categories.filter(c => !c.parent_name);
        const children = config.categories.filter(c => c.parent_name);
        const insertCat = db.prepare('INSERT OR IGNORE INTO categories (name, color, icon, parent_id) VALUES (?, ?, ?, ?)');

        for (const c of parents) {
          const r = insertCat.run(c.name, c.color || '#6366f1', c.icon || '📦', null);
          if (r.changes) results.categories++;
        }
        for (const c of children) {
          const parent = db.prepare('SELECT id FROM categories WHERE name = ?').get(c.parent_name);
          const r = insertCat.run(c.name, c.color || '#6366f1', c.icon || '📦', parent ? parent.id : null);
          if (r.changes) results.categories++;
        }
      }

      // Import rules
      if (config.rules?.length) {
        const insertRule = db.prepare('INSERT INTO auto_rules (keyword, match_field, priority, category_id) VALUES (?, ?, ?, ?)');
        for (const r of config.rules) {
          const cat = db.prepare('SELECT id FROM categories WHERE name = ?').get(r.category_name);
          if (!cat) continue;
          // Skip if identical rule already exists
          const exists = db.prepare('SELECT id FROM auto_rules WHERE keyword = ? AND category_id = ?').get(r.keyword, cat.id);
          if (exists) continue;
          insertRule.run(r.keyword, r.match_field || 'description', r.priority || 0, cat.id);
          results.rules++;
        }
      }
    })();

    res.json({ ok: true, imported: results });
  } catch (e) {
    res.status(500).json({ error: 'Import failed: ' + e.message });
  }
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/dist/index.html'));
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n🏦 Cheltuieli running on http://0.0.0.0:${PORT}\n`);
  });
}

module.exports = app;
