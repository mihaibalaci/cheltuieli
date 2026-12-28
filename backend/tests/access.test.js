const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createApp, cleanup, login, auth } = require('./helpers');

let app, db, dbPath, adminTok, mihaiTok, alexaTok, ids;

beforeAll(async () => {
  ({ app, db, dbPath } = createApp());
  adminTok = await login(app);
  for (const username of ['mihai', 'alexa', 'temp']) {
    await request(app).post('/api/auth/users').set(auth(adminTok)).send({ username, password: 'pass123' });
  }
  mihaiTok = await login(app, 'mihai', 'pass123');
  alexaTok = await login(app, 'alexa', 'pass123');
  ids = Object.fromEntries(db.prepare('SELECT username, id FROM users').all().map(u => [u.username, u.id]));
});

afterAll(() => cleanup({ db, dbPath }));

describe('admin-only actions', () => {
  it.each([
    ['get', () => '/api/auth/users'],
    ['post', () => '/api/auth/users'],
    ['delete', () => `/api/auth/users/${ids.mihai}`],
    ['get', () => '/api/backup'],
    ['post', () => '/api/restore'],
  ])('refuses %s for a regular user', async (method, url) => {
    const res = await request(app)[method](url()).set(auth(alexaTok));
    expect(res.status).toBe(403);
  });

  it('allows mihai', async () => {
    expect((await request(app).get('/api/auth/users').set(auth(mihaiTok))).status).toBe(200);
    expect((await request(app).get('/api/backup').set(auth(mihaiTok))).status).toBe(200);
  });

  it('reports is_admin on login and /me', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: 'mihai', password: 'pass123' });
    expect(res.body.user.is_admin).toBe(true);
    expect((await request(app).get('/api/auth/me').set(auth(alexaTok))).body.is_admin).toBe(false);
  });
});

describe('regular user and their own account', () => {
  const put = (id, body) => request(app).put(`/api/auth/users/${id}`).set(auth(alexaTok)).send(body);

  it("cannot change someone else's password or email", async () => {
    expect((await put(ids.mihai, { password: 'hacked123' })).status).toBe(403);
    expect((await put(ids.mihai, { email: 'alexa@test.com' })).status).toBe(403);
    expect(await login(app, 'mihai', 'pass123')).toBeDefined();
  });

  it('can change own email, but not own password without the current one', async () => {
    expect((await put(ids.alexa, { email: 'alexa@test.com' })).status).toBe(200);
    expect((await put(ids.alexa, { password: 'another123' })).status).toBe(403);
  });

  it('can change own password with the current one', async () => {
    const res = await request(app).put('/api/auth/password').set(auth(alexaTok))
      .send({ current_password: 'pass123', new_password: 'pass456' });
    expect(res.status).toBe(200);
  });

  it('keeps access to the shared parts of the app', async () => {
    for (const url of ['/api/transactions', '/api/reports/summary', '/api/settings', '/api/accounts']) {
      expect((await request(app).get(url).set(auth(alexaTok))).status).toBe(200);
    }
  });
});

describe('tokens', () => {
  it('rejects a token signed with the old default secret', async () => {
    const forged = jwt.sign({ id: ids.admin, username: 'admin' }, 'cheltuieli-change-this-secret');
    expect((await request(app).get('/api/auth/me').set(auth(forged))).status).toBe(401);
  });

  it("rejects a deleted user's token", async () => {
    const tok = await login(app, 'temp', 'pass123');
    await request(app).delete(`/api/auth/users/${ids.temp}`).set(auth(adminTok));
    expect((await request(app).get('/api/transactions').set(auth(tok))).status).toBe(401);
  });
});

describe('fx settings', () => {
  it('never puts a crafted setting name into report SQL', async () => {
    // GBP has no configured rate, so a crafted clause would be the first one to match
    db.prepare("INSERT INTO transactions (date, amount, transaction_type, currency) VALUES ('2024-01-01', 10, 'debit', 'GBP')").run();
    const total = async () =>
      (await request(app).get('/api/reports/summary').set(auth(alexaTok))).body.totals.total_spent;
    expect(await total()).toBe(10);
    await request(app).put('/api/settings').set(auth(alexaTok))
      .send({ "fx_A' THEN 0 WHEN 1=1 THEN (SELECT COUNT(*) FROM users) + 1000 WHEN t.currency = 'B": '1' });
    expect(await total()).toBe(10);
  });
});
