import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Store, Repeat, Tag, Wallet, AlertCircle, ArrowRightLeft, Search, RefreshCw,
} from 'lucide-react';
import { api } from '../utils/api';
import { Loader, EmptyState, PeriodSelector, CategoryBadge } from '../components/UI';

const fmt = (n) => '€' + Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const pct = (n) => Number(n || 0).toFixed(1) + '%';

const cardTitle = {
  fontSize: 13, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 16,
  textTransform: 'uppercase', letterSpacing: '0.06em',
};

function StatCard({ label, value, sub, icon: Icon, color = 'var(--accent)' }) {
  return (
    <div className="card" style={{ flex: 1, minWidth: 170 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 8 }}>
        <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-dim)' }}>{label}</span>
        {Icon && <Icon size={16} color={color} />}
      </div>
      <div style={{ fontFamily: 'Playfair Display', fontSize: 24, fontWeight: 600, color }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

/** Horizontal share bar used in the vendor and category tables. */
function ShareBar({ share, color = 'var(--accent)' }) {
  return (
    <div style={{ height: 5, background: 'var(--surface2)', borderRadius: 3, overflow: 'hidden', minWidth: 60 }}>
      <div style={{ width: `${Math.min(share, 100)}%`, height: '100%', background: color, borderRadius: 3 }} />
    </div>
  );
}

function VendorTable({ vendors }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return vendors;
    return vendors.filter(v => String(v.vendor).toLowerCase().includes(q));
  }, [vendors, query]);

  if (!vendors.length) {
    return <EmptyState icon="🏪" title="No external spending" subtitle="Nothing left your accounts in this period" />;
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ ...cardTitle, marginBottom: 0 }}>Where the money went</h3>
        <div style={{ position: 'relative', minWidth: 200 }}>
          <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
          <input className="input" style={{ paddingLeft: 30, fontSize: 12 }} placeholder="Filter vendors…"
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Category</th>
              <th style={{ textAlign: 'right' }}>Total</th>
              <th style={{ textAlign: 'right' }}>Payments</th>
              <th style={{ textAlign: 'right' }}>Average</th>
              <th style={{ width: 110 }}>Share</th>
              <th style={{ textAlign: 'right' }}>Last</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((v, i) => (
              <tr key={i}>
                <td style={{ maxWidth: 260 }}>
                  <span style={{ fontSize: 13, color: 'var(--text)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    title={v.vendor}>
                    {v.vendor}
                  </span>
                </td>
                <td>
                  {v.category_name
                    ? <CategoryBadge name={v.category_name} color={v.category_color || '#6b7280'} icon={v.category_icon} />
                    : <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>uncategorized</span>}
                </td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 13, color: 'var(--red)' }}>{fmt(v.total)}</td>
                <td style={{ textAlign: 'right', fontSize: 12, color: 'var(--text-muted)' }}>{v.count}</td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text-muted)' }}>{fmt(v.avg_amount)}</td>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ShareBar share={v.share} />
                    <span style={{ fontSize: 11, color: 'var(--text-dim)', fontFamily: 'DM Mono', minWidth: 38 }}>{pct(v.share)}</span>
                  </div>
                </td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{v.last_date}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filtered.length === 0 && (
        <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-dim)', padding: '20px 0' }}>
          No vendor matches “{query}”.
        </p>
      )}
    </div>
  );
}

function BreakdownCard({ title, rows, labelKey, icon: Icon }) {
  if (!rows.length) return null;
  return (
    <div className="card" style={{ flex: '1 1 320px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 16 }}>
        <Icon size={15} color="var(--accent)" />
        <h3 style={{ ...cardTitle, marginBottom: 0 }}>{title}</h3>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {rows.map((r, i) => (
          <div key={i}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 13, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 7 }}>
                {r.icon && <span>{r.icon}</span>}
                {r.color && !r.icon && (
                  <span style={{ width: 9, height: 9, borderRadius: '50%', background: r.color, display: 'inline-block' }} />
                )}
                {r[labelKey] || <span style={{ color: 'var(--text-dim)' }}>Uncategorized</span>}
                {r.parent_name && (
                  <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>· {r.parent_name}</span>
                )}
              </span>
              <span style={{ fontFamily: 'DM Mono', fontSize: 13, color: 'var(--text)' }}>{fmt(r.total)}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShareBar share={r.share} color={r.color || 'var(--accent)'} />
              <span style={{ fontSize: 10, color: 'var(--text-dim)', fontFamily: 'DM Mono', minWidth: 62 }}>
                {pct(r.share)} · {r.count}×
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RecurringCard({ data, loading }) {
  if (loading) return <div className="card"><Loader text="Scanning for recurring charges…" /></div>;
  if (!data) return null;

  const { recurring, summary } = data;
  if (!recurring.length) {
    return (
      <div className="card">
        <h3 style={cardTitle}>Subscriptions & recurring charges</h3>
        <EmptyState icon="🔁" title="Nothing recurring detected yet"
          subtitle="Needs a vendor charging a stable amount across at least 3 months" />
      </div>
    );
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Repeat size={15} color="var(--accent)" />
          <h3 style={{ ...cardTitle, marginBottom: 0 }}>Subscriptions & recurring charges</h3>
        </div>
        <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--text-muted)' }}>
          <span>Active: <strong style={{ color: 'var(--text)' }}>{summary.active_count}</strong></span>
          <span>Per month: <strong style={{ color: 'var(--red)', fontFamily: 'DM Mono' }}>{fmt(summary.monthly_estimate)}</strong></span>
          <span>Per year: <strong style={{ color: 'var(--red)', fontFamily: 'DM Mono' }}>{fmt(summary.annual_estimate)}</strong></span>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Vendor</th>
              <th>Category</th>
              <th style={{ textAlign: 'right' }}>Typical</th>
              <th style={{ textAlign: 'right' }}>Range</th>
              <th style={{ textAlign: 'right' }}>Months</th>
              <th>Cadence</th>
              <th style={{ textAlign: 'right' }}>Last charge</th>
            </tr>
          </thead>
          <tbody>
            {recurring.map((r, i) => (
              <tr key={i} style={{ opacity: r.active ? 1 : 0.5 }}>
                <td style={{ maxWidth: 220 }}>
                  <span style={{ fontSize: 13, color: 'var(--text)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    title={r.vendor}>
                    {r.vendor}
                  </span>
                  {!r.active && <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>likely cancelled</span>}
                </td>
                <td>
                  {r.category_name
                    ? <CategoryBadge name={r.category_name} color={r.category_color || '#6b7280'} icon={r.category_icon} />
                    : <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>—</span>}
                </td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 13, color: 'var(--text)' }}>{fmt(r.typical_amount)}</td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                  {r.min_amount === r.max_amount ? 'fixed' : `${fmt(r.min_amount)}–${fmt(r.max_amount)}`}
                </td>
                <td style={{ textAlign: 'right', fontSize: 12, color: 'var(--text-muted)' }}>{r.month_count}</td>
                <td>
                  <span style={{
                    fontSize: 11, padding: '2px 8px', borderRadius: 20,
                    background: r.cadence === 'monthly' ? 'var(--green)18' : 'var(--surface2)',
                    color: r.cadence === 'monthly' ? 'var(--green)' : 'var(--text-dim)',
                    border: `1px solid ${r.cadence === 'monthly' ? 'var(--green)33' : 'var(--border)'}`,
                  }}>
                    {r.cadence}
                  </span>
                </td>
                <td style={{ textAlign: 'right', fontFamily: 'DM Mono', fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{r.last_charge}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function Spending() {
  const [detail, setDetail] = useState(null);
  const [recurring, setRecurring] = useState(null);
  const [periods, setPeriods] = useState([]);
  const [period, setPeriod] = useState('');
  const [loading, setLoading] = useState(true);
  const [recurringLoading, setRecurringLoading] = useState(true);
  // Defer the first fetch until the default period is known, otherwise mount
  // fires an all-time query that is discarded a tick later.
  const [periodsReady, setPeriodsReady] = useState(false);

  useEffect(() => {
    api.getPeriods().then(p => {
      setPeriods(p);
      if (p.length) setPeriod(p[0].period);
    }).catch(() => {}).finally(() => setPeriodsReady(true));
    api.getRecurring(18)
      .then(setRecurring)
      .catch(() => {})
      .finally(() => setRecurringLoading(false));
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    const params = {};
    if (period) { const [y, m] = period.split('-'); params.year = y; params.month = m; }
    api.getSpendDetail(params)
      .then(setDetail)
      .catch(() => setDetail(null))
      .finally(() => setLoading(false));
  }, [period]);

  useEffect(() => { if (periodsReady) load(); }, [load, periodsReady]);

  const periodLabel = period
    ? new Date(period + '-02').toLocaleString('en', { month: 'long', year: 'numeric' })
    : 'All time';

  return (
    <div style={{ padding: '28px 32px', maxWidth: 1300, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 24, gap: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontFamily: 'Playfair Display', fontSize: 28, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>
            Spending
          </h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            Every euro that left your accounts to an external party · {periodLabel}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <PeriodSelector periods={periods} value={period} onChange={setPeriod} />
          <button className="btn btn-ghost" onClick={load}><RefreshCw size={14} /> Refresh</button>
        </div>
      </div>

      {loading ? <Loader text="Loading spending detail…" /> : !detail ? (
        <EmptyState icon="📊" title="No data" subtitle="Import transactions to see your spending breakdown" />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 24 }}>
            <StatCard label="External spend" value={fmt(detail.totals.total_spent)} icon={Store} color="var(--red)"
              sub={`${detail.totals.transaction_count} payments to ${detail.totals.vendor_count} vendors`} />
            <StatCard label="Moved between accounts" value={fmt(detail.internalTransfers.total)} icon={ArrowRightLeft}
              color="var(--text-muted)"
              sub={`${detail.internalTransfers.count} transfers · not counted as spending`} />
            <StatCard label="Uncategorized" value={fmt(detail.totals.uncategorized_total)} icon={AlertCircle}
              color={detail.totals.uncategorized_count > 0 ? '#f59e0b' : 'var(--text-muted)'}
              sub={`${detail.totals.uncategorized_count} payments need a category`} />
          </div>

          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 24 }}>
            <BreakdownCard title="By category" rows={detail.byCategory} labelKey="name" icon={Tag} />
            <BreakdownCard title="By account" rows={detail.byAccount} labelKey="name" icon={Wallet} />
          </div>

          <div style={{ marginBottom: 24 }}>
            <VendorTable vendors={detail.vendors} />
          </div>

          <RecurringCard data={recurring} loading={recurringLoading} />
        </>
      )}
    </div>
  );
}
