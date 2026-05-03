/**
 * assets.ts — Asset registry for the Prospera backend.
 * ─────────────────────────────────────────────────────────────────────────────
 * Single source of truth for the currencies the backend can settle on Solana.
 *
 * SCOPE
 *   - Native SOL is always supported (existing demo / fallback path).
 *   - SPL tokens are opt-in per-asset. BReal is the first one wired up.
 *
 * DESIGN
 *   - We keep `currency` as a free-form string column in Prisma (no schema
 *     migration), but ALL service-layer reads/writes go through this module.
 *     Anything that isn't in `SUPPORTED_ASSETS` is rejected with a clear
 *     error before it ever reaches the chain.
 *   - The `mintAddress` for BReal is read lazily from the environment so
 *     stub-mode dev environments keep booting without it. A hard error is
 *     raised only when someone actually tries to settle a BREAL payment.
 *
 * ADDING A NEW SPL TOKEN LATER
 *   1. Add a new entry to `SUPPORTED_ASSETS` (kind: 'spl', read mint+decimals
 *      from new env vars).
 *   2. Document the env vars in `.env.example` and the backend README.
 *   No other code needs to change.
 */

export type AssetSymbol = 'SOL' | 'BREAL';

export const DEFAULT_ASSET: AssetSymbol = 'SOL';

/** Currencies the backend currently accepts for payments and transfers. */
export const SUPPORTED_ASSETS: readonly AssetSymbol[] = ['SOL', 'BREAL'] as const;

export interface NativeAssetConfig {
  symbol:    'SOL';
  kind:      'native';
  /** Number of base units per whole token (lamports for SOL = 1e9). */
  decimals:  9;
}

export interface SplAssetConfig {
  symbol:       AssetSymbol;
  kind:         'spl';
  /** Base58 SPL mint address. */
  mintAddress:  string;
  /** Token decimals. BREAL = 6 by default (override via env). */
  decimals:     number;
}

export type AssetConfig = NativeAssetConfig | SplAssetConfig;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Normalises a free-form `currency` value to a supported AssetSymbol.
 * Returns `null` for anything we don't support so callers can produce
 * a uniform 400-style error.
 */
export function normaliseCurrency(input: string | null | undefined): AssetSymbol | null {
  if (!input) return DEFAULT_ASSET;
  const upper = String(input).trim().toUpperCase();
  return (SUPPORTED_ASSETS as readonly string[]).includes(upper)
    ? (upper as AssetSymbol)
    : null;
}

/**
 * Resolves an asset's configuration, including any env-bound values.
 *
 * Throws if the asset is structurally supported (e.g. BREAL) but its
 * configuration is incomplete (e.g. missing BREAL_MINT_ADDRESS) — that's
 * a hard misconfiguration that should surface immediately.
 */
export function resolveAssetConfig(symbol: AssetSymbol): AssetConfig {
  switch (symbol) {
    case 'SOL':
      return { symbol: 'SOL', kind: 'native', decimals: 9 };

    case 'BREAL': {
      const mint = (process.env.BREAL_MINT_ADDRESS ?? '').trim();
      if (!mint) {
        throw new Error(
          'BREAL is enabled but BREAL_MINT_ADDRESS is not set in the environment. ' +
          'Add BREAL_MINT_ADDRESS=<base58-mint> to your .env (see .env.example).',
        );
      }

      const decimalsRaw = process.env.BREAL_DECIMALS;
      const decimals = decimalsRaw ? Number(decimalsRaw) : 6;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        throw new Error(
          `Invalid BREAL_DECIMALS="${decimalsRaw}". Expected an integer between 0 and 18.`,
        );
      }

      return {
        symbol: 'BREAL',
        kind: 'spl',
        mintAddress: mint,
        decimals,
      };
    }
  }
}

/**
 * Converts a human-readable amount (e.g. "0.05") into the raw base-unit
 * BigInt expected on-chain. Uses string math to avoid float precision loss.
 *
 *   toBaseUnits("0.05", 6)  → 50000n           (BREAL with 6 decimals)
 *   toBaseUnits("1.5",  9)  → 1500000000n      (SOL — 1.5 SOL in lamports)
 */
export function toBaseUnits(amount: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    throw new Error(`Invalid amount "${amount}". Expected positive decimal string.`);
  }
  const [whole, frac = ''] = amount.split('.');
  if (frac.length > decimals) {
    throw new Error(
      `Amount "${amount}" has more than ${decimals} decimal places for this asset.`,
    );
  }
  const padded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  // Strip leading zeros to keep BigInt() happy on inputs like "01"
  const combined = `${whole}${padded}`.replace(/^0+(?=\d)/, '');
  return BigInt(combined === '' ? '0' : combined);
}
