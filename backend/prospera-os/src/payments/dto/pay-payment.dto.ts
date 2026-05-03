import { IsUUID } from 'class-validator';

export class PayPaymentDto {
  // Payment to settle
  @IsUUID('4', { message: 'paymentId must be a valid UUID v4.' })
  paymentId!: string;

  // Internal wallet of the payer (must be wdk-solana, active, and funded)
  @IsUUID('4', { message: 'fromWalletId must be a valid UUID v4.' })
  fromWalletId!: string;
}
