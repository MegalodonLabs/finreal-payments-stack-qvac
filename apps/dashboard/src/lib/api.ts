// ──────────────────────────────────────────────────────────────────────────────
//  api.ts — Read-only client for the Prospera OS dashboard.
//
//  The dashboard is purely observational. It fetches the paginated payment
//  list and (optionally) a single payment detail. No state is mutated on the
//  backend from this app.
//
//  Base URL is read from VITE_API_BASE_URL (with a sane localhost default),
//  matching the convention used by the Terminal app.
// ──────────────────────────────────────────────────────────────────────────────

const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)
  ?? 'http://localhost:3000/api/v1'

export type PaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'EXPIRED'
export type Asset         = 'SOL' | 'BREAL'

// ─── QVAC contextual signal ─────────────────────────────────────────────────
//
// Mirrors the QvacContextResult shape returned by Prospera OS. The QVAC
// layer is advisory: the payment is always created regardless of status.
// See backend/src/qvac/ for the analysis logic.
export type QvacStatus =
  | 'NO_SIMILAR_PAYMENT'
  | 'POSSIBLE_DUPLICATE'
  | 'REVIEW_RECOMMENDED'

export interface QvacContext {
  status:             QvacStatus
  score:              number
  reason:             string
  matchedPaymentId?:  string | null
}

export interface Payment {
  id:               string
  status:           PaymentStatus
  amount:           string
  currency:         string
  merchantWalletId: string
  merchantAddress:  string | null
  description:      string | null
  reference:        string | null
  txHash:           string | null
  paidAt:           string | null
  expiresAt:        string | null
  createdAt:        string
  updatedAt:        string
  // QVAC contextual signal. Null when the analysis hasn't run yet (e.g.
  // payments created before the QVAC layer was deployed).
  qvac?:            QvacContext | null
}

export interface PaymentList {
  items:  Payment[]
  total:  number
  limit:  number
  offset: number
}

export class ApiError extends Error {
  constructor(public status: number, public body: unknown, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return text }
}

async function request<T>(path: string): Promise<T> {
  const url = `${API_BASE_URL}${path}`
  let res: Response
  try {
    res = await fetch(url, { headers: { 'Content-Type': 'application/json' } })
  } catch (err) {
    console.error('[dashboard:api] network error', { url, error: err })
    throw new Error(
      `Cannot reach backend at ${API_BASE_URL}. ` +
      `Check it is running and that VITE_API_BASE_URL is correct.`,
    )
  }

  const text = await res.text()
  const body = text ? safeJson(text) : null

  if (!res.ok) {
    const msg =
      (body && typeof body === 'object' && 'message' in body
        ? Array.isArray((body as { message: unknown }).message)
          ? ((body as { message: string[] }).message).join('; ')
          : String((body as { message: unknown }).message)
        : `Request failed with status ${res.status}`)
    console.error('[dashboard:api] request failed', { url, status: res.status, body })
    throw new ApiError(res.status, body, msg)
  }

  return body as T
}

export interface ListParams {
  limit?:    number
  offset?:   number
  status?:   PaymentStatus
  currency?: Asset
}

export function listPayments(params: ListParams = {}): Promise<PaymentList> {
  const q = new URLSearchParams()
  if (params.limit    !== undefined) q.set('limit',    String(params.limit))
  if (params.offset   !== undefined) q.set('offset',   String(params.offset))
  if (params.status)                 q.set('status',   params.status)
  if (params.currency)               q.set('currency', params.currency)
  const qs = q.toString()
  return request<PaymentList>(`/payments${qs ? `?${qs}` : ''}`)
}

export function getPayment(id: string): Promise<Payment> {
  return request<Payment>(`/payments/${id}`)
}
