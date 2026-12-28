// Investitii: private section built from monthly portfolio reports.
// It has its own tables and never touches transactions, accounts or any report in the rest of the app.
const express = require('express');
const multer = require('multer');
const db = require('./db');
const { parseReport } = require('./investitii-parser');
const { analyse } = require('./investitii-analysis');

db.exec(`
  CREATE TABLE IF NOT EXISTS investitii_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_date TEXT NOT NULL UNIQUE,
    inception_date TEXT,
    currency TEXT,
    net_assets REAL NOT NULL,
    total_assets REAL NOT NULL,
    liabilities REAL,
    mom_pct REAL,
    return_ron REAL,
    return_pct REAL,
    annualized_pct REAL,
    benchmark_pct REAL,
    performance_fee REAL,
    fee_accrued REAL,
    fee_paid REAL,
    fee_due REAL,
    prev_total_assets REAL,
    prev_liabilities REAL,
    prev_net_assets REAL,
    warnings TEXT NOT NULL DEFAULT '[]',
    imported_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS investitii_holdings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES investitii_reports(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, -- fund, stock, cash, receivable
    symbol TEXT, name TEXT, quantity REAL, currency TEXT,
    cost_price REAL, cost_value REAL, price REAL, value_ron REAL NOT NULL, market TEXT
  );
  CREATE TABLE IF NOT EXISTS investitii_flows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES investitii_reports(id) ON DELETE CASCADE,
    date TEXT NOT NULL, currency TEXT, amount REAL, amount_ron REAL NOT NULL, details TEXT
  );
  CREATE TABLE IF NOT EXISTS investitii_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id INTEGER NOT NULL REFERENCES investitii_reports(id) ON DELETE CASCADE,
    date TEXT NOT NULL, symbol TEXT, kind TEXT, type TEXT, -- buy, sell, transfer
    quantity REAL, price REAL, currency TEXT, commission REAL, net_ron REAL
  );
`);
try { db.exec('ALTER TABLE investitii_reports ADD COLUMN target_romania_pct REAL'); } catch {}

const COLUMNS = {
  investitii_reports: ['report_date', 'inception_date', 'currency', 'net_assets', 'total_assets', 'liabilities', 'mom_pct', 'return_ron', 'return_pct', 'annualized_pct', 'benchmark_pct', 'performance_fee', 'fee_accrued', 'fee_paid', 'fee_due', 'prev_total_assets', 'prev_liabilities', 'prev_net_assets', 'target_romania_pct', 'warnings'],
  investitii_holdings: ['report_id', 'kind', 'symbol', 'name', 'quantity', 'currency', 'cost_price', 'cost_value', 'price', 'value_ron', 'market'],
  investitii_flows: ['report_id', 'date', 'currency', 'amount', 'amount_ron', 'details'],
  investitii_trades: ['report_id', 'date', 'symbol', 'kind', 'type', 'quantity', 'price', 'currency', 'commission', 'net_ron'],
};
function insert(table, row) {
  const cols = COLUMNS[table];
  return db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map(c => row[c] ?? null)).lastInsertRowid;
}

// Importing a month again replaces it
const saveReport = db.transaction((r) => {
  db.prepare('DELETE FROM investitii_reports WHERE report_date = ?').run(r.report_date);
  const report_id = insert('investitii_reports', { ...r, warnings: JSON.stringify(r.warnings) });
  r.holdings.forEach(h => insert('investitii_holdings', { ...h, report_id }));
  r.flows.forEach(f => insert('investitii_flows', { ...f, report_id }));
  r.trades.forEach(t => insert('investitii_trades', { ...t, report_id }));
});

function loadReports() {
  const of = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE report_id = ? ORDER BY id`).all(id);
  return db.prepare('SELECT * FROM investitii_reports ORDER BY report_date').all().map(r => ({
    ...r,
    warnings: JSON.parse(r.warnings),
    holdings: of('investitii_holdings', r.id),
    flows: of('investitii_flows', r.id),
    trades: of('investitii_trades', r.id),
  }));
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 36 } });
const router = express.Router();

router.get('/', (req, res) => {
  const reports = loadReports();
  res.json({
    analysis: analyse(reports),
    reports: reports.map(r => ({ report_date: r.report_date, net_assets: r.net_assets, imported_at: r.imported_at, warnings: r.warnings })),
  });
});

// With ?preview=1 the files are read and checked but nothing is saved
router.post('/import', upload.array('files'), async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'No files uploaded' });
  const preview = req.query.preview === '1';
  const results = [];
  for (const file of req.files) {
    const filename = Buffer.from(file.originalname, 'latin1').toString('utf8');
    try {
      const r = await parseReport(file.buffer);
      const replaces = !!db.prepare('SELECT 1 FROM investitii_reports WHERE report_date = ?').get(r.report_date);
      if (!preview) saveReport(r);
      results.push({
        filename, ok: true, replaces, report_date: r.report_date, net_assets: r.net_assets,
        positions: r.holdings.filter(h => h.kind === 'fund' || h.kind === 'stock').length,
        trades: r.trades.length, warnings: r.warnings,
      });
    } catch (e) {
      results.push({ filename, ok: false, error: e.message });
    }
  }
  res.json({ preview, results });
});

router.delete('/reports/:date', (req, res) => {
  const { changes } = db.prepare('DELETE FROM investitii_reports WHERE report_date = ?').run(req.params.date);
  if (!changes) return res.status(404).json({ error: 'Report not found' });
  res.json({ ok: true });
});

module.exports = router;
