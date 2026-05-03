/**
 * WDK Integration Interface – Prospera
 * ─────────────────────────────────────────────────────────────────────────────
 * This interface defines the contract for the Wallet Development Kit (WDK)
 * provider. When the real WDK SDK is available, create a concrete class that
 * implements IWdkProvider and register it in WalletModule.
 *
 * Providers:
 *   - StubWdkProvider  → WDK_PROVIDER=stub  (default, no-op, for local dev)
 *   - SolanaWdkProvider → WDK_PROVIDER=solana (real, via @tetherto/wdk-wallet-solana)
 */

/** Injection token used by WalletModule and WalletService */
export const WDK_PROVIDER_TOKEN = 'WDK_PROVIDER';

// ─── Shared types ─────────────────────────────────────────────────────────────

export interface WdkWallet {
  externalId: string;
  address: string;
  metadata?: Record<string, unknown>;
}

export interface WdkBalance {
  amount: string;
  currency: string;
  updatedAt: string;
}

export interface WdkTransferRequest {
  fromAddress: string;
  toAddress: string;
  /** Human-readable amount, e.g. "0.05" — converted to base units inside the provider. */
  amount: string;
  /** AssetSymbol (e.g. "SOL", "BREAL"). Drives the routing inside the provider. */
  currency: string;
  reference?: string;
  /**
   * Required by signing providers (e.g. SolanaWdkProvider).
   */
  encryptedSeed?: string;

  // ── SPL token routing ──────────────────────────────────────────────────────
  /** Base58 mint address for SPL transfers. Omit for native SOL. */
  tokenMint?: string;
  /** Decimals of the SPL token (BREAL = 6). Required when `tokenMint` is set. */
  tokenDecimals?: number;
}

export interface WdkTransferResult {
  txHash: string;
  status: 'pending' | 'confirmed' | 'failed';
  timestamp: string;
}

// ─── Incoming-transfer verification (Phase 4) ────────────────────────────────
//
// External-wallet payment confirmation. When a payer settles with their own
// wallet (Phantom/Solflare/etc.) the backend never sees the transaction
// directly. The Terminal forwards the resulting transaction hash, and
// PaymentsService asks the provider to verify it on-chain BEFORE flipping
// the payment to COMPLETED.
//
// Result is structured (rather than thrown) so the caller can map specific
// failures to clean BadRequestException messages without parsing strings.

export interface VerifyIncomingTransferRequest {
  /** On-chain signature / hash provided by the payer's wallet. */
  txHash:         string;
  /** Merchant's on-chain wallet address (the SOL account, NOT an ATA). */
  toAddress:      string;
  /** Human-readable expected amount, e.g. "0.05". */
  expectedAmount: string;
  /** AssetSymbol — drives the routing inside the provider. */
  currency:       string;
  /** Required for SPL tokens (BREAL etc.). Omit for native SOL. */
  tokenMint?:     string;
  /** Required when `tokenMint` is set. */
  tokenDecimals?: number;
}

export interface VerifyIncomingTransferResult {
  ok:           boolean;
  reason?:      string;
  receivedRaw?: string;
}

// ─── Contract ─────────────────────────────────────────────────────────────────

export interface IWdkProvider {
  createWallet(userId: string): Promise<WdkWallet>;
  getBalance(address: string): Promise<WdkBalance>;
  transfer(request: WdkTransferRequest): Promise<WdkTransferResult>;

  /**
   * Verifies that a previously-broadcast transaction credited the merchant
   * by at least the requested amount. Read-only — no seed required.
   * Returns a structured result; never throws for "tx not yet propagated"
   * or "wrong amount" — those are reported via `ok=false`.
   */
  verifyIncomingTransfer(
    request: VerifyIncomingTransferRequest,
  ): Promise<VerifyIncomingTransferResult>;
}

// ─── Stub (fallback for local dev without real credentials) ───────────────────

export class StubWdkProvider implements IWdkProvider {
  async createWallet(userId: string): Promise<WdkWallet> {
    return {
      externalId: `stub-ext-${userId}`,
      address: `STUB_${userId.replace(/-/g, '').slice(0, 16).toUpperCase()}`,
      metadata: {
        provider: 'stub',
        network: 'stub',
        note: 'Set WDK_PROVIDER=solana to use the real Solana WDK',
      },
    };
  }

  async getBalance(_address: string): Promise<WdkBalance> {
    return {
      amount: '0',
      currency: 'SOL',
      updatedAt: new Date().toISOString(),
    };
  }

  async transfer(_request: WdkTransferRequest): Promise<WdkTransferResult> {
    return {
      txHash: `STUB_TX_${Date.now()}`,
      status: 'pending',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Stub verification: in demo mode there is no real chain to query, so we
   * accept any txHash that "looks" non-empty. This keeps the stub usable for
   * end-to-end testing of the new /confirm-external endpoint without
   * requiring Solana credentials.
   */
  async verifyIncomingTransfer(
    request: VerifyIncomingTransferRequest,
  ): Promise<VerifyIncomingTransferResult> {
    if (!request.txHash || request.txHash.trim().length < 8) {
      return { ok: false, reason: 'txHash is missing or too short.' };
    }
    return { ok: true, receivedRaw: '0' };
  }
}
