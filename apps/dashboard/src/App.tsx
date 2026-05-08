import { useEffect, useMemo, useState } from 'react'
import {
  listPayments,
  type Payment,
  type PaymentStatus,
  type Asset,
  type QvacStatus,
} from './lib/api'

// Short labels for the QVAC badge column. Keep them compact so they fit a
// table cell at typical column widths without truncating.
const QVAC_LABEL: Record<QvacStatus, string> = {
  NO_SIMILAR_PAYMENT: 'CLEAR',
  POSSIBLE_DUPLICATE: 'DUPLICATE',
  REVIEW_RECOMMENDED: 'REVIEW',
}

// ─── Types & helpers ─────────────────────────────────────────────────────────

type StatusFilter = PaymentStatus | 'ALL'
type AssetFilter  = Asset | 'ALL'

const STATUS_OPTIONS: StatusFilter[] = ['ALL', 'COMPLETED', 'PENDING', 'FAILED', 'EXPIRED']
const ASSET_OPTIONS:  AssetFilter[]  = ['ALL', 'BREAL', 'SOL']

const PAGE_SIZE = 100

const shortenHash = (s: string | null) =>
  !s ? '—' : s.length <= 14 ? s : `${s.slice(0, 6)}…${s.slice(-6)}`

// International, locale-stable timestamp: "May 1, 2026 · 15:33".
// We deliberately use en-US for the date part and force 24h time so the
// dashboard reads the same regardless of the operator's browser locale.
const formatTimestamp = (iso: string) => {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const date = d.toLocaleDateString('en-US', {
    year:  'numeric',
    month: 'short',
    day:   'numeric',
  })
  const time = d.toLocaleTimeString('en-US', {
    hour:   '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `${date} · ${time}`
}

// Asset-aware amount formatter. Always shows AT LEAST 2 fraction digits so
// "3" renders as "3.00" and "0.1" as "0.10". Max precision is the asset's
// decimals (BREAL = 6, SOL = 9). en-US locale keeps thousands separators
// stable across operators.
const formatAmount = (amount: string | number, currency: string) => {
  const n = typeof amount === 'number' ? amount : Number(amount)
  if (!Number.isFinite(n)) return `${amount} ${currency}`
  return `${n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: currency === 'SOL' ? 9 : 6,
  })} ${currency}`
}

// Number-only variant (no currency suffix) used by the summary cards where
// the asset label sits in its own span. Same precision rules as above.
const formatNumber = (n: number, currency: string) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: currency === 'SOL' ? 9 : 6,
  })

// Short-form Payment ID, e.g. "f1c2a8b9…". Used in table rows; full UUID
// is shown in the detail modal.
const shortenId = (id: string, head = 8) =>
  id.length <= head + 1 ? id : `${id.slice(0, head)}…`

const explorerUrl = (txHash: string) =>
  `https://explorer.solana.com/tx/${txHash}?cluster=devnet`

// Minimal placeholder used in the detail panel for null fields, so the
// styling stays consistent without inline style blobs.
const Empty = () => <span className="empty-cell">—</span>

// ─── App ─────────────────────────────────────────────────────────────────────

export default function App() {
  const [payments,  setPayments]  = useState<Payment[]>([])
  const [total,     setTotal]     = useState(0)
  const [loading,   setLoading]   = useState(false)
  const [error,     setError]     = useState<string | null>(null)
  const [selected,  setSelected]  = useState<Payment | null>(null)

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL')
  const [assetFilter,  setAssetFilter]  = useState<AssetFilter>('ALL')

  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    listPayments({
      limit:    PAGE_SIZE,
      status:   statusFilter === 'ALL' ? undefined : statusFilter,
      currency: assetFilter  === 'ALL' ? undefined : assetFilter,
    })
      .then(res => {
        if (cancelled) return
        setPayments(res.items)
        setTotal(res.total)
      })
      .catch(err => {
        if (cancelled) return
        setError(err?.message ?? 'Failed to load payments.')
        setPayments([])
        setTotal(0)
      })
      .finally(() => { if (!cancelled) setLoading(false) })

    return () => { cancelled = true }
  }, [statusFilter, assetFilter, reloadTick])

  // Computed from the currently-loaded page. `total` is the unfiltered count
  // returned by the backend so the "Total payments" card shows true totals
  // when no filter is applied. Volumes are split by asset because adding
  // SOL and BREAL would be meaningless. The 24h window is computed against
  // `paidAt` for COMPLETED payments only.
  const summary = useMemo(() => {
    const now = Date.now()
    const dayAgo = now - 24 * 60 * 60 * 1000

    let volBreal = 0
    let volSol   = 0
    let vol24Breal = 0
    let vol24Sol   = 0

    for (const p of payments) {
      if (p.status !== 'COMPLETED') continue
      const amt = Number(p.amount)
      if (!Number.isFinite(amt)) continue
      if (p.currency === 'BREAL') volBreal += amt
      else if (p.currency === 'SOL') volSol += amt

      const paidAtMs = p.paidAt ? Date.parse(p.paidAt) : NaN
      if (Number.isFinite(paidAtMs) && paidAtMs >= dayAgo) {
        if (p.currency === 'BREAL') vol24Breal += amt
        else if (p.currency === 'SOL') vol24Sol += amt
      }
    }

    return { volBreal, volSol, vol24Breal, vol24Sol }
  }, [payments])

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">FinReal Payments Dashboard</div>
        <div className="app-subtitle">Solana Devnet · Live Data · Read-only</div>
      </header>
      <div className="app-divider" />

      {/* Summary */}
      <div className="summary-grid">
        <div className="summary-card">
          <div className="summary-label">Total payments</div>
          <div className="summary-value">{total.toLocaleString()}</div>
          <div className="summary-sub">
            {payments.length === total
              ? `${payments.length} loaded`
              : `${payments.length} loaded of ${total.toLocaleString()}`}
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-label">Total volume</div>
          <div className="summary-value">
            {formatNumber(summary.volBreal, 'BREAL')}
            <span className="summary-asset">BREAL</span>
          </div>
          <div className="summary-sub">
            {formatNumber(summary.volSol, 'SOL')} SOL
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-label">Last 24h volume</div>
          <div className="summary-value">
            {formatNumber(summary.vol24Breal, 'BREAL')}
            <span className="summary-asset">BREAL</span>
          </div>
          <div className="summary-sub">
            {formatNumber(summary.vol24Sol, 'SOL')} SOL
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="filter-bar">
        <div className="filter-group">
          <label className="filter-label" htmlFor="f-status">Status</label>
          <select
            id="f-status"
            className="filter-select"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as StatusFilter)}
          >
            {STATUS_OPTIONS.map(s => (
              <option key={s} value={s}>{s === 'ALL' ? 'All' : s}</option>
            ))}
          </select>
        </div>

        <div className="filter-group">
          <label className="filter-label" htmlFor="f-asset">Asset</label>
          <select
            id="f-asset"
            className="filter-select"
            value={assetFilter}
            onChange={e => setAssetFilter(e.target.value as AssetFilter)}
          >
            {ASSET_OPTIONS.map(a => (
              <option key={a} value={a}>{a === 'ALL' ? 'All' : a}</option>
            ))}
          </select>
        </div>

        <div className="filter-spacer" />
        <span className="filter-count">
          {loading ? 'Loading…' : `${payments.length} of ${total.toLocaleString()}`}
        </span>
        <button
          className="filter-refresh"
          onClick={() => setReloadTick(t => t + 1)}
          disabled={loading}
        >
          Refresh
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {/* Table */}
      <div className="table-wrap">
        <table className="payments">
          <thead>
            <tr>
              <th>Payment ID</th>
              <th>Amount</th>
              <th>Asset</th>
              <th>Status</th>
              <th>QVAC</th>
              <th>Tx Hash</th>
              <th>Timestamp</th>
              <th className="th-action" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {payments.map(p => (
              <tr key={p.id} onClick={() => setSelected(p)}>
                <td className="tx" title={p.id}>{shortenId(p.id)}</td>
                <td className="amount">{formatAmount(p.amount, p.currency)}</td>
                <td>
                  <span className={`badge badge-asset-${p.currency}`}>{p.currency}</span>
                </td>
                <td>
                  <span className={`badge badge-status-${p.status}`}>{p.status}</span>
                </td>
                <td>
                  {p.qvac ? (
                    <span
                      className={`badge badge-qvac-${p.qvac.status}`}
                      title={p.qvac.reason}
                    >
                      {QVAC_LABEL[p.qvac.status]}
                    </span>
                  ) : (
                    <span className="empty-cell">—</span>
                  )}
                </td>
                <td className="tx">
                  {p.txHash ? (
                    <a
                      href={explorerUrl(p.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={e => e.stopPropagation()}
                      title={p.txHash}
                    >
                      {shortenHash(p.txHash)}
                    </a>
                  ) : (
                    <span className="empty-cell">—</span>
                  )}
                </td>
                <td className="timestamp">
                  {formatTimestamp(p.paidAt ?? p.createdAt)}
                </td>
                <td className="td-action">
                  <button
                    type="button"
                    className="row-action"
                    onClick={e => { e.stopPropagation(); setSelected(p) }}
                  >
                    View
                  </button>
                </td>
              </tr>
            ))}
            {!loading && payments.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {error ? 'No data — see error above.' : 'No payments match the current filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="app-footer">
        API Endpoint: <code>{import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3000/api/v1'}</code>
      </div>

      {selected && (
        <DetailModal payment={selected} onClose={() => setSelected(null)} />
      )}
    </div>
  )
}

// ─── Detail modal ────────────────────────────────────────────────────────────

function DetailModal({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Payment details"
    >
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">Payment details</div>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="modal-body">
          {/* Identifiers */}
          <section className="detail-section">
            <div className="detail-section-title">Identifiers</div>
            <dl className="detail">
              <dt>Payment ID</dt>
              <dd className="mono">{payment.id}</dd>

              <dt>Reference</dt>
              <dd>{payment.reference ?? <Empty />}</dd>
            </dl>
          </section>

          {/* Status & amount */}
          <section className="detail-section">
            <div className="detail-section-title">Status &amp; Amount</div>
            <dl className="detail">
              <dt>Status</dt>
              <dd>
                <span className={`badge badge-status-${payment.status}`}>{payment.status}</span>
              </dd>

              <dt>Asset</dt>
              <dd>
                <span className={`badge badge-asset-${payment.currency}`}>{payment.currency}</span>
              </dd>

              <dt>Amount</dt>
              <dd>{formatAmount(payment.amount, payment.currency)}</dd>
            </dl>
          </section>

          {/* Settlement */}
          <section className="detail-section">
            <div className="detail-section-title">Settlement</div>
            <dl className="detail">
              <dt>Merchant address</dt>
              <dd className="mono">{payment.merchantAddress ?? <Empty />}</dd>

              <dt>Tx Hash</dt>
              <dd className="mono">
                {payment.txHash ? (
                  <a
                    href={explorerUrl(payment.txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {payment.txHash}
                  </a>
                ) : <Empty />}
              </dd>
            </dl>
          </section>

          {/* Timestamps */}
          <section className="detail-section">
            <div className="detail-section-title">Timestamps</div>
            <dl className="detail">
              <dt>Created</dt>
              <dd>{formatTimestamp(payment.createdAt)}</dd>

              <dt>Paid</dt>
              <dd>
                {payment.paidAt ? formatTimestamp(payment.paidAt) : <Empty />}
              </dd>

              <dt>Expires</dt>
              <dd>
                {payment.expiresAt ? formatTimestamp(payment.expiresAt) : <Empty />}
              </dd>
            </dl>
          </section>

          {/* QVAC contextual signal. Rendered only when the backend has a
              result on file. Older payments created before the QVAC layer
              was deployed will not have one. */}
          {payment.qvac && (
            <section className="detail-section">
              <div className="detail-section-title">QVAC context</div>
              <dl className="detail">
                <dt>Signal</dt>
                <dd>
                  <span className={`badge badge-qvac-${payment.qvac.status}`}>
                    {QVAC_LABEL[payment.qvac.status]}
                  </span>
                </dd>

                <dt>Score</dt>
                <dd>{payment.qvac.score}</dd>

                <dt>Reason</dt>
                <dd>{payment.qvac.reason || <Empty />}</dd>

                <dt>Matched payment</dt>
                <dd className="mono">
                  {payment.qvac.matchedPaymentId ?? <Empty />}
                </dd>
              </dl>
            </section>
          )}

          {/* Description (only when present, keeps the modal compact otherwise) */}
          {payment.description && (
            <section className="detail-section">
              <div className="detail-section-title">Description</div>
              <p className="detail-paragraph">{payment.description}</p>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
