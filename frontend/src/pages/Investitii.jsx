import { useState, useEffect, useRef, useCallback } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from 'recharts';
import { Upload, AlertTriangle, Eye, CheckCircle, Info, Trash2 } from 'lucide-react';
import { api } from '../utils/api';
import { Loader, EmptyState, Modal, Toast } from '../components/UI';

const BLUE = '#3987e5';
const AMBER = '#c98500';

const num = (n, d = 0) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const ron = n => (n == null ? '—' : `${n < 0 ? '−' : ''}${num(n)} RON`);
const signedRon = n => (n == null ? '—' : `${n < 0 ? '−' : '+'}${num(n)}`);
const pct = n => (n == null ? '—' : `${n < 0 ? '−' : '+'}${num(n, 2)}%`);
const tone = n => (n == null || n === 0 ? 'var(--text-muted)' : n > 0 ? 'var(--green)' : 'var(--red)');
const month = (d, style = 'long') => new Date(d.slice(0, 7) + '-15').toLocaleString('en', { month: style, year: 'numeric' });

const LEVELS = {
  problem: { icon: AlertTriangle, color: 'var(--red)', label: 'Problem' },
  watch: { icon: Eye, color: 'var(--accent)', label: 'Watch' },
  good: { icon: CheckCircle, color: 'var(--green)', label: 'Good' },
  info: { icon: Info, color: 'var(--blue)', label: 'Info' },
};
const STATUS = { new: 'New', increased: 'Increased', reduced: 'Reduced', closed: 'Closed' };
const right = { textAlign: 'right' };
const mono = { textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, whiteSpace: 'nowrap' };

function Card({ title, note, children, style }) {
  return (
    <section className="card" style={{ marginBottom: 20, minWidth: 0, ...style }}>
      <h3 style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-muted)', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{title}</h3>
      {note && <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 12px' }}>{note}</p>}
      <div style={{ marginTop: note ? 0 : 12 }}>{children}</div>
    </section>
  );
}

function Stat({ label, value, sub, color = 'var(--text)' }) {
  return (
    <div className="card" style={{ flex: 1, minWidth: 190 }}>
      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-muted)', marginBottom: 6 }}>{label}</div>
      <div style={{ fontFamily: 'Playfair Display', fontSize: 24, fontWeight: 600, color, whiteSpace: 'nowrap' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{sub}</div>
    </div>
  );
}

function TimelineTooltip({ active, payload, format }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 14px', fontSize: 12 }}>
      <div style={{ color: 'var(--text-muted)', marginBottom: 4 }}>{month(p.date)}{p.inferred ? ' (from the next report)' : ''}</div>
      {payload.filter(s => s.value != null).map(s => (
        <div key={s.dataKey} style={{ color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: s.stroke }} />
          {s.name}: {format(s.value)}{s.dataKey === 'return_pct' && p.estimated ? ' (estimated)' : ''}
        </div>
      ))}
    </div>
  );
}

function TimelineChart({ data, lines, format, tick }) {
  const axis = { fontSize: 11, fill: 'var(--text-muted)' };
  return (
    <ResponsiveContainer width="100%" height={230}>
      <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="#2e2e2e" vertical={false} />
        <XAxis dataKey="date" tickFormatter={d => month(d, 'short')} tick={axis} axisLine={false} tickLine={false} />
        <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={tick} width={52} />
        <Tooltip content={<TimelineTooltip format={format} />} />
        <Legend iconType="plainline" formatter={name => <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{name}</span>} />
        {lines.map(l => (
          <Line key={l.key} dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} connectNulls isAnimationActive={false}
            dot={{ r: 4, fill: l.color, stroke: 'var(--surface)', strokeWidth: 2 }} activeDot={{ r: 6 }} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

function Shares({ rows }) {
  const max = Math.max(...rows.map(r => r.weight));
  return rows.map(r => (
    <div key={r.name} style={{ marginBottom: 12 }} title={ron(r.value_ron)}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
        <span>{r.name}</span>
        <span style={{ fontFamily: 'DM Mono', fontSize: 12 }}>{num(r.weight, 1)}%</span>
      </div>
      <div style={{ height: 8 }}>
        <div style={{ height: '100%', width: `${(r.weight / max) * 100}%`, minWidth: 2, background: BLUE, borderRadius: '0 4px 4px 0' }} />
      </div>
    </div>
  ));
}

function Highlights({ items }) {
  return items.map((h, i) => {
    const { icon: Icon, color, label } = LEVELS[h.level];
    return (
      <div key={i} style={{ display: 'flex', gap: 12, padding: '10px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
        <Icon size={16} color={color} style={{ flexShrink: 0, marginTop: 3 }} aria-label={label} />
        <div>
          <div style={{ fontWeight: 500 }}>{h.title}</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{h.detail}</div>
        </div>
      </div>
    );
  });
}

// Romanian assets are shown in RON, international ones in EUR
const MARKETS = [
  { key: 'romania', label: 'Romanian market', cur: 'RON', value: 'value_ron', result: 'month_result', pct: 'month_pct', gain: 'gain_ron' },
  { key: 'international', label: 'International market', cur: 'EUR', value: 'value_eur', result: 'month_result_eur', pct: 'month_pct_eur', gain: 'gain_eur' },
];
const plain = n => (n == null ? '—' : num(n));
const withCur = (text, n, cur) => (n == null ? text : `${text} ${cur}`);

function MarketCard({ market: k, m }) {
  const rows = [
    ['Share of investments', `${num(m.share, 1)}%`, m.target_share == null ? '' : `Target index: ${num(m.target_share)}%`],
    ['This month', withCur(signedRon(m[k.result]), m[k.result], k.cur), m[k.result] == null ? 'Previous month missing' : pct(m[k.pct]), tone(m[k.result])],
    ['Since purchase', withCur(signedRon(m[k.gain]), m[k.gain], k.cur),
      m[k.gain] == null ? 'Purchase prices unknown' : `${pct(m.gain_pct)}${m.gain_positions < m.positions ? `, only ${m.gain_positions} of ${m.positions} assets have a purchase price` : ''}`, tone(m[k.gain])],
  ];
  return (
    <Card title={k.label}>
      <div style={{ fontFamily: 'Playfair Display', fontSize: 24, fontWeight: 600 }}>{withCur(plain(m[k.value]), m[k.value], k.cur)}</div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
        {m.positions} assets{k.cur !== 'RON' && `, worth ${ron(m.value_ron)}`}
      </div>
      {rows.map(([label, value, sub, color]) => (
        <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
          <span style={{ color: 'var(--text-muted)' }}>{label}</span>
          <span style={{ textAlign: 'right' }}>
            <span style={{ fontFamily: 'DM Mono', color }}>{value}</span>
            <span style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)' }}>{sub}</span>
          </span>
        </div>
      ))}
    </Card>
  );
}

function MarketHistory({ market: k, history }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead><tr>
          <th>Month</th><th style={right}>Value ({k.cur})</th><th style={right}>Share</th><th style={right}>Result ({k.cur})</th><th style={right}>Result</th>
        </tr></thead>
        <tbody>
          {[...history].reverse().map(h => {
            const m = h[k.key];
            return (
              <tr key={h.date}>
                <td>{month(h.date, 'short')}</td>
                <td style={mono}>{plain(m[k.value])}</td>
                <td style={mono}>{num(m.share, 1)}%</td>
                <td style={{ ...mono, color: tone(m[k.result]) }}>{signedRon(m[k.result])}</td>
                <td style={{ ...mono, color: tone(m[k.result]) }}>{pct(m[k.pct])}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Positions({ market: k, positions }) {
  const total = key => (positions.every(p => p[key] != null) ? positions.reduce((s, p) => s + p[key], 0) : null);
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="table" style={{ tableLayout: 'fixed', minWidth: 760 }}>
        <thead><tr>
          <th style={{ width: '40%' }}>Asset</th><th style={right}>Value ({k.cur})</th><th style={right}>Share</th>
          <th style={right}>This month ({k.cur})</th><th style={right}>Since purchase</th>
        </tr></thead>
        <tbody>
          {[...positions.filter(p => p.quantity > 0), ...positions.filter(p => p.quantity === 0)].map(p => <PositionRow key={p.kind + p.name} p={p} k={k} />)}
          <tr style={{ background: 'var(--surface2)', fontWeight: 600 }}>
            <td>Total</td>
            <td style={mono}>{plain(total(k.value))}</td>
            <td style={mono}>{num(total('weight'), 1)}%</td>
            <td style={{ ...mono, color: tone(total(k.result)) }}>{signedRon(total(k.result))}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const OUTCOME = {
  gain: { text: 'Gain', color: 'var(--green)' },
  loss: { text: 'Loss', color: 'var(--red)' },
  unclear: { text: 'Unclear', color: 'var(--text-muted)' },
  unknown: { text: 'Unknown', color: 'var(--text-muted)' },
};

function Moves({ moves }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead><tr>
          <th>Date</th><th>Asset</th><th>Change</th><th style={right}>Amount</th><th>Gain or loss</th><th style={right}>Result</th><th style={right}>Against last month's value</th>
        </tr></thead>
        <tbody>
          {moves.map(m => {
            const o = OUTCOME[m.outcome];
            const known = m.outcome === 'gain' || m.outcome === 'loss';
            return (
              <tr key={m.date + m.symbol + m.action}>
                <td style={{ whiteSpace: 'nowrap' }}>{m.date}</td>
                <td style={{ fontWeight: 500 }}>{m.name}</td>
                <td>{STATUS[m.action]}</td>
                <td style={mono}>{withCur(plain(m.amount), m.amount, m.currency)}</td>
                <td style={{ color: o.color, fontWeight: 500 }}>{o.text}</td>
                <td style={{ ...mono, color: o.color }}>
                  {known ? `${m.approx ? '≈ ' : ''}${signedRon(m.gain)} ${m.currency} (${pct(m.gain_pct)})` : '—'}
                </td>
                <td style={{ ...mono, color: tone(m.vs_last) }}>{withCur(signedRon(m.vs_last), m.vs_last, m.currency)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PositionRow({ p, k }) {
  const unconfirmed = p.gain_pct != null && !p.cost_confirmed;
  return (
    <tr>
      <td>
        <span style={{ fontWeight: 500 }}>{p.name}</span>
        <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 8 }}>
          {[p.kind === 'fund' ? 'Fund' : p.symbols.join(' + '), p.currency !== k.cur && `trades in ${p.currency}`].filter(Boolean).join(' · ')}
        </span>
        {p.status && <span className="badge" style={{ marginLeft: 8, border: '1px solid var(--border)', color: 'var(--accent)' }}>{STATUS[p.status]}</span>}
      </td>
      <td style={mono}>{p.quantity ? plain(p[k.value]) : '—'}</td>
      <td style={mono}>{p.quantity ? `${num(p.weight, 1)}%` : '—'}</td>
      <td style={{ ...mono, color: tone(p[k.result]) }}>{signedRon(p[k.result])}</td>
      <td style={{ ...mono, color: tone(p.gain_pct) }}
        title={unconfirmed ? 'No matching trade in the imported reports, so the purchase currency is not confirmed' : undefined}>
        {unconfirmed ? '≈ ' : ''}{pct(p.gain_pct)}
      </td>
    </tr>
  );
}

function ImportModal({ preview, busy, onConfirm, onClose }) {
  const good = preview.results.filter(r => r.ok);
  return (
    <Modal title="Check before importing" onClose={onClose} width="640px">
      {preview.results.map((r, i) => (
        <div key={i} style={{ padding: '10px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
          {r.ok ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <strong>{month(r.report_date)}</strong><span style={{ fontFamily: 'DM Mono' }}>{ron(r.net_assets)}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {r.positions} positions, {r.trades} trades{r.replaces ? '. Replaces the report already imported for this month' : ''}
              </div>
              {r.warnings.length
                ? r.warnings.map((w, j) => <div key={j} style={{ fontSize: 12, color: 'var(--accent)' }}>⚠ {w}</div>)
                : <div style={{ fontSize: 12, color: 'var(--green)' }}>✓ All totals match the report</div>}
            </>
          ) : (
            <>
              <div style={{ overflowWrap: 'anywhere' }}>{r.filename}</div>
              <div style={{ fontSize: 12, color: 'var(--red)' }}>{r.error}</div>
            </>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
        <button className="btn btn-primary" disabled={busy || !good.length} onClick={onConfirm}>
          {busy ? 'Importing…' : `Import ${good.length} report${good.length === 1 ? '' : 's'}`}
        </button>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

export default function Investitii() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const input = useRef(null);

  const load = useCallback(() => api.getInvestitii().then(setData).catch(e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const notify = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  async function choose(e) {
    const chosen = [...e.target.files];
    e.target.value = '';
    if (!chosen.length) return;
    setBusy(true);
    try {
      setPreview(await api.importInvestitii(chosen, true));
      setFiles(chosen);
    } catch (err) { notify(err.message, 'error'); } finally { setBusy(false); }
  }

  async function confirmImport() {
    setBusy(true);
    try {
      const { results } = await api.importInvestitii(files, false);
      setPreview(null);
      await load();
      notify(`${results.filter(r => r.ok).length} report(s) imported`);
    } catch (err) { notify(err.message, 'error'); } finally { setBusy(false); }
  }

  async function remove(date) {
    if (!confirm(`Delete the ${month(date)} report? You can import the PDF again later.`)) return;
    try {
      await api.deleteInvestitiiReport(date);
      await load();
      notify('Report deleted');
    } catch (err) { notify(err.message, 'error'); }
  }

  if (error) return <EmptyState icon="⚠️" title="Could not load investments" subtitle={error} />;
  if (!data) return <Loader text="Loading investments…" />;

  const a = data.analysis;
  const now = a?.timeline[a.timeline.length - 1];
  const imported = new Set(data.reports.map(r => r.report_date));

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1200, margin: '0 auto' }}>
      {toast && <Toast {...toast} onClose={() => setToast(null)} />}
      {preview && <ImportModal preview={preview} busy={busy} onConfirm={confirmImport} onClose={() => setPreview(null)} />}
      <input ref={input} type="file" accept=".pdf" multiple style={{ display: 'none' }} onChange={choose} data-testid="report-files" />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 24 }}>
        <div>
          <h1 style={{ fontFamily: 'Playfair Display', fontSize: 28, fontWeight: 700, margin: '0 0 4px' }}>Investitii</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: 0 }}>
            {a ? `Capital Point, as of ${a.latest.report_date}. Not included in the rest of the app.` : 'Capital Point monthly reports'}
          </p>
        </div>
        <button className="btn btn-primary" disabled={busy} onClick={() => input.current.click()}>
          <Upload size={15} /> {busy && !preview ? 'Reading…' : 'Import reports'}
        </button>
      </div>

      {!a ? (
        <EmptyState icon="📈" title="No reports yet" subtitle="Import the monthly PDF reports from Capital Point. You can select several at once." />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 16, marginBottom: 20, flexWrap: 'wrap' }}>
            <Stat label="Current value" value={ron(now.net_assets)} sub={`Paid in: ${ron(now.paid_in)}`} />
            <Stat label="Result since start" value={`${signedRon(now.result)} RON`} color={tone(now.result)} sub="Value minus money paid in" />
            <Stat label="Return" value={pct(now.return_pct)} color={tone(now.return_pct)} sub={`Target: ${pct(now.benchmark_pct)}`} />
            <Stat label="This month" value={pct(now.month_pct)} color={tone(now.month_pct)} sub={now.month_result == null ? 'Previous month missing' : `${signedRon(now.month_result)} RON`} />
          </div>

          {a.markets && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', columnGap: 20 }}>
              {MARKETS.map(k => <MarketCard key={k.key} market={k} m={a.markets[k.key]} />)}
            </div>
          )}

          <Card title="Highlights"><Highlights items={a.highlights} /></Card>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', columnGap: 20 }}>
            <Card title="Value and money paid in">
              <TimelineChart data={a.timeline} format={ron} tick={v => (v ? `${v / 1e6}M` : '0')}
                lines={[{ key: 'net_assets', name: 'Value', color: BLUE }, { key: 'paid_in', name: 'Paid in', color: AMBER }]} />
            </Card>
            <Card title="Return and target since start">
              <TimelineChart data={a.timeline} format={pct} tick={v => `${v}%`}
                lines={[{ key: 'return_pct', name: 'Return', color: BLUE }, { key: 'benchmark_pct', name: 'Target', color: AMBER }]} />
            </Card>
            <Card title="By type"><Shares rows={a.allocation.type} /></Card>
            <Card title="By trading currency"><Shares rows={a.allocation.currency} /></Card>
          </div>

          {a.markets && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', columnGap: 20 }}>
              {MARKETS.map(k => (
                <Card key={k.key} title={`${k.label} by month, in ${k.cur}`} note="Share is of investments, without cash. Results leave out buying and selling.">
                  <MarketHistory market={k} history={a.markets.history} />
                </Card>
              ))}
            </div>
          )}

          {a.moves.length > 0 && (
            <Card title="Closed, reduced and increased positions"
              note="For sales, the result compares the sale with the purchase price, after commission. For increases, it shows how the newly bought units stood at the end of that month. Unknown means the imported reports don't show the purchase price. ≈ means the purchase currency is not confirmed.">
              <Moves moves={a.moves} />
            </Card>
          )}

          {MARKETS.map(k => {
            const own = a.positions.filter(p => p.market === k.key);
            return own.length > 0 && (
              <Card key={k.key} title={`${k.label} assets, in ${k.cur}`}
                note={k.key === 'romania'
                  ? 'Share is of the whole portfolio, including cash.'
                  : 'Assets that trade in USD are converted to EUR at the report\'s rate. Share is of the whole portfolio, including cash. “Since purchase” leaves out exchange-rate changes; ≈ means the purchase currency is not confirmed. Funds show — until the report with their purchases is imported.'}>
                <Positions market={k} positions={own} />
              </Card>
            );
          })}

          <Card title="Months">
            <div style={{ overflowX: 'auto' }}>
              <table className="table">
                <thead><tr>
                  <th>Month</th><th style={right}>Value (RON)</th><th style={right}>Paid in (RON)</th><th style={right}>Month result (RON)</th>
                  <th style={right}>Month</th><th style={right}>Since start</th><th style={right}>Target</th><th />
                </tr></thead>
                <tbody>
                  {[...a.timeline].reverse().map(p => (
                    <tr key={p.date}>
                      <td>{month(p.date)}{p.inferred && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}> (report missing)</span>}</td>
                      <td style={mono}>{num(p.net_assets)}</td>
                      <td style={mono}>{num(p.paid_in)}</td>
                      <td style={{ ...mono, color: tone(p.month_result) }}>{signedRon(p.month_result)}</td>
                      <td style={{ ...mono, color: tone(p.month_pct) }}>{pct(p.month_pct)}</td>
                      <td style={{ ...mono, color: tone(p.return_pct) }}>{p.estimated ? '≈ ' : ''}{pct(p.return_pct)}</td>
                      <td style={mono}>{pct(p.benchmark_pct)}</td>
                      <td style={right}>
                        {imported.has(p.date) && (
                          <button className="btn btn-ghost" style={{ padding: '4px 8px' }} aria-label={`Delete ${month(p.date)} report`} onClick={() => remove(p.date)}><Trash2 size={13} /></button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
