const request = require('supertest');
const { createApp, cleanup, login, auth } = require('./helpers');

let app, db, dbPath, tok;
let currentId, savingsId, depositId;

// Helper: ISO date N months before the first of this month, so recurring-charge
// tests stay inside the rolling window the endpoint queries.
function monthsAgo(n, day = 10) {
  const d = new Date();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, day));
  return target.toISOString().slice(0, 10);
}

beforeAll(async () => {
  ({ app, db, dbPath } = createApp());
  tok = await login(app);

  const accounts = (await request(app).get('/api/accounts').set(auth(tok))).body;
  currentId = accounts.find(a => a.iban === '865474001').id;
  savingsId = accounts.find(a => a.iban === '869898825').id;
  depositId = accounts.find(a => a.iban === '880287152').id;

  // Designate a spending account. Under the new model this scopes salary
  // detection only — it must NOT restrict which debits count as spending.
  await request(app).put('/api/settings').set(auth(tok)).send({
    spending_account_id: String(currentId),
    salary_keywords: 'Amazon,Workiva',
    exclude_transfers: '1',
    transfer_match_days: '3',
  });
});

afterAll(() => cleanup({ db, dbPath }));

describe('Spend = external outflow from every account', () => {
  beforeAll(async () => {
    const insert = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id)
      VALUES (?, ?, ?, ?, ?, 'EUR', ?)
    `);
    db.transaction(() => {
      // External vendor spending from the designated spending account
      insert.run('2025-03-04', 40, 'Groceries run', 'Albert Heijn', 'debit', currentId);
      // External vendor spending from a DIFFERENT account — previously invisible
      insert.run('2025-03-05', 60, 'Annual insurance', 'Insurer BV', 'debit', savingsId);
      // Salary into the spending account
      insert.run('2025-03-06', 3000, 'Monthly salary', 'Amazon EU', 'credit', currentId);
      // Interest: real money arriving, but not salary, so not income
      insert.run('2025-03-07', 12.5, 'CREDIT INTEREST', 'Bank', 'credit', savingsId);
    })();
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});
  });

  it('counts external debits from non-spending accounts as spend', async () => {
    const res = await request(app).get('/api/reports/summary?month=3&year=2025').set(auth(tok));
    expect(res.status).toBe(200);
    // 40 from the current account + 60 from savings
    expect(res.body.totals.total_spent).toBe(100);
  });

  it('counts only salary as income, excluding interest', async () => {
    const res = await request(app).get('/api/reports/summary?month=3&year=2025').set(auth(tok));
    expect(res.body.totals.total_income).toBe(3000);
  });

  it('lists merchants from every account, not just the spending account', async () => {
    const res = await request(app).get('/api/stats/top-merchants?month=3&year=2025').set(auth(tok));
    const names = res.body.map(m => m.counterparty);
    expect(names).toContain('Albert Heijn');
    expect(names).toContain('Insurer BV');
  });
});

describe('Transfer detection by amount/date pairing', () => {
  beforeAll(async () => {
    const insert = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id)
      VALUES (?, ?, ?, ?, ?, 'EUR', ?)
    `);
    db.transaction(() => {
      // Both legs of a transfer with NO account number anywhere in the text —
      // text matching cannot see this, only pairing can.
      insert.run('2025-04-10', 750, 'Overboeking eigen rekening', 'Personal account', 'debit', currentId);
      insert.run('2025-04-11', 750, 'Bijschrijving', 'Personal account', 'credit', savingsId);
      // A genuine external payment of the same value but outside the match window
      insert.run('2025-04-25', 750, 'New laptop', 'Coolblue', 'debit', currentId);
    })();
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});
  });

  it('flags both legs of an untexted transfer', () => {
    const debit = db.prepare("SELECT is_transfer, transfer_pair_id FROM transactions WHERE description = 'Overboeking eigen rekening'").get();
    const credit = db.prepare("SELECT is_transfer, transfer_pair_id FROM transactions WHERE description = 'Bijschrijving'").get();
    expect(debit.is_transfer).toBe(1);
    expect(credit.is_transfer).toBe(1);
    expect(debit.transfer_pair_id).toBe(credit.transfer_pair_id);
    expect(debit.transfer_pair_id).not.toBeNull();
  });

  it('leaves an external payment of the same amount alone', () => {
    const row = db.prepare("SELECT is_transfer FROM transactions WHERE description = 'New laptop'").get();
    expect(row.is_transfer).toBe(0);
  });

  it('excludes the transfer from spend but keeps the real purchase', async () => {
    const res = await request(app).get('/api/reports/summary?month=4&year=2025').set(auth(tok));
    // Only the 750 laptop counts; the 750 transfer does not
    expect(res.body.totals.total_spent).toBe(750);
  });

  it('excludes the transfer credit from income', async () => {
    const res = await request(app).get('/api/reports/summary?month=4&year=2025').set(auth(tok));
    expect(res.body.totals.total_income).toBe(0);
  });

  it('does not pair two unrelated external transactions of equal value', async () => {
    const insert = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id)
      VALUES (?, ?, ?, ?, ?, 'EUR', ?)
    `);
    db.transaction(() => {
      // Same amount, same day, different own accounts — but two clearly distinct
      // external parties, so this is coincidence, not a transfer.
      insert.run('2025-05-09', 64, 'Weekly shop', 'Jumbo', 'debit', currentId);
      insert.run('2025-05-09', 64, 'Quarterly interest', 'ABN AMRO Rente', 'credit', savingsId);
    })();
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});

    const debit = db.prepare("SELECT is_transfer FROM transactions WHERE counterparty = 'Jumbo'").get();
    const credit = db.prepare("SELECT is_transfer FROM transactions WHERE counterparty = 'ABN AMRO Rente'").get();
    expect(debit.is_transfer).toBe(0);
    expect(credit.is_transfer).toBe(0);

    // The grocery spend must survive
    const res = await request(app).get('/api/reports/summary?month=5&year=2025').set(auth(tok));
    expect(res.body.totals.total_spent).toBe(64);
  });

  it('is idempotent across repeated runs', async () => {
    const before = db.prepare('SELECT COUNT(*) as c FROM transactions WHERE is_transfer = 1').get().c;
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});
    const after = db.prepare('SELECT COUNT(*) as c FROM transactions WHERE is_transfer = 1').get().c;
    expect(after).toBe(before);
  });
});

describe('GET /api/reports/spend-detail', () => {
  it('breaks spending down by vendor', async () => {
    const res = await request(app).get('/api/reports/spend-detail?month=3&year=2025').set(auth(tok));
    expect(res.status).toBe(200);
    expect(res.body.totals.total_spent).toBe(100);
    const vendors = res.body.vendors.map(v => v.vendor);
    expect(vendors).toContain('Albert Heijn');
    expect(vendors).toContain('Insurer BV');
    const insurer = res.body.vendors.find(v => v.vendor === 'Insurer BV');
    expect(insurer.total).toBe(60);
    expect(insurer.count).toBe(1);
    expect(insurer.share).toBeCloseTo(60, 1);
  });

  it('breaks spending down by account', async () => {
    const res = await request(app).get('/api/reports/spend-detail?month=3&year=2025').set(auth(tok));
    const byAccount = res.body.byAccount;
    expect(byAccount.find(a => a.id === savingsId).total).toBe(60);
    expect(byAccount.find(a => a.id === currentId).total).toBe(40);
  });

  it('reports internal transfers separately from spend', async () => {
    const res = await request(app).get('/api/reports/spend-detail?month=4&year=2025').set(auth(tok));
    expect(res.body.totals.total_spent).toBe(750);
    expect(res.body.internalTransfers.total).toBe(750);
    expect(res.body.internalTransfers.count).toBe(1);
  });
});

describe('GET /api/reports/recurring', () => {
  beforeAll(async () => {
    const insert = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id)
      VALUES (?, ?, ?, ?, 'debit', 'EUR', ?)
    `);
    db.transaction(() => {
      // Stable monthly charge with slight price drift — a subscription
      [10.99, 10.99, 11.99, 11.99].forEach((amt, i) => {
        insert.run(monthsAgo(3 - i), amt, 'Spotify Premium', 'Spotify', currentId);
      });
      // Same vendor every month but wildly varying amounts — not a subscription
      [12, 140, 8, 96].forEach((amt, i) => {
        insert.run(monthsAgo(3 - i), amt, 'Groceries', 'Random Shop', currentId);
      });
    })();
    await request(app).post('/api/transactions/redetect-transfers').set(auth(tok)).send({});
  });

  it('detects a stable monthly charge as recurring', async () => {
    const res = await request(app).get('/api/reports/recurring').set(auth(tok));
    expect(res.status).toBe(200);
    const spotify = res.body.recurring.find(r => r.vendor === 'Spotify');
    expect(spotify).toBeDefined();
    expect(spotify.month_count).toBe(4);
    expect(spotify.cadence).toBe('monthly');
    expect(spotify.typical_amount).toBeCloseTo(11.49, 2);
  });

  it('ignores a vendor whose amounts vary wildly', async () => {
    const res = await request(app).get('/api/reports/recurring').set(auth(tok));
    expect(res.body.recurring.find(r => r.vendor === 'Random Shop')).toBeUndefined();
  });

  it('estimates the monthly subscription load', async () => {
    const res = await request(app).get('/api/reports/recurring').set(auth(tok));
    expect(res.body.summary.monthly_estimate).toBeGreaterThan(0);
    expect(res.body.summary.annual_estimate).toBeCloseTo(res.body.summary.monthly_estimate * 12, 1);
  });
});

describe('GET /api/reports/reconciliation', () => {
  beforeAll(() => {
    const insert = db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id, balance_before, balance_after)
      VALUES (?, ?, ?, ?, ?, 'EUR', ?, ?, ?)
    `);
    db.transaction(() => {
      // Deposit account: closing balance in the prior month establishes the opening
      insert.run('2025-06-20', 500, 'Opening top-up', 'Self', 'credit', depositId, 700, 1200);
      // June closes at 1200 → July opens at 1200
      insert.run('2025-07-05', 200, 'Repair invoice', 'Handyman', 'debit', depositId, 1200, 1000);
      insert.run('2025-07-18', 50, 'Refund', 'Handyman', 'credit', depositId, 1000, 1050);
    })();
  });

  it('carries the opening balance forward from the previous month', async () => {
    const res = await request(app).get('/api/reports/reconciliation?month=7&year=2025').set(auth(tok));
    expect(res.status).toBe(200);
    const acc = res.body.accounts.find(a => a.id === depositId);
    expect(acc.opening_balance).toBe(1200);
    expect(acc.closing_balance).toBe(1050);
  });

  it('reconciles opening + in - out against the statement closing balance', async () => {
    const res = await request(app).get('/api/reports/reconciliation?month=7&year=2025').set(auth(tok));
    const acc = res.body.accounts.find(a => a.id === depositId);
    expect(acc.money_in).toBe(50);
    expect(acc.money_out).toBe(200);
    expect(acc.derived_closing).toBe(1050);
    expect(acc.difference).toBe(0);
    expect(acc.reconciled).toBe(true);
  });

  it('flags an account whose transactions do not explain the balance change', async () => {
    // A statement balance that jumps without a matching transaction — exactly the
    // signature of a month that was only partially imported.
    db.prepare(`
      INSERT INTO transactions (date, amount, description, counterparty, transaction_type, currency, account_id, balance_before, balance_after)
      VALUES ('2025-07-25', 10, 'Small fee', 'Bank', 'debit', 'EUR', ?, 1050, 600)
    `).run(depositId);

    const res = await request(app).get('/api/reports/reconciliation?month=7&year=2025').set(auth(tok));
    const acc = res.body.accounts.find(a => a.id === depositId);
    expect(acc.closing_balance).toBe(600);
    expect(acc.derived_closing).toBe(1040); // 1200 + 50 - 210
    expect(acc.reconciled).toBe(false);
    expect(res.body.totals.unreconciled).toBeGreaterThanOrEqual(1);
  });

  it('reports total money in the bank across accounts', async () => {
    const res = await request(app).get('/api/reports/reconciliation?month=7&year=2025').set(auth(tok));
    const withBalance = res.body.accounts.filter(a => a.closing_balance != null);
    const expected = withBalance.reduce((sum, a) => sum + a.closing_balance, 0);
    expect(res.body.totals.total_balance).toBeCloseTo(expected, 2);
    expect(res.body.totals.accounts_with_balance).toBe(withBalance.length);
  });

  it('separates external spend from internal movement per account', async () => {
    const res = await request(app).get('/api/reports/reconciliation?month=4&year=2025').set(auth(tok));
    const current = res.body.accounts.find(a => a.id === currentId);
    // April on the current account: 750 transfer out + 750 laptop out
    expect(current.money_out).toBe(1500);
    expect(current.external_spend).toBe(750);
    expect(current.internal_out).toBe(750);
  });
});
