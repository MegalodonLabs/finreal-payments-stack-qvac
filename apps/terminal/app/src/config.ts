// ── Token ──────────────────────────────────────────────────────────────────────
export const TOKEN_MINT     = '9yC8LkyqpCFtXyBpEGBfrRtYu4nVc4VS3JGQQJmgJXr8'
export const TOKEN_SYMBOL   = 'BREAL'
export const TOKEN_DECIMALS = 6

// ── Merchant ───────────────────────────────────────────────────────────────────
// The deployer wallet acts as the payment receiver (kiosk merchant).
//
// MERCHANT_ADDRESS — used as a fallback recipient when the backend Payment
//   record's `merchantAddress` field is missing (shouldn't happen in
//   practice from Phase 2+, kept for robustness during local dev).
//
// MERCHANT_ATA — LEGACY. Kept for backward compatibility with the original
//   client-only payment-detection flow (see hooks/usePaymentDetection.ts).
//   No longer used as the SPL settlement target — the Terminal now derives
//   the recipient ATA at runtime from `payment.merchantAddress` so it
//   matches what the backend's confirm-external verifier expects (owner =
//   payment.merchantAddress, mint = TOKEN_MINT). Do NOT reintroduce this
//   constant into the active settlement path.
export const MERCHANT_ADDRESS = '6QBdpsrEUSUaxSDYLVnnCuRoZPP9dM44y27HEXzR79ye'
export const MERCHANT_ATA     = '3uzKCkxtcTmorMAhzCcoVdLB6fAD3Y7k28cYhr32j9c6'

// ── Network ────────────────────────────────────────────────────────────────────
// Override with VITE_RPC_URL in a .env file to use a private RPC.
export const RPC_URL = (import.meta.env.VITE_RPC_URL as string | undefined)
                     ?? 'https://api.devnet.solana.com'

// ── Payment session ────────────────────────────────────────────────────────────
export const POLL_INTERVAL_MS    = 3_000
export const PAYMENT_TIMEOUT_SEC = 120

// ── Backend (Prospera OS) ──────────────────────────────────────────────────────
//
// API_BASE_URL — Base URL for the backend REST surface (prefix /api/v1).
//   Override with VITE_API_BASE_URL.
//
// MERCHANT_WALLET_ID — internal wallet UUID (NOT the on-chain address) that
//   POST /payments/create requires as `merchantWalletId`. Must be a UUID v4
//   pointing at an ACTIVE wallet on the backend. Read from
//   VITE_MERCHANT_WALLET_ID; empty by default so a clear error is raised
//   if the operator forgets to configure it.
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)
                          ?? 'http://localhost:3000/api/v1'

export const MERCHANT_WALLET_ID =
  (import.meta.env.VITE_MERCHANT_WALLET_ID as string | undefined) ?? ''

// How often the Terminal polls GET /payments/:id while awaiting confirmation.
export const BACKEND_POLL_INTERVAL_MS = 2_500
