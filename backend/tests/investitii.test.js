const request = require('supertest');
const { createApp, cleanup, login, auth } = require('./helpers');

// Invented figures in the layout of the real reports ("|" marks a column gap)
const FLOWS = {
  jan: ['05/01/2030 | EUR | 200.00 | 1,000.00'],
  mar: ['05/01/2030 | EUR | 200.00 | 1,000.00', '10/02/2030 | USD | 2.00 | 10.00'], // transfer recorded too low
  apr: ['05/01/2030 | EUR | 200.00 | 1,000.00', '10/02/2030 | USD | 2,000.00 | 9,000.00'],
};
function report({ date, net, assets, prevNet, prevAssets, mom, ret, bench, funds = '', stocks = '', cash, flows, trades = '', fee, fundsTotal, stocksTotal, cnp = '1900101000000' }) {
  const total = flows.reduce((s, f) => s + parseFloat(f.split('|')[3].replace(/,/g, '')), 0).toFixed(2);
  return `Raport portofoliu privat la data de ${date}
CNP: ${cnp}
data raportarii | (evolutie fata de 05/01/2030 ) | contului fata de 05/01/2030
RON | ${net} | ${mom}% | ${ret}% | 1.00% | 1
Activ total (RON)
${assets} | ${prevAssets} | 0.00
Total obligatii
(RON) | 10.00 | 10.00 | 0.00
Activ net (RON) | ${net} | ${prevNet} | 0.00
Randament obtinut | Comision de performanta* (RON)
0.00 | 0
Obiectiv de randament (%)
${bench}%
 Detaliere plasamente
${funds && `Plasamente in fonduri\n${funds}\nTOTAL | ${fundsTotal}`}
${stocks && `Portofoliu actiuni\n${stocks}\nTOTAL | ${stocksTotal}`}
Disponibil la intermediari
1 BROKER | EUR | ${cash}
TOTAL | ${cash}
Total activ la data raportarii (RON) | ${assets}
 Detaliere obligatii
TOTAL | 0.00 | ${fee} | 0.00 | 10.00
Istoric obiectiv
BETTRN INDEX
05/01/2030 | 05/01/2031
* 30%+NDDUWI
1 INDEX * 70%
Alimentari si retrageri cont individual
${flows.map(f => '1 ' + f + ' | Alimentare - ').join('\n')}
TOTAL | ${total}
 Detaliere tranzactii
${trades}`;
}
const JAN = report({ date: '31.01.2030', net: '1,010.00', assets: '1,020.00', prevNet: '0.00', prevAssets: '0.00', mom: '1.00', ret: '1.00', bench: '2.00', cash: '1,020.00', flows: FLOWS.jan, fee: '10.00' });
const MAR = report({ date: '31.03.2030', net: '9,490.00', assets: '9,500.00', prevNet: '9,990.00', prevAssets: '10,000.00', mom: '-5.00', ret: '800.00', bench: '3.00', cash: '500.00', flows: FLOWS.mar, fee: '30.00',
  funds: '1 FUNDX | 100.000000 | 8.00 | EUR | 4,000.00', fundsTotal: '4,000.00',
  stocks: '1 ACME CORP | ACM | 10 | USD | 90.0000 | 900.00 | 100.0000 | 5,000.00 | NYSE', stocksTotal: '5,000.00' });
const APR = report({ date: '30.04.2030', net: '9,964.50', assets: '9,974.50', prevNet: '9,490.00', prevAssets: '9,500.00', mom: '5.00', ret: '-1.00', bench: '4.00', cash: '474.50', flows: FLOWS.apr, fee: '40.00',
  funds: '1 FUNDX | 50.000000 | 10.00 | EUR | 2,500.00', fundsTotal: '2,500.00',
  stocks: 'XETRA\nACME CORP | ACM | 10 | USD | 90.0000 | 900.00 | 100.0000 | 5,000.00 | EXCHANGE\n1 | GERMANY\n1 NEWCO SA | NEW | 20 | USD | 11.0000 | 220.00 | 20.0000 | 2,000.00 | XETRA', stocksTotal: '7,000.00',
  trades: `Tranzactii cu unitati de fond
1 FUNDX | 10/04/2030 | Rascumparare | 50.000000 | 9.00 | EUR | 1.00 | -2,240.00
Tranzactii cu actiuni / drepturi de preferinta/alocare
1 NEW | 11/04/2030 | Cumparare | 20 | 10.0000 | EUR | 20.00 | 1,100.00` });

let app, db, dbPath, tok, alexa;
const get = t => request(app).get('/api/investitii').set(auth(t));
const send = (texts, query = '', t = tok) => texts.reduce(
  (r, text, i) => r.attach('files', Buffer.from(text), `r${i}.pdf`), request(app).post('/api/investitii/import' + query).set(auth(t)));

beforeAll(async () => {
  jest.doMock('pdf-parse', () => async buffer => ({ text: buffer.toString() }));
  ({ app, db, dbPath } = createApp());
  tok = await login(app);
  await request(app).post('/api/auth/users').set(auth(tok)).send({ username: 'alexa', password: 'pass123' });
  alexa = await login(app, 'alexa', 'pass123');
});
afterAll(() => cleanup({ db, dbPath }));

describe('privacy', () => {
  it('refuses every route to other users', async () => {
    expect((await get(alexa)).status).toBe(403);
    expect((await send([JAN], '', alexa)).status).toBe(403);
    expect((await request(app).delete('/api/investitii/reports/2030-01-31').set(auth(alexa))).status).toBe(403);
    expect((await request(app).get('/api/investitii')).status).toBe(401);
  });
});

describe('import', () => {
  it('previews without saving', async () => {
    const res = await send([JAN], '?preview=1');
    expect(res.body.results[0]).toMatchObject({ ok: true, report_date: '2030-01-31', net_assets: 1010, warnings: [], replaces: false });
    expect((await get(tok)).body).toEqual({ analysis: null, reports: [] });
  });

  it('imports several files, reports unreadable ones, and leaves existing totals alone', async () => {
    const urls = ['/api/reports/summary', '/api/reports/account-balances', '/api/reports/monthly-trend', '/api/transactions', '/api/accounts'];
    const snapshot = () => Promise.all(urls.map(async u => (await request(app).get(u).set(auth(tok))).body));
    const before = await snapshot();
    const res = await send([APR, 'some other document', JAN, MAR]);
    expect(res.body.results.map(r => r.ok)).toEqual([true, false, true, true]);
    expect(res.body.results.filter(r => r.ok).flatMap(r => r.warnings)).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('replaces a month instead of duplicating it', async () => {
    expect((await send([APR])).body.results[0].replaces).toBe(true);
    expect((await get(tok)).body.reports).toHaveLength(3);
    expect(db.prepare('SELECT COUNT(*) c FROM investitii_trades').get().c).toBe(2);
  });

  it("does not store the client's personal details", () => {
    for (const t of ['reports', 'holdings', 'flows', 'trades']) {
      expect(JSON.stringify(db.prepare(`SELECT * FROM investitii_${t}`).all())).not.toContain('1900101000000');
    }
  });

  it('warns when holdings do not match the total or a row cannot be read', async () => {
    const broken = MAR.replace('4,000.00\nTOTAL', '4,001.00\nTOTAL').replace('1 BROKER | EUR | 500.00', '1 BROKER | EUR | 500.00 | 7.00');
    const { warnings } = (await send([broken], '?preview=1')).body.results[0];
    expect(warnings.join('\n')).toMatch(/Total funds/);
    expect(warnings.join('\n')).toMatch(/Row not understood: 1 BROKER/);
  });
});

describe('analysis', () => {
  let a;
  beforeAll(async () => { a = (await get(tok)).body.analysis; });
  const position = name => a.positions.find(p => p.name === name);
  const titles = () => a.highlights.map(h => h.title).join('\n');

  it('recovers the missing month and corrects the wrong return', () => {
    expect(a.missing_months).toEqual(['2030-02']);
    const [, feb, mar, apr] = a.timeline;
    expect(feb).toMatchObject({ date: '2030-02-28', net_assets: 9990, paid_in: 10000, inferred: true });
    expect(mar).toMatchObject({ unreliable: true, paid_in: 10000, result: -510, month_result: -500 });
    expect(mar.return_pct).toBeCloseTo(-5.71, 2); // 0.99 / 1.05 - 1
    expect(apr).toMatchObject({ return_pct: -1, month_result: 474.5 });
    expect(titles()).toMatch(/March 2030's reported return of \+800.00% is wrong/);
    expect(titles()).toMatch(/Missing report: February 2030/);
  });

  it('splits Romanian and international markets, with the target mix from the report', () => {
    const { romania, international, history } = a.markets;
    expect(romania).toMatchObject({ value_ron: 0, share: 0, target_share: 30, positions: 0, month_result: null });
    // 2,500 fund + 7,000 stocks; result 740 + 900 + 0 on 9,000 - 2,240 + 1,100
    expect(international).toMatchObject({ value_ron: 9500, share: 100, target_share: 70, positions: 3, gain_positions: 2, month_result: 1640, month_pct: 20.87 });
    expect(history.map(h => h.date)).toEqual(['2030-03-31', '2030-04-30']); // January was only cash
    expect(history[0].international.month_result).toBeNull(); // February's report is missing
  });

  it('counts anything traded in RON as Romanian, wherever the company is based', () => {
    const { analyse } = require('../investitii-analysis');
    const stock = (name, currency, value_ron) => ({ kind: 'stock', name, symbol: name, currency, quantity: 1, price: value_ron, cost_price: 100, cost_value: 100, value_ron });
    const month = (report_date, ro, us) => ({ report_date, net_assets: ro + us, total_assets: ro + us, target_romania_pct: 30, flows: [], trades: [], warnings: [], holdings: [stock('Digi N.V.', 'RON', ro), stock('US', 'USD', us)] });
    const { markets } = analyse([month('2030-01-31', 200, 800), month('2030-02-28', 180, 820)]);
    expect(markets.romania).toMatchObject({ value_ron: 180, share: 18, month_result: -20, month_pct: -10, gain_ron: 80, gain_pct: 80 });
    expect(markets.international).toMatchObject({ value_ron: 820, month_result: 20, month_pct: 2.5 });
  });

  it('values international assets in EUR at each month\'s own rate', () => {
    const { analyse } = require('../investitii-analysis');
    const fund = (rate) => ({ kind: 'fund', name: 'F', symbol: 'F', currency: 'EUR', quantity: 10, price: 100, value_ron: 1000 * rate });
    const month = (report_date, rate) => ({ report_date, net_assets: 1000 * rate, total_assets: 1000 * rate, flows: [], trades: [], warnings: [], holdings: [fund(rate)] });
    const { positions: [p], markets } = analyse([month('2030-01-31', 5), month('2030-02-28', 5.5)]);
    // The euro price did not move: the RON result is purely the exchange rate
    expect(p).toMatchObject({ value_eur: 1000, month_result: 500, month_result_eur: 0 });
    expect(markets.international).toMatchObject({ value_eur: 1000, month_result_eur: 0, month_pct_eur: 0 });
  });

  describe('gain or loss on sales and increases', () => {
    const { analyse } = require('../investitii-analysis');
    const fund = (quantity, price) => ({ kind: 'fund', name: 'F', symbol: 'F', currency: 'EUR', quantity, price, value_ron: quantity * price * 5 });
    const stock = (currency, cost_price, quantity = 10) => ({ kind: 'stock', name: 'S', symbol: 'S', currency, quantity, price: 100, cost_price, cost_value: cost_price * quantity, value_ron: quantity * 100 * (currency === 'USD' ? 4 : 1) });
    const trade = (date, symbol, type, quantity, price, currency = 'EUR') => ({ date, symbol, type, quantity, price, currency, commission: 1, net_ron: quantity * price * (currency === 'EUR' ? 5 : 1), kind: symbol === 'F' ? 'fund' : 'stock' });
    const month = (report_date, holdings, trades = []) => ({ report_date, net_assets: 9999, total_assets: 9999, flows: [], warnings: [], holdings, trades });
    const moves = (...reports) => analyse(reports).moves;

    it('compares a sale with the purchase price, in RON for Romanian assets', () => {
      const [m] = moves(month('2030-01-31', [stock('RON', 110)]), month('2030-02-28', [stock('RON', 110, 6)], [trade('2030-02-10', 'S', 'sell', 4, 105, 'RON')]));
      // (4 x 105 - 1) - 4 x 110
      expect(m).toMatchObject({ action: 'reduced', outcome: 'loss', gain: -21, gain_pct: -4.77, currency: 'RON', approx: false, vs_last: 20 });
    });

    it('rebuilds the cost of a fund from its trades, and rates an increase by the new units', () => {
      const [sale, increase] = moves(
        month('2030-01-31', [fund(10, 20)], [trade('2030-01-10', 'F', 'buy', 10, 19.9)]), // 200 with commission
        month('2030-02-28', [fund(20, 24)], [trade('2030-02-10', 'F', 'buy', 10, 21.9)]), // 220
        month('2030-03-31', [], [trade('2030-03-10', 'F', 'sell', 20, 25)]));
      expect(increase).toMatchObject({ action: 'increased', outcome: 'gain', gain: 20 });
      expect(sale).toMatchObject({ action: 'closed', outcome: 'gain', gain: 79, gain_pct: 18.81 }); // 499 - 420
    });

    it('says unknown when purchases are missing', () => {
      const sell = month('2030-02-28', [fund(4, 20)], [trade('2030-02-10', 'F', 'sell', 6, 21)]);
      expect(moves(month('2030-01-31', [fund(10, 20)]), sell)[0]).toMatchObject({ outcome: 'unknown', gain: null, vs_last: 6 });
      expect(moves(month('2029-12-31', [fund(10, 20)], [trade('2029-12-10', 'F', 'buy', 10, 19)]), sell)[0]).toMatchObject({ outcome: 'unknown', vs_last: null });
    });

    it('says unknown, not free, when an exchange rate is missing', () => {
      const cad = { ...stock('CAD', 100), price: null }; // no price, so no CAD rate can be worked out
      const [m] = moves(month('2030-01-31', [cad, fund(1, 10)]), month('2030-02-28', [fund(1, 10)], [trade('2030-02-10', 'S', 'buy', 1, 100, 'CAD'), trade('2030-02-11', 'S', 'sell', 11, 100)]));
      expect(m.outcome).toBe('unknown');
    });

    it('only calls an unconfirmed purchase currency when both options agree', () => {
      const sellAt = price => moves(month('2030-01-31', [stock('USD', 100), fund(1, 10)]), month('2030-02-28', [fund(1, 10)], [trade('2030-02-10', 'S', 'sell', 10, price)]))[0];
      expect(sellAt(120)).toMatchObject({ outcome: 'gain', approx: true, gain: 199 }); // cost 100 EUR, or 80 EUR if it was USD
      expect(sellAt(90)).toMatchObject({ outcome: 'unclear', approx: true });
      expect(sellAt(70)).toMatchObject({ outcome: 'loss', approx: true });
    });
  });

  it('separates market moves from trades', () => {
    expect(position('FUNDX')).toMatchObject({ month_result: 740, status: 'reduced' }); // 2500 - 4000 + 2240
    expect(position('NEWCO SA')).toMatchObject({ month_result: 900, status: 'new' }); // 2000 - 1100
  });

  it('uses the trade currency when the report labels the cost wrongly', () => {
    // 220 EUR at 5 RON = 1,100 RON, worth 2,000 RON
    expect(position('NEWCO SA')).toMatchObject({ gain_ron: 900, cost_confirmed: true, cost_mislabelled: 'EUR' });
    expect(position('ACME CORP')).toMatchObject({ gain_ron: 500, cost_confirmed: false });
    expect(position('FUNDX').gain_ron).toBeNull();
  });
});

it('deletes a report with its details', async () => {
  expect((await request(app).delete('/api/investitii/reports/2030-04-30').set(auth(tok))).status).toBe(200);
  expect(db.prepare('SELECT COUNT(*) c FROM investitii_trades').get().c).toBe(0);
  expect((await request(app).delete('/api/investitii/reports/2030-04-30').set(auth(tok))).status).toBe(404);
});
