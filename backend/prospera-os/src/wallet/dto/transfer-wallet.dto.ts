import {
  IsUUID,
  IsString,
  IsOptional,
  IsIn,
  MaxLength,
  Matches,
} from 'class-validator';
import { SUPPORTED_ASSETS } from '../assets';

export class TransferWalletDto {
  // ID interno da wallet remetente (deve existir no nosso banco)
  @IsUUID('4', { message: 'fromWalletId must be a valid UUID v4.' })
  fromWalletId!: string;

  // Endereço base58 Solana do destinatário
  // Aceita qualquer wallet externa — não precisa estar no nosso banco
  @IsString()
  @Matches(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, {
    message: 'toAddress must be a valid Solana base58 address (32–44 chars).',
  })
  toAddress!: string;

  // Valor humano-legível (e.g. "0.001" para SOL, "1.5" para BREAL).
  // Usa string para preservar precisão antes de converter para Decimal / bigint.
  @IsString()
  @Matches(/^\d+(\.\d{1,9})?$/, {
    message:
      'amount must be a positive number with up to 9 decimal places (e.g. "0.001").',
  })
  amount!: string;

  // Asset a transferir. Opcional — default SOL para retro-compatibilidade.
  // Phase 2 suporta SOL (nativo) e BREAL (SPL token).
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
}
