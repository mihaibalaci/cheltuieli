import { useState, useEffect, useCallback } from 'react';
import {
  Landmark, CheckCircle2, AlertTriangle, ArrowDownLeft, ArrowUpRight,
  ArrowRightLeft, RefreshCw, HelpCircle,
} from 'lucide-react';
import { api } from '../utils/api';
import { Loader, EmptyState, PeriodSelector, Toast } from '../components/UI';

// Sign goes outside the currency symbol: "-€440.00", not "€-440.00".
const fmt = (n) => {
  if (n == null) return '—';
  const v = Number(n);
  const body = '€' + Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return v < 0 ? '-' + body : body;
};
const signed = (n) => (n == null ? '—' : (Number(n) > 0 ? '+' : '') + fmt(n));

const cardTitle = {
  fontSize: 13, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 16,
  textTransform: 'uppercase', letterSpacing: '0.06em',
};

function StatCard({ label, value, sub, icon: Icon, color = 'var(--accent)', big }) {
  return (
    <div className="card" style={{ flex: 1, minWidth: 180 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 8 }}>
        <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-dim)' }}>{label}</span>
        {Icon && <Icon size={16} color={color} />}
      </div>
      <div style={{ fontFamily: 'Playfair Display', fontSize: big ? 30 : 24, fontWeight: 700, color }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function ReconcileBadge({ reconciled }) {
  if (reconciled == null) {
    return (
      <span title="No statement balance available for this period"
        style={{
          fontSize: 11, padding: '2px 8px', borderRadius: 20, whiteSpace: 'nowrap',
          background: 'var(--surface2)', color: 'var(--text-dim)', border: '1px solid var(--border)',
          display: 'inline-flex', alignItems: 'center', gap: 5,
        }}>
        <HelpCircle size={11} /> no balance
      </span>
    );
  }
  const ok = reconciled;
  return (
    <span style={{
      fontSize: 11, padding: '2px 8px', borderRadius: 20, whiteSpace: 'nowrap',
      background: ok ? 'var(--green)18' : '#ef444418',
      color: ok ? 'var(--green)' : '#ef4444',
      border: `1px solid ${ok ? 'var(--green)33' : '#ef444433'}`,
      display: 'inline-flex', alignItems: 'center', gap: 5,
    }}>
      {ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
      {ok ? 'balanced' : 'mismatch'}
    </span>
  );
}

export default function MonthEnd() {
  const [data, setData] = useState(null);
  const [periods, setPeriods] = useState([]);
  const [period, setPeriod] = useState('');
  const [loading, setLoading] = useState(true);
  const [redetecting, setRedetecting] = useState(false);
  const [toast, setToast] = useState(null);
  // Defer the first fetch until the default period is known, otherwise mount
  // fires an all-time query that is discarded a tick later.
  const [periodsReady, setPeriodsReady] = useState(false);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    api.getPeriods().then(p => {
      setPeriods(p);
      if (p.length) setPeriod(p[0].period);
    }).catch(() => {}).finally(() => setPeriodsReady(true));
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    const params = {};
    if (period) { const [y, m] = period.split('-'); params.year = y; params.month = m; }
    api.getReconciliation(params)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [period]);

  useEffect(() => { if (periodsReady) load(); }, [load, periodsReady]);

  async function handleRedetect() {
    setRedetecting(true);
    try {
      const result = await api.redetectTransfers();
      showToast(`${result.flagged} transfers flagged (${result.pairs} matched pairs) across ${result.scanned} transactions`);
      load();
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setRedetecting(false);
    }
  }

  const periodLabel = period
    ? new Date(period + '-02').toLocaleString('en', { month: 'long', year: 'numeric' })
    : 'All time';

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1300, margin: '0 auto' }}>
      {toast && <Toast {...toast} onClose={() => setToast(null)} />}

      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 24, gap: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontFamily: 'Playfair Display', fontSize: 28, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>
            Month-End
          </h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            What each account holds and whether the numbers add up · {periodLabel}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <PeriodSelector periods={periods} value={period} onChange={setPeriod} />
          <button className="btn btn-ghost" onClick={handleRedetect} disabled={redetecting}
            title="Recompute inter-account transfer flags across all transactions">
            <ArrowRightLeft size={14} /> {redetecting ? 'Detecting…' : 'Re-detect transfers'}
          </button>
          <button className="btn btn-ghost" onClick={load}><RefreshCw size={14} /> Refresh</button>
        </div>
      </div>

      {loading ? <Loader text="Reconciling accounts…" /> : !data ? (
        <EmptyState icon="🏦" title="No data" subtitle="Import your bank statements to reconcile" />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 14 }}>
            <StatCard big label="Total money in the bank" value={fmt(data.totals.total_balance)} icon={Landmark}
              color="var(--accent)"
              sub={`Closing balance across ${data.totals.accounts_with_balance} account${data.totals.accounts_with_balance === 1 ? '' : 's'}`} />
            <StatCard label="Money in" value={fmt(data.totals.money_in)} icon={ArrowDownLeft} color="var(--green)"
              sub={`${fmt(data.totals.external_income)} from outside`} />
            <StatCard label="Money out" value={fmt(data.totals.money_out)} icon={ArrowUpRight} color="var(--red)"
              sub={`${fmt(data.totals.external_spend)} actually spent`} />
            <StatCard label="Moved internally" value={fmt(data.totals.internal_moved)} icon={ArrowRightLeft}
              color="var(--text-muted)" sub="Between your own accounts" />
          </div>

          {data.totals.accounts_missing_balance > 0 && (
            <div className="card" style={{ marginBottom: 14, borderColor: '#f59e0b33', background: '#f59e0b08' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <HelpCircle size={16} color="#f59e0b" style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                  <strong style={{ color: 'var(--text)' }}>
                    {data.totals.accounts_missing_balance} account{data.totals.accounts_missing_balance === 1 ? '' : 's'} without a statement balance.
                  </strong>{' '}
                  The bank total above only counts accounts where a balance is known. Import an ABN AMRO
                  Excel or CSV export for the missing accounts — those formats carry the running balance,
                  which is what makes this figure exact rather than estimated.
                </div>
              </div>
            </div>
          )}

          {data.totals.unreconciled > 0 && (
            <div className="card" style={{ marginBottom: 14, borderColor: '#ef444433', background: '#ef444408' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <AlertTriangle size={16} color="#ef4444" style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                  <strong style={{ color: 'var(--text)' }}>
                    {data.totals.unreconciled} account{data.totals.unreconciled === 1 ? '' : 's'} do not add up.
                  </strong>{' '}
                  The statement's closing balance disagrees with opening balance plus the transactions on
                  file, which almost always means part of the period was never imported. Import the missing
                  statement for that account and the difference should go to zero.
                </div>
              </div>
            </div>
          )}

          {data.totals.mixed_currency && (
            <div className="card" style={{ marginBottom: 14, borderColor: '#f59e0b33', background: '#f59e0b08' }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                ⚠ Accounts hold more than one currency ({data.totals.currencies.join(', ')}). Balances are
                shown as the bank reports them, so the total is a raw sum and not currency-converted.
              </div>
            </div>
          )}

          <div className="card">
            <h3 style={cardTitle}>Per-account reconciliation</h3>
            <div style={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th style={{ textAlign: 'right' }}>Opening</th>
                    <th style={{ textAlign: 'right' }}>In</th>
                    <th style={{ textAlign: 'right' }}>Out</th>
                    <th style={{ textAlign: 'right' }}>Spent externally</th>
                    <th style={{ textAlign: 'right' }}>Closing</th>
                    <th style={{ textAlign: 'right' }}>Expected</th>
                    <th style={{ textAlign: 'right' }}>Diff</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.accounts.map(a => (
                    <tr key={a.id}>
                      <td>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ width: 10, height: 10, borderRadius: '50%', background: a.color || '#6366f1', flexShrink: 0 }} />
                          <span style={{ fontWeight: 500, color: 'var(--text)' }}>{a.name}</span>
                          <span style={{ fontSize: 10, fontFamily: 'DM Mono', color: 'var(--text-dim)' }}>{a.iban}</span>
                        </span>
                        <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{a.transactions} transactions</span>
                      </td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text-muted)' }}>{fmt(a.opening_balance)}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--green)' }}>{fmt(a.money_in)}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--red)' }}>{fmt(a.money_out)}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text)' }}>
                        {fmt(a.external_spend)}
                        {a.internal_out > 0 && (
                          <span style={{ fontSize: 10, color: 'var(--text-dim)', display: 'block' }}>
                            +{fmt(a.internal_out)} internal
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 13, fontWeight: 600, color: (a.closing_balance || 0) >= 0 ? 'var(--green)' : 'var(--red)' }}>
                        {fmt(a.closing_balance)}
                      </td>
                      <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text-dim)' }}>{fmt(a.derived_closing)}</td>
                      <td style={{
                        textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12,
                        color: a.difference == null ? 'var(--text-dim)' : Math.abs(a.difference) < 0.01 ? 'var(--text-dim)' : '#ef4444',
                      }}>
                        {a.difference == null ? '—' : Math.abs(a.difference) < 0.01 ? '0.00' : signed(a.difference)}
                      </td>
                      <td><ReconcileBadge reconciled={a.reconciled} /></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: '2px solid var(--border)' }}>
                    <td style={{ fontWeight: 600, color: 'var(--text-muted)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Total</td>
                    <td />
                    <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--green)' }}>{fmt(data.totals.money_in)}</td>
                    <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--red)' }}>{fmt(data.totals.money_out)}</td>
                    <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text)' }}>{fmt(data.totals.external_spend)}</td>
                    <td style={{ textAlign: 'right', fontFamily: 'Playfair Display', fontSize: 17, fontWeight: 700, color: 'var(--accent)' }}>
                      {fmt(data.totals.total_balance)}
                    </td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              </table>
            </div>
            <p style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 14, lineHeight: 1.6 }}>
              <strong>Closing</strong> is the balance your bank reported on the last statement line at or before
              the end of this period, carried forward for accounts with no activity. <strong>Expected</strong> is
              opening balance plus money in minus money out. When the two differ, transactions are missing rather
              than the balance being wrong.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
