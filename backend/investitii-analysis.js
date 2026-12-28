// Turns the imported monthly reports into positions, a timeline and highlights.
// Pure functions: no database access, and nothing here feeds the rest of the app.

const sum = (list, f = x => x) => list.reduce((s, x) => s + f(x), 0);
const round = (n, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const monthOf = date => date.slice(0, 7);
const addMonths = (month, n) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + n, 1)).toISOString().slice(0, 7);
const monthEnd = month => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).toISOString().slice(0, 10);
const monthName = month => new Date(month + '-01T00:00:00Z').toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const ron = n => Math.round(Math.abs(n)).toLocaleString('en-US') + ' RON';
const signed = n => (n < 0 ? '−' : '+') + ron(n);
const pct = n => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(2)}%`;

// Reports list every deposit so far, and later ones correct earlier ones, so the newest version wins
function mergeFlows(reports) {
  let flows = [];
  for (const r of reports) {
    if (!r.flows.length) continue;
    const first = r.flows.map(f => f.date).sort()[0];
    flows = [...flows.filter(f => f.date < first || f.date > r.report_date), ...r.flows];
  }
  return flows.sort((a, b) => a.date.localeCompare(b.date));
}

// Transfers repeat in every report: take each month's trades from its own report when we have it
function mergeTrades(reports) {
  const months = new Set(reports.map(r => monthOf(r.report_date)));
  const key = t => [t.date, t.symbol, t.type, t.quantity, t.price].join('|');
  const trades = [];
  for (const r of reports) {
    const known = new Set(trades.map(key));
    trades.push(...r.trades.filter(t =>
      monthOf(t.date) === monthOf(r.report_date) || (!months.has(monthOf(t.date)) && !known.has(key(t)))));
  }
  return trades.sort((a, b) => a.date.localeCompare(b.date));
}

// The reports don't state exchange rates, but value / (quantity × price) gives them
function fxRates(report) {
  const rates = { RON: 1 };
  for (const kind of ['fund', 'stock']) { // stock prices have more decimals, so they override
    const found = {};
    report.holdings.filter(h => h.kind === kind && h.quantity && h.price)
      .forEach(h => (found[h.currency] ||= []).push(h.value_ron / (h.quantity * h.price)));
    for (const [cur, list] of Object.entries(found)) if (cur !== 'RON') rates[cur] = list.sort((a, b) => a - b)[list.length >> 1];
  }
  return rates;
}

function buildTimeline(reports, flows) {
  const points = [];
  const months = new Set(reports.map(r => monthOf(r.report_date)));
  for (const r of reports) {
    const prevMonth = addMonths(monthOf(r.report_date), -1);
    if (!months.has(prevMonth) && r.prev_net_assets > 0) {
      points.push({ date: monthEnd(prevMonth), net_assets: r.prev_net_assets, inferred: true });
    }
    const correct = sum(flows.filter(f => f.date <= r.report_date), f => f.amount_ron);
    const reported = sum(r.flows, f => f.amount_ron);
    const unreliable = Math.abs(correct - reported) > 1;
    points.push({
      date: r.report_date, net_assets: r.net_assets, inferred: false,
      reported_return_pct: r.return_pct, return_pct: unreliable ? null : r.return_pct,
      benchmark_pct: r.benchmark_pct, month_pct: r.mom_pct,
      unreliable, flow_error: unreliable ? round(correct - reported) : 0,
    });
  }
  const follows = (a, b) => a && b && addMonths(monthOf(a.date), 1) === monthOf(b.date);

  // Where the cumulative return is missing or wrong, work it out backwards from the next month
  for (let i = points.length - 2; i >= 0; i--) {
    const p = points[i], next = points[i + 1];
    if (p.return_pct == null && follows(p, next) && next.return_pct != null && next.month_pct != null) {
      p.return_pct = round(((1 + next.return_pct / 100) / (1 + next.month_pct / 100) - 1) * 100);
      p.estimated = true;
    }
  }
  points.forEach((p, i) => {
    const prev = points[i - 1];
    p.paid_in = round(sum(flows.filter(f => f.date <= p.date), f => f.amount_ron));
    p.result = round(p.net_assets - p.paid_in);
    p.month_result = i === 0 ? p.result : follows(prev, p) ? round(p.result - prev.result) : null;
    if (p.month_pct == null && follows(prev, p) && p.return_pct != null && prev.return_pct != null) {
      p.month_pct = round(((1 + p.return_pct / 100) / (1 + prev.return_pct / 100) - 1) * 100);
    }
  });
  return points;
}

// Purchase cost of one lot in its real currency. The report labels some euro purchases as USD,
// so a matching trade (price including commission) takes precedence over the printed currency.
function lotCost(h, trades) {
  if (h.cost_value == null) return null;
  if (h.currency === 'RON') return { value: h.cost_value, currency: 'RON', confirmed: true };
  const match = trades.find(t => t.symbol === h.symbol && t.type !== 'sell'
    && Math.abs((t.price * t.quantity + t.commission) / t.quantity / h.cost_price - 1) < 0.0005);
  return { value: h.cost_value, currency: match ? match.currency : h.currency, confirmed: !!match, mislabelled: !!match && match.currency !== h.currency };
}

// Funds are reported without a purchase price; use trades when they explain the whole holding
function fundCost(h, trades, rates) {
  const own = trades.filter(t => t.symbol === h.symbol && t.kind === 'fund');
  const buys = own.filter(t => t.type !== 'sell');
  const bought = sum(buys, t => t.quantity), sold = sum(own.filter(t => t.type === 'sell'), t => t.quantity);
  if (!buys.length || Math.abs(bought - sold - h.quantity) > 1e-6 || buys.some(t => !rates[t.currency])) return null;
  return sum(buys, t => (t.price * t.quantity + t.commission) * rates[t.currency]) / bought * h.quantity;
}

// By where it trades: Bucharest (RON) or abroad. A foreign company listed in Bucharest counts as Romanian.
const marketOf = h => (h.currency === 'RON' ? 'romania' : 'international');

const groupName = name => name.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

function buildPositions(report, prev, trades) {
  const rates = fxRates(report);
  const month = monthOf(report.report_date);
  const adjacent = prev && addMonths(monthOf(prev.report_date), 1) === month;
  // Euro amounts use each month's own rate, so RON/EUR moves don't look like investment results
  const eur = rates.EUR, prevEur = adjacent ? fxRates(prev).EUR : null;
  const inEur = n => (eur && n != null ? round(n / eur) : null);
  const groups = {};
  const bySymbol = {}; // so a sold position finds the group of its other tickers
  const add = h => {
    const id = bySymbol[h.symbol] || h.kind + ':' + groupName(h.name);
    bySymbol[h.symbol] = id;
    return groups[id] ||= { kind: h.kind, market: marketOf(h), name: h.name, symbols: [], currency: h.currency, quantity: 0, value_ron: 0, prev_value: 0, prev_quantity: 0, cost_ron: 0, cost_known: true, cost_confirmed: true };
  };
  const investable = r => r.holdings.filter(h => h.kind === 'fund' || h.kind === 'stock');

  for (const h of investable(report)) {
    const g = add(h);
    if (!g.symbols.includes(h.symbol)) g.symbols.push(h.symbol);
    g.quantity += h.quantity;
    g.value_ron += h.value_ron;
    g.price = h.price;
    const cost = h.kind === 'fund' ? null : lotCost(h, trades);
    const costRon = h.kind === 'fund' ? fundCost(h, trades, rates) : cost && rates[cost.currency] ? cost.value * rates[cost.currency] : null;
    if (costRon == null) g.cost_known = false; else g.cost_ron += costRon;
    if (cost && !cost.confirmed) g.cost_confirmed = false;
    if (cost?.mislabelled) g.cost_mislabelled = cost.currency;
  }
  if (adjacent) {
    for (const h of investable(prev)) {
      const g = add(h);
      if (!g.symbols.includes(h.symbol)) g.symbols.push(h.symbol);
      g.prev_value += h.value_ron;
      g.prev_quantity += h.quantity;
    }
  }
  const monthTrades = trades.filter(t => monthOf(t.date) === month);
  return Object.values(groups).map(g => {
    const net = sum(monthTrades.filter(t => g.symbols.includes(t.symbol)), t => (t.type === 'sell' ? -t.net_ron : t.net_ron));
    const costRon = g.cost_known && g.quantity > 0 ? g.cost_ron : null;
    return {
      kind: g.kind, market: g.market, name: g.name, symbols: g.symbols, currency: g.currency, quantity: g.quantity, price: g.price ?? null,
      value_ron: round(g.value_ron), value_eur: inEur(g.value_ron), weight: round(g.value_ron / report.total_assets * 100),
      gain_ron: costRon == null ? null : round(g.value_ron - costRon),
      gain_eur: costRon == null ? null : inEur(g.value_ron - costRon),
      gain_pct: costRon ? round((g.value_ron / costRon - 1) * 100) : null,
      cost_confirmed: g.cost_confirmed, cost_mislabelled: g.cost_mislabelled || null,
      month_result: adjacent ? round(g.value_ron - g.prev_value - net) : null,
      month_result_eur: eur && prevEur ? round((g.value_ron - net) / eur - g.prev_value / prevEur) : null,
      month_base_eur: eur && prevEur ? round(g.prev_value / prevEur + net / eur) : null,
      month_base: adjacent ? round(g.prev_value + net) : null, // what the result was earned on
      status: !adjacent ? null : g.quantity === 0 ? 'closed' : g.prev_quantity === 0 ? 'new' : g.quantity > g.prev_quantity ? 'increased' : g.quantity < g.prev_quantity ? 'reduced' : null,
    };
  }).sort((a, b) => b.value_ron - a.value_ron);
}

// Average purchase cost per unit just before a sale, in the sale's currency. Null when the reports don't show it.
// A missing month hides trades, so the previous report has to be the month right before.
function unitCost(sale, report, prev, trades, rates) {
  if (!prev || addMonths(monthOf(prev.report_date), 1) !== monthOf(report.report_date)) return null;
  const convert = (amount, from) => (from === sale.currency ? amount : rates[from] && rates[sale.currency] ? amount * rates[from] / rates[sale.currency] : NaN); // NaN: unknown, never zero
  const own = trades.filter(t => t.symbol === sale.symbol);
  const lots = prev.holdings.filter(h => h.symbol === sale.symbol && (h.kind === 'fund' || h.kind === 'stock'));
  let quantity = sum(lots, h => h.quantity), cost = 0, other = 0, approx = false;

  if (lots.length && lots.every(h => h.cost_value != null)) {
    for (const h of lots) {
      const known = lotCost(h, trades);
      // Unconfirmed: assume it was bought where it is sold, and keep the printed currency as the alternative
      cost += known.confirmed ? convert(known.value, known.currency) : known.value;
      other += convert(known.value, known.currency);
      if (!known.confirmed && known.currency !== sale.currency) approx = true;
    }
  } else if (lots.length) {
    // Funds have no printed cost: rebuild it from trades, if they explain the whole holding
    let held = 0;
    for (const t of own.filter(t => t.date <= prev.report_date)) {
      if (t.type === 'sell') { cost -= cost / held * t.quantity; held -= t.quantity; }
      else { cost += convert(t.price * t.quantity + t.commission, t.currency); held += t.quantity; }
    }
    if (Math.abs(held - quantity) > 1e-6) return null;
    other = cost;
  }
  for (const t of own.filter(t => t.type !== 'sell' && t.date > prev.report_date && t.date <= sale.date)) {
    const paid = convert(t.price * t.quantity + t.commission, t.currency);
    cost += paid; other += paid; quantity += t.quantity;
  }
  if (quantity < sale.quantity - 1e-6 || !Number.isFinite(cost) || !(cost > 0)) return null;
  return { value: cost / quantity, other: other / quantity, approx };
}

// Every sale and top-up, and whether it was made at a gain or a loss. Romanian assets in RON, others in EUR.
function buildMoves(reports, trades) {
  const moves = [];
  reports.forEach((report, i) => {
    const prev = reports[i - 1];
    const adjacent = prev && addMonths(monthOf(prev.report_date), 1) === monthOf(report.report_date);
    const rates = { ...(prev && fxRates(prev)), ...fxRates(report) };
    const all = [...report.holdings, ...(prev ? prev.holdings : [])].filter(h => h.kind === 'fund' || h.kind === 'stock');
    const nameOf = symbol => all.find(h => h.symbol === symbol)?.name || symbol;
    const held = (r, name) => sum((r ? r.holdings : []).filter(h => (h.kind === 'fund' || h.kind === 'stock') && groupName(h.name) === groupName(name)), h => h.quantity);
    const unitValue = (r, symbol) => { const l = r.holdings.filter(h => h.symbol === symbol && h.quantity); return l.length ? sum(l, h => h.value_ron) / sum(l, h => h.quantity) : null; };
    const groups = {};
    trades.filter(t => monthOf(t.date) === monthOf(report.report_date) && t.type !== 'transfer')
      .forEach(t => (groups[t.type + '|' + t.symbol] ||= []).push(t));

    for (const list of Object.values(groups)) {
      const { symbol, type } = list[0];
      const name = nameOf(symbol);
      const before = adjacent ? held(prev, name) : null, after = held(report, name);
      if (type === 'buy' && !(before > 0)) continue; // a first purchase is a new position, not an increase
      const cur = list[0].currency === 'RON' ? 'RON' : 'EUR';
      const show = (amount, from) => (from === cur ? amount : rates[from] && rates[cur] ? amount * rates[from] / rates[cur] : NaN);
      const quantity = sum(list, t => t.quantity);
      const move = {
        date: list[list.length - 1].date, name, symbol, market: cur === 'RON' ? 'romania' : 'international', currency: cur, quantity,
        action: type === 'buy' ? 'increased' : after > 0 ? 'reduced' : 'closed',
        amount: round(show(sum(list, t => t.price * t.quantity), list[0].currency)),
        gain: null, gain_pct: null, outcome: 'unknown', approx: false, vs_last: null,
      };
      let gain = null, cost = null, other = null;
      if (type === 'sell') {
        const parts = list.map(t => ({ t, unit: unitCost(t, report, prev, trades, rates) }));
        if (parts.every(p => p.unit)) {
          const received = sum(parts, ({ t }) => show(t.price * t.quantity - t.commission, t.currency));
          cost = sum(parts, ({ t, unit }) => show(unit.value * t.quantity, t.currency));
          gain = received - cost;
          other = received - sum(parts, ({ t, unit }) => show(unit.other * t.quantity, t.currency));
          move.approx = parts.some(p => p.unit.approx);
        }
        const last = adjacent ? unitValue(prev, symbol) : null, lastRate = cur === 'RON' ? 1 : prev && fxRates(prev).EUR;
        if (last && lastRate && move.amount != null) move.vs_last = round(move.amount - last / lastRate * quantity);
      } else {
        const unit = unitValue(report, symbol);
        cost = sum(list, t => show(t.price * t.quantity + t.commission, t.currency));
        if (unit && rates[cur]) gain = other = unit / rates[cur] * quantity - cost;
      }
      if (gain != null && Number.isFinite(gain) && cost > 0) {
        Object.assign(move, { gain: round(gain), gain_pct: round(gain / cost * 100) });
        // Both possible purchase currencies must agree before calling it a gain or a loss
        move.outcome = move.approx && Math.sign(gain) !== Math.sign(other) ? 'unclear' : gain >= 0 ? 'gain' : 'loss';
      }
      moves.push(move);
    }
  });
  return moves.sort((a, b) => b.date.localeCompare(a.date) || a.action.localeCompare(b.action));
}

// Each market's value and result per imported month, and how the latest mix compares with the target
function buildMarkets(reports, trades) {
  const latest = reports[reports.length - 1];
  const months = reports.map((r, i) => {
    const positions = buildPositions(r, reports[i - 1], trades);
    const invested = sum(positions, p => p.value_ron);
    const of = market => {
      const own = positions.filter(p => p.market === market);
      const value = sum(own, p => p.value_ron);
      const total = key => (own.length && own.every(p => p[key] != null) ? sum(own, p => p[key]) : null);
      const result = total('month_result'), base = total('month_base');
      const resultEur = total('month_result_eur'), baseEur = total('month_base_eur');
      return { value_eur: round(total('value_eur')), month_result_eur: round(resultEur), month_pct_eur: baseEur > 0 ? round(resultEur / baseEur * 100) : null,
        value_ron: round(value), share: invested ? round(value / invested * 100, 1) : null, month_result: round(result), month_pct: result != null && base > 0 ? round(result / base * 100) : null };
    };
    return { date: r.report_date, invested, positions, romania: of('romania'), international: of('international') };
  }).filter(m => m.invested > 0);
  if (!months.length) return null;
  const now = months[months.length - 1];
  const summary = market => {
    const held = now.positions.filter(p => p.market === market && p.quantity > 0);
    const priced = held.filter(p => p.gain_ron != null);
    const gain = sum(priced, p => p.gain_ron), value = sum(priced, p => p.value_ron);
    return {
      ...now[market], positions: held.length,
      target_share: latest.target_romania_pct == null ? null : market === 'romania' ? latest.target_romania_pct : 100 - latest.target_romania_pct,
      gain_ron: priced.length ? round(gain) : null, gain_eur: priced.length && priced.every(p => p.gain_eur != null) ? round(sum(priced, p => p.gain_eur)) : null, gain_pct: priced.length ? round(gain / (value - gain) * 100) : null, gain_positions: priced.length,
    };
  };
  return {
    romania: summary('romania'), international: summary('international'),
    history: months.map(({ date, romania, international }) => ({ date, romania, international })),
  };
}

function buildAllocation(report) {
  const share = v => round(v / report.total_assets * 100);
  const groupBy = (label) => {
    const out = {};
    report.holdings.forEach(h => { const k = label(h); if (k) out[k] = (out[k] || 0) + h.value_ron; });
    return Object.entries(out).map(([name, value_ron]) => ({ name, value_ron: round(value_ron), weight: share(value_ron) })).sort((a, b) => b.value_ron - a.value_ron);
  };
  return {
    type: groupBy(h => ({ fund: 'Funds', cash: 'Cash', receivable: 'Dividends due' })[h.kind] || (h.currency === 'RON' ? 'Romanian stocks' : 'Foreign stocks')),
    currency: groupBy(h => h.currency),
  };
}

function buildHighlights({ reports, timeline, positions, allocation, markets, moves, missing }) {
  const out = [];
  const add = (level, title, detail) => out.push({ level, title, detail });
  const latest = reports[reports.length - 1];
  const now = timeline[timeline.length - 1];
  const held = positions.filter(p => p.quantity > 0);

  for (const r of reports) {
    if (r.warnings.length) add('problem', `${monthName(monthOf(r.report_date))} report has figures that don't add up`, r.warnings.join('. '));
  }
  for (const p of timeline.filter(p => p.unreliable)) {
    add('problem', `${monthName(monthOf(p.date))}'s reported return of ${pct(p.reported_return_pct)} is wrong`,
      `That report has the money paid in ${ron(p.flow_error)} too ${p.flow_error > 0 ? 'low' : 'high'}; a later report corrected it.`
      + (p.return_pct != null ? ` Worked back from the next month, the return was about ${pct(p.return_pct)}.` : ''));
  }
  if (missing.length) add('watch', `Missing report: ${missing.map(monthName).join(', ')}`, 'Trades and holdings from that period are unknown, so the causes of its gains or losses cannot be shown.');

  if (now.return_pct != null && now.benchmark_pct != null) {
    const gap = now.return_pct - now.benchmark_pct;
    add(gap < 0 ? 'watch' : 'good', `${Math.abs(gap).toFixed(2)} points ${gap < 0 ? 'behind' : 'ahead of'} the target`,
      `Return since the start is ${pct(now.return_pct)}; the target index is at ${pct(now.benchmark_pct)}.`);
  }
  const worst = timeline.filter(p => p.month_result != null).sort((a, b) => a.month_result - b.month_result)[0];
  if (timeline.length > 2 && now.result < 0 && worst && worst.month_result < now.result * 0.5) {
    add('watch', `${monthName(monthOf(worst.date))} explains most of the loss`,
      `Result that month: ${signed(worst.month_result)}. Total since the start: ${signed(now.result)}.`);
  }

  // Management fee: accrued per month between reports of the same year
  const fees = reports.slice(1).map((r, i) => {
    const prev = reports[i];
    const n = (+r.report_date.slice(0, 4) - +prev.report_date.slice(0, 4)) * 12 + +r.report_date.slice(5, 7) - +prev.report_date.slice(5, 7);
    return r.report_date.slice(0, 4) === prev.report_date.slice(0, 4) && r.fee_accrued != null && prev.fee_accrued != null
      ? { from: prev, to: r, total: r.fee_accrued - prev.fee_accrued, monthly: (r.fee_accrued - prev.fee_accrued) / n } : null;
  }).filter(Boolean);
  if (fees.length >= 2) {
    const top = [...fees].sort((a, b) => b.monthly - a.monthly)[0];
    const rest = fees.filter(f => f !== top);
    const usual = sum(rest, f => f.monthly) / rest.length;
    if (usual > 0 && top.monthly > usual * 5) {
      add('watch', `Unusually high management fee: ${ron(top.total)}`,
        `Charged between ${top.from.report_date} and ${top.to.report_date}; other months average ${ron(usual)}. The report doesn't explain it, so ask Capital Point.`);
    }
  }

  if (markets) {
    const { romania: ro, international: int } = markets;
    if (ro.target_share != null && Math.abs(ro.share - ro.target_share) >= 5) {
      add('watch', `Romanian market is ${ro.share.toFixed(1)}% of investments; the target index uses ${ro.target_share}%`,
        `International is ${int.share.toFixed(1)}% against ${int.target_share}%. The difference is about ${ron(ro.value_ron - ro.target_share / 100 * (ro.value_ron + int.value_ron))}, without cash. A manager may choose this on purpose.`);
    }
    if (ro.month_result != null && int.month_result != null) {
      add('info', 'This month by market', `Romanian ${signed(ro.month_result)} (${pct(ro.month_pct)}), international ${signed(int.month_result)} (${pct(int.month_pct)}), in RON and before fees.`);
    }
  }

  held.filter(p => p.weight >= 10).forEach(p =>
    add('watch', `${p.name} is ${p.weight.toFixed(1)}% of the portfolio`, `${ron(p.value_ron)} in a single ${p.kind === 'fund' ? 'fund' : 'company'}${p.symbols.length > 1 ? ` (${p.symbols.join(' + ')})` : ''}.`));

  const losers = held.filter(p => p.gain_pct != null && p.gain_pct <= -15).sort((a, b) => a.gain_pct - b.gain_pct);
  if (losers.length) add('watch', `${losers.length} position${losers.length > 1 ? 's' : ''} more than 15% below purchase price`, losers.map(p => `${p.name} ${pct(p.gain_pct)}`).join(', ') + '.');

  const moved = positions.filter(p => p.month_result != null).sort((a, b) => a.month_result - b.month_result);
  if (moved.length) {
    const list = l => l.map(p => `${p.name} ${signed(p.month_result)}`).join(', ');
    const down = moved.filter(p => p.month_result < 0).slice(0, 3), up = moved.filter(p => p.month_result > 0).slice(-3).reverse();
    add('info', 'What moved this month', [down.length && `Down: ${list(down)}.`, up.length && `Up: ${list(up)}.`].filter(Boolean).join(' '));
  }
  const changes = ['new', 'increased', 'reduced', 'closed'].map(s => [s, positions.filter(p => p.status === s)]).filter(([, l]) => l.length);
  const monthMoves = moves.filter(m => monthOf(m.date) === monthOf(latest.report_date));
  const amount = m => `${m.approx ? 'about ' : ''}${m.gain < 0 ? '−' : '+'}${Math.round(Math.abs(m.gain)).toLocaleString('en-US')} ${m.currency}`;
  const outcome = (p, s) => {
    const own = monthMoves.filter(m => m.action === s && p.symbols.includes(m.symbol));
    if (!own.length) return p.name;
    return `${p.name} (${own.map(m => (m.outcome === 'gain' || m.outcome === 'loss'
      ? s === 'increased' ? `new units ${amount(m)}` : `at a ${m.outcome}, ${amount(m)}`
      : 'gain or loss unknown')).join('; ')})`;
  };
  if (changes.length) add('info', 'Changes made by the manager this month', changes.map(([s, l]) => `${s[0].toUpperCase() + s.slice(1)}: ${l.map(p => outcome(p, s)).join(', ')}.`).join(' '));
  const losses = monthMoves.filter(m => m.action !== 'increased' && m.outcome === 'loss');
  if (losses.length) add('watch', `Sold at a loss this month: ${losses.map(m => m.name).join(', ')}`, losses.map(m => `${m.name}: ${amount(m)} (${pct(m.gain_pct)}) against the purchase price`).join('. ') + '.');

  const wrong = held.filter(p => p.cost_mislabelled);
  if (wrong.length) add('info', 'Purchase prices shown in the wrong currency', `The report labels the purchase price of ${wrong.map(p => p.name).join(', ')} as ${wrong[0].currency}, but the trades were in ${wrong[0].cost_mislabelled}. Gains here use the trade currency.`);
  const foreign = allocation.currency.filter(c => c.name !== 'RON');
  if (foreign.length) add('info', `${sum(foreign, c => c.weight).toFixed(0)}% is held in foreign currency`, foreign.map(c => `${c.name} ${c.weight.toFixed(1)}%`).join(', ') + '. This is the trading currency; funds may own assets in others.');

  const order = { problem: 0, watch: 1, good: 2, info: 3 };
  return out.map((h, i) => [h, i]).sort((a, b) => order[a[0].level] - order[b[0].level] || a[1] - b[1]).map(([h]) => h);
}

// reports: oldest first, each with holdings, flows, trades and warnings
function analyse(reports) {
  if (!reports.length) return null;
  const latest = reports[reports.length - 1], prev = reports[reports.length - 2];
  const flows = mergeFlows(reports), trades = mergeTrades(reports);
  const months = new Set(reports.map(r => monthOf(r.report_date)));
  const missing = [];
  for (let m = monthOf(reports[0].report_date); m < monthOf(latest.report_date); m = addMonths(m, 1)) if (!months.has(m)) missing.push(m);
  const timeline = buildTimeline(reports, flows);
  const positions = buildPositions(latest, prev, trades);
  const allocation = buildAllocation(latest);
  const markets = buildMarkets(reports, trades);
  const moves = buildMoves(reports, trades);
  return {
    latest: { report_date: latest.report_date, inception_date: latest.inception_date, total_assets: latest.total_assets, fee_accrued: latest.fee_accrued, fee_paid: latest.fee_paid, fee_due: latest.fee_due, performance_fee: latest.performance_fee },
    timeline, positions, allocation, markets, moves, flows, trades, missing_months: missing,
    highlights: buildHighlights({ reports, timeline, positions, allocation, markets, moves, missing }),
  };
}

module.exports = { analyse };
