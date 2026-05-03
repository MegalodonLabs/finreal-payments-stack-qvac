import {
  IsUUID,
  IsString,
  IsOptional,
  IsIn,
  MaxLength,
  Matches,
} from 'class-validator';
import { SUPPORTED_ASSETS } from '../../wallet/assets';

export class CreatePaymentDto {
  // Internal wallet ID of who will receive the payment
  @IsUUID('4', { message: 'merchantWalletId must be a valid UUID v4.' })
  merchantWalletId!: string;

  // Amount in the payment currency (e.g. "0.05" for 0.05 SOL or 1.5 BREAL)
  @IsString()
  @Matches(/^\d+(\.\d{1,9})?$/, {
    message: 'amount must be a positive number with up to 9 decimal places.',
  })
  amount!: string;

  // Asset symbol — defaults to SOL in the service layer.
  // Phase 2 supports SOL (native, demo/fallback) and BREAL (SPL token).
  @IsOptional()
  @IsString()
  @MaxLength(10)
  @IsIn(SUPPORTED_ASSETS as unknown as string[], {
    message: `currency must be one of: ${SUPPORTED_ASSETS.join(', ')}.`,
  })
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  // Caller-supplied external reference for idempotency (e.g. order ID, invoice number)
  // Must be unique across all payments if provided
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reference?: string;
}
