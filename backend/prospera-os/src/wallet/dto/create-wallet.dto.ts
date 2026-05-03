import { IsUUID, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateWalletDto {
  @IsUUID('4', { message: 'userId must be a valid UUID v4.' })
  userId!: string;

  /**
   * Optional ISO 4217 currency code (defaults to "BRL" in the service layer).
   * Examples: BRL, USD, EUR
   */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;
}
