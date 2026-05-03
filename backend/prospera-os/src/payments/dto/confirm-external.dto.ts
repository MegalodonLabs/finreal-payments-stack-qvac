import { IsString, Length } from 'class-validator';

/**
 * Body for POST /api/v1/payments/:id/confirm-external (Phase 4).
 *
 * The Terminal forwards the txHash returned by the user's external wallet
 * (Phantom/Solflare/etc.) so the backend can verify it on-chain and flip the
 * payment to COMPLETED. Everything else needed for verification is read
 * server-side from the Payment record — we deliberately do NOT trust any
 * other field from the client here.
 */
export class ConfirmExternalDto {
  // Solana base58 signatures are 86–88 chars in practice. We allow a slightly
  // wider band to be tolerant of versioned-tx variants while still rejecting
  // obviously malformed input.
  @IsString()
  @Length(64, 128, { message: 'txHash must be a Solana transaction signature.' })
  txHash!: string;
}
