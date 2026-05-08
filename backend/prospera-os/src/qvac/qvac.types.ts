/**
 * QVAC types and provider contract.
 * ──────────────────────────────────────────────────────────────────────────────
 * QVAC by Tether (https://docs.qvac.tether.io/) is a local-first AI SDK and
 * ecosystem for private, local, and peer-to-peer AI applications. Inside this
 * project, QVAC is positioned as a local contextual intelligence layer for
 * payment intents: it looks at incoming charges and surfaces possible
 * duplicates or repeated patterns the operator may want to review.
 *
 * The provider is intentionally pluggable. The first concrete implementation
 * (LocalQvacProvider) computes deterministic similarity over the recent
 * payment history without calling any remote service. A future provider can
 * delegate to the actual @qvac/sdk runtime by implementing IQvacProvider and
 * being bound through QVAC_PROVIDER_TOKEN in QvacModule.
 *
 * Status meanings:
 *   NO_SIMILAR_PAYMENT    — no recent payment looks related; safe to proceed.
 *   POSSIBLE_DUPLICATE    — a recent payment looks very close; review it.
 *   REVIEW_RECOMMENDED    — partial overlap; worth a glance but not a duplicate.
 *
 * The result is advisory only. PaymentsService never blocks creation based on
 * the QVAC status; it simply attaches the signal to the response so operators
 * have early visibility.
 */

export type QvacStatus =
  | 'NO_SIMILAR_PAYMENT'
  | 'POSSIBLE_DUPLICATE'
  | 'REVIEW_RECOMMENDED';

export interface QvacAnalyzeInput {
  amount:           string;
  currency:         string;
  merchantWalletId: string;
  reference?:       string | null;
  description?:     string | null;
  /**
   * The id of the payment being analyzed (when already persisted), so the
   * provider can exclude it from the candidate set. Optional.
   */
  paymentId?: string;
}

export interface QvacContextResult {
  status:             QvacStatus;
  score:              number;
  reason:             string;
  matchedPaymentId?:  string;
}

export const QVAC_PROVIDER_TOKEN = 'QVAC_PROVIDER';

/**
 * Primary contract for QVAC providers. Mirrors the IWdkProvider pattern used
 * by WalletModule. Read-only: never mutates state.
 */
export interface IQvacProvider {
  analyzePaymentIntent(input: QvacAnalyzeInput): Promise<QvacContextResult>;
}
