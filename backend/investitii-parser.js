// Reads the monthly private-portfolio report from SAI Capital Point ("Raport portofoliu privat").
// Only figures are extracted: the client's name, CNP, phone and address are never returned.
const pdf = require('pdf-parse');

// Rebuild table rows from text positions: same height = same row, a wide gap = a new column.
async function renderPage(page) {
  const { items } = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true });
  const texts = items.filter(i => i.str.trim())
    .map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const t of texts) {
    const row = rows.find(r => Math.abs(r.y - t.y) < 2.5);
    if (row) row.items.push(t); else rows.push({ y: t.y, items: [t] });
  }
  return rows.map(row => {
    row.items.sort((a, b) => a.x - b.x);
    let line = '', end = null;
    for (const t of row.items) {
      if (end !== null) line += t.x - end > 6 ? ' | ' : (t.x - end > 1 ? ' ' : '');
      line += t.s;
      end = t.x + t.w;
    }
    return line;
  }).join('\n');
}

async function parseReport(buffer) {
  const { text } = await pdf(buffer, { pagerender: renderPage });
  return parseText(text);
}

const NUM = /^-?[\d,]+(\.\d+)?$/;
const num = s => (NUM.test(s || '') ? parseFloat(s.replace(/,/g, '')) : null);
const pct = s => (/%$/.test(s || '') ? num(s.slice(0, -1)) : null);
const isoDate = s => {
  const m = /^(\d{2})[./](\d{2})[./](\d{4})$/.exec(s || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

const SECTIONS = [
  [/^Plasamente in fonduri$/, 'funds'],
  [/^Portofoliu actiuni$/, 'stocks'],
  [/^Disponibil la intermediari$/, 'cash'],
  [/^Dividende si alte drepturi de incasat$/, 'receivables'],
  [/^Detaliere obligatii$/, 'liabilities'],
  [/^Istoric obiectiv/, 'benchmark'],
  [/^Alimentari si retrageri/, 'flows'],
  [/^Tranzactii cu unitati de fond$/, 'fundTrades'],
  [/^Tranzactii cu actiuni/, 'stockTrades'],
];
const TRADE_TYPES = [[/^(Cumparare|Subscriere)/i, 'buy'], [/^(Vanzare|Rascumparare)/i, 'sell'], [/^Transfer/i, 'transfer']];

function parseText(text) {
  const rows = text.split('\n')
    .map(l => l.split('|').map(c => c.replace(/\s+/g, ' ').trim()).filter(Boolean))
    .filter(r => r.length);
  const r = { holdings: [], flows: [], trades: [], section_totals: {} };
  const unread = [], benchmark = [];
  let section = null, detail = false;

  rows.forEach((row, i) => {
    const line = row.join(' ');
    const next = rows[i + 1] || [];
    let m;
    if ((m = /Raport portofoliu privat la data de (\d{2}\.\d{2}\.\d{4})/.exec(line))) r.report_date = isoDate(m[1]);
    if ((m = /evolutie fata de (\d{2}\/\d{2}\/\d{4})/.exec(line))) r.inception_date = isoDate(m[1]);

    if (/^Detaliere (plasamente|obligatii|tranzactii)$/.test(line)) detail = true;
    if (!detail) {
      // Summary pages: a value sits next to its label or on the following row
      const values = row.filter(c => num(c) !== null).map(num);
      if (/^[A-Z]{3}$/.test(row[0]) && num(row[1]) !== null && pct(row[2]) !== null) {
        Object.assign(r, { currency: row[0], net_assets: num(row[1]), mom_pct: pct(row[2]), return_pct: pct(row[3]), annualized_pct: pct(row[4]) });
      }
      const pair = values.length >= 2 ? values : next.filter(c => num(c) !== null).map(num);
      if (/^Activ total \(RON\)/.test(line)) [r.total_assets, r.prev_total_assets] = pair;
      if (/^Total obligatii/.test(line)) [r.liabilities, r.prev_liabilities] = pair;
      if (/^Activ net \(RON\)/.test(line)) r.prev_net_assets = pair[1];
      if (/^Randament obtinut.*Comision de performanta/.test(line)) [r.return_ron, r.performance_fee] = pair;
      if (/^Obiectiv de randament \(%\)$/.test(line)) r.benchmark_pct = pct(next[0]);
      return;
    }

    const heading = SECTIONS.find(([re]) => re.test(line));
    if (heading) { section = heading[1]; return; }
    if (/^Total activ la data raportarii/.test(line)) { r.section_totals.assets = num(row[row.length - 1]); section = null; return; }
    if (!section) return;
    if (section === 'benchmark') { benchmark.push(line); return; }
    if (row[0] === 'TOTAL') {
      if (section === 'liabilities') [, r.fee_accrued, r.fee_paid, r.fee_due] = row.slice(1).map(num);
      else r.section_totals[section] = num(row[1]);
      return;
    }

    // Data rows start with a "1" bullet, which can also land on its own row
    const c = [row[0].replace(/^1 (?=\S)/, ''), ...row.slice(1)];
    const n = c.map(num);
    const before = r.holdings.length + r.flows.length + r.trades.length;
    if (section === 'funds' && c.length === 5 && n[4] !== null) {
      r.holdings.push({ kind: 'fund', symbol: c[0], name: c[0], quantity: n[1], price: n[2], currency: c[3], value_ron: n[4] });
    } else if (section === 'stocks' && c.length >= 8 && n[7] !== null) {
      r.holdings.push({ kind: 'stock', name: c[0], symbol: c[1], quantity: n[2], currency: c[3], cost_price: n[4], cost_value: n[5], price: n[6], value_ron: n[7], market: c[8] || null });
    } else if (section === 'cash' && c.length === 3 && n[2] !== null) {
      r.holdings.push({ kind: 'cash', symbol: c[1], name: c[0], currency: c[1], value_ron: n[2] });
    } else if (section === 'receivables' && c.length === 2 && n[1] !== null) {
      r.holdings.push({ kind: 'receivable', symbol: c[0], name: c[0], value_ron: n[1] });
    } else if (section === 'flows' && isoDate(c[0]) && n[3] !== null) {
      r.flows.push({ date: isoDate(c[0]), currency: c[1], amount: n[2], amount_ron: n[3], details: (c[4] || '').replace(/[\s-]+$/, '') });
    } else if (/Trades$/.test(section) && isoDate(c[1]) && n[7] !== null) {
      const type = TRADE_TYPES.find(([re]) => re.test(c[2]));
      if (type) r.trades.push({ date: isoDate(c[1]), symbol: c[0], kind: section === 'fundTrades' ? 'fund' : 'stock', type: type[1], quantity: Math.abs(n[3]), price: n[4], currency: c[5], commission: n[6], net_ron: Math.abs(n[7]) });
    }
    const added = r.holdings.length + r.flows.length + r.trades.length > before;
    // A row carrying amounts that matched nothing means the layout changed: say so instead of losing it
    if (!added && section !== 'liabilities' && n.filter(x => x !== null).length >= 2) unread.push(line);
  });

  if (!r.report_date || r.net_assets == null || r.total_assets == null) {
    throw new Error('This does not look like a Capital Point monthly report');
  }
  // e.g. "BETTRN INDEX * 30%+NDDUWI INDEX * 70%": the Romanian index's share of the target; the last one is current
  const romanian = [...benchmark.join(' ').matchAll(/BET[A-Z]*\b[^%]*?(\d+(?:\.\d+)?)\s*%/g)].pop();
  r.target_romania_pct = romanian ? parseFloat(romanian[1]) : null;
  r.warnings = check(r, unread);
  return r;
}

// The report must agree with its own totals
function check(r, unread) {
  const out = [];
  const fmt = n => (n ?? 0).toFixed(2);
  const sum = list => list.reduce((s, x) => s + x, 0);
  const same = (label, a, b) => { if (b == null || Math.abs(a - b) > 0.05) out.push(`${label}: read ${fmt(a)}, report says ${b == null ? 'nothing' : fmt(b)}`); };
  const kinds = { funds: 'fund', stocks: 'stock', cash: 'cash', receivables: 'receivable' };
  for (const [section, kind] of Object.entries(kinds)) {
    const items = r.holdings.filter(h => h.kind === kind);
    if (items.length || section in r.section_totals) same(`Total ${section}`, sum(items.map(h => h.value_ron)), r.section_totals[section]);
  }
  same('Total assets', sum(r.holdings.map(h => h.value_ron)), r.total_assets);
  same('Net assets', r.total_assets - r.liabilities, r.net_assets);
  same('Money paid in', sum(r.flows.map(f => f.amount_ron)), r.section_totals.flows);
  unread.forEach(l => out.push(`Row not understood: ${l}`));
  return out;
}

module.exports = { parseReport, parseText };
