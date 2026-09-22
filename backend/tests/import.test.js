const request = require('supertest');
const path = require('path');
const { createApp, cleanup, login, auth } = require('./helpers');

let app, db, dbPath, tok;

beforeAll(async () => {
  ({ app, db, dbPath } = createApp());
  tok = await login(app);
});

afterAll(() => cleanup({ db, dbPath }));

describe('POST /api/import', () => {
  it('rejects request without file', async () => {
    const res = await request(app)
      .post('/api/import')
      .set(auth(tok));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no file/i);
  });

  it('imports a CSV tab-delimited file', async () => {
    const csvContent = [
      '865474001\tEUR\t20240315\t1000.00\t950.00\t20240315\t-50.00\tAlbert Heijn betaling',
      '865474001\tEUR\t20240316\t950.00\t2950.00\t20240316\t2000.00\tSalaris Employer BV',
    ].join('\n');

    const res = await request(app)
      .post('/api/import')
      .set(auth(tok))
      .attach('file', Buffer.from(csvContent), 'export.csv');
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(2);
    expect(res.body.skipped).toBe(0);
    expect(res.body.batchId).toBeDefined();
  });

  it('skips duplicate transactions on re-import', async () => {
    const csvContent = [
      '865474001\tEUR\t20240315\t1000.00\t950.00\t20240315\t-50.00\tAlbert Heijn betaling',
    ].join('\n');

    const res = await request(app)
      .post('/api/import')
      .set(auth(tok))
      .attach('file', Buffer.from(csvContent), 'export2.csv');
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(0);
    expect(res.body.skipped).toBe(1);
  });

  it('keeps repeated identical statement lines as separate transactions', async () => {
    // Three genuine €500 transfers on the same day, distinguishable only by their
    // running balance. Treating them as duplicates would destroy €1000 of movement.
    const csvContent = [
      '869898825\tEUR\t20240401\t2000.00\t1500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1500.00\t1000.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1000.00\t500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
    ].join('\n');

    const res = await request(app)
      .post('/api/import')
      .set(auth(tok))
      .attach('file', Buffer.from(csvContent), 'repeats.csv');
    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(3);
    expect(res.body.skipped).toBe(0);
  });

  it('still skips the whole file when the same statement is re-imported', async () => {
    const csvContent = [
      '869898825\tEUR\t20240401\t2000.00\t1500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1500.00\t1000.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1000.00\t500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
    ].join('\n');

    const res = await request(app)
      .post('/api/import')
      .set(auth(tok))
      .attach('file', Buffer.from(csvContent), 'repeats-again.csv');
    expect(res.body.inserted).toBe(0);
    expect(res.body.skipped).toBe(3);
  });

  it('inserts only the genuinely new rows when a statement overlaps', async () => {
    // Same day and amount, four lines this time — one more than already stored
    const csvContent = [
      '869898825\tEUR\t20240401\t2000.00\t1500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1500.00\t1000.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t1000.00\t500.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
      '869898825\tEUR\t20240401\t500.00\t0.00\t20240401\t-500.00\tSEPA Overboeking eigen rekening',
    ].join('\n');

    const res = await request(app)
      .post('/api/import')
      .set(auth(tok))
      .attach('file', Buffer.from(csvContent), 'repeats-overlap.csv');
    expect(res.body.inserted).toBe(1);
    expect(res.body.skipped).toBe(3);
  });

  it('persists statement balances on import', async () => {
    const row = db.prepare(
      "SELECT balance_before, balance_after FROM transactions WHERE description LIKE '%Albert Heijn betaling%' LIMIT 1"
    ).get();
    expect(row.balance_before).toBe(1000);
    expect(row.balance_after).toBe(950);
  });

  it('auto-categorizes using existing rules', async () => {
    // "Albert Heijn" rule is seeded by default → Groceries
    const txs = (await request(app)
      .get('/api/transactions?search=Albert%20Heijn%20betaling')
      .set(auth(tok))).body.transactions;
    const matched = txs.find(t => t.description.includes('Albert Heijn betaling'));
    expect(matched).toBeDefined();
    expect(matched.category_id).not.toBeNull();
  });
});

describe('GET /api/import/batches', () => {
  it('returns import history', async () => {
    const res = await request(app)
      .get('/api/import/batches')
      .set(auth(tok));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(1);
    expect(res.body[0]).toMatchObject({
      filename: expect.any(String),
      transaction_count: expect.any(Number),
    });
  });
});
