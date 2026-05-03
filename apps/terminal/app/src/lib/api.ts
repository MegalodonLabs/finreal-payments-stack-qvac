// ──────────────────────────────────────────────────────────────────────────────
//  api.ts  —  Minimal client for the Prospera OS backend.
//
//  WHAT CHANGED
//    This file is NEW. It introduces backend-driven payments to the Terminal.
//    Until now, the Terminal generated payment requests purely client-side and
//    detected settlement by polling the merchant's on-chain ATA balance via
//    `usePaymentDetection`. We are now beginning the migration to the backend
//    (Prospera OS) as the source of truth for payment state.
//
//  TEMPORARY
//    - Polling. The Terminal polls `getPayment(id)` every ~2-3s until the
//      backend reports a terminal status. This will eventually be replaced by
//      a push channel (WebSocket / SSE) once the backend exposes one.
//
//  CONFIGURATION
//    The base URL is read from `API_BASE_URL` in `../config`, which itself
//    falls back to `http://localhost:3000/api/v1` when `VITE_API_BASE_URL`
//    is not set. We deliberately do NOT inline the URL inside individual
//    request calls so it stays env-driven from a single source of truth.
//
//  SCOPE
//    Only two endpoints are wired up here, matching the existing backend
//    surface: POST /payments/create and GET /payments/:id. We deliberately
//    do NOT consume /payments/pay - settlement from the Terminal still goes
//    on-chain via Phantom/Solflare; the backend will recognise it through its
//    own confirmation logic (to be implemented backend-side, not here).
// ──────────────────────────────────────────────────────────────────────────────

import { API_BASE_URL, MERCHANT_WALLET_ID } from '../config'

// ── Types ─────────────────────────────────────────────────────────────────────

export type PaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'EXPIRED'

/**
 * Assets the Terminal can request from the backend. Mirrors
 * SUPPORTED_ASSETS in the backend's wallet/assets.ts.
 *
 *   'SOL'   -> native SOL (demo / fallback)
 *   'BREAL' -> SPL token (default for the Terminal)
 */
export type Asset = 'SOL' | 'BREAL'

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
}

// ── Internal helpers ──────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(public status: number, public body: unknown, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

function extractBackendMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const msg = (body as { message?: unknown }).message
    if (Array.isArray(msg))     return msg.filter(Boolean).map(String).join('; ')
    if (typeof msg === 'string' && msg.length > 0) return msg
  }
  return `Request failed with status ${status}`
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return text }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url    = `${API_BASE_URL}${path}`
  const method = init?.method ?? 'GET'

  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      ...init,
    })
  } catch (err) {
    console.error('[api] network error', { method, url, error: err })
    throw new Error(
      `Cannot reach backend at ${API_BASE_URL}. ` +
      `Check it is running and that VITE_API_BASE_URL is correct.`,
    )
  }

  const text = await res.text()
  const body = text ? safeJson(text) : null

  if (!res.ok) {
    const message = extractBackendMessage(body, res.status)
    console.error('[api] request failed', {
      method,
      url,
      status:     res.status,
      statusText: res.statusText,
      body,
    })
    throw new ApiError(res.status, body, message)
  }

  return body as T
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * POST /payments/create
 *
 * `currency` is optional and lets the caller pick the asset:
 *   - 'SOL'   -> native SOL (demo / fallback path)
 *   - 'BREAL' -> SPL token (Phase 2 default for the Terminal)
 *   - omitted -> backend default (SOL), preserved for backward compatibility
 */
export async function createPayment(
  amount:    string,
  currency?: Asset,
): Promise<Payment> {
  if (!MERCHANT_WALLET_ID) {
    throw new Error(
      'MERCHANT_WALLET_ID is not configured. Set VITE_MERCHANT_WALLET_ID in the Terminal app env.',
    )
  }

  // Build body conditionally so we don't send `currency: undefined` on the
  // wire when callers omit it.
  const body: Record<string, unknown> = {
    merchantWalletId: MERCHANT_WALLET_ID,
    amount,
  }
  if (currency) body.currency = currency

  return request<Payment>('/payments/create', {
    method: 'POST',
    body:   JSON.stringify(body),
  })
}

/**
 * GET /payments/:id
 */
export async function getPayment(paymentId: string): Promise<Payment> {
  return request<Payment>(`/payments/${paymentId}`, { method: 'GET' })
}

/**
 * POST /payments/:id/confirm-external  (Phase 4)
 *
 * Forwards the on-chain signature returned by the user's external wallet
 * (Phantom/Solflare/etc.) so the backend can verify the transaction and
 * flip the payment to COMPLETED. The Terminal MUST NOT mark the payment
 * complete locally — the backend remains the source of truth.
 *
 * Idempotent on the backend: re-submitting the same txHash for an already-
 * completed payment returns the existing record without erroring.
 */
export async function confirmExternalPayment(
  paymentId: string,
  txHash:    string,
): Promise<Payment> {
  return request<Payment>(`/payments/${paymentId}/confirm-external`, {
    method: 'POST',
    body:   JSON.stringify({ txHash }),
  })
}
