import {
  IsInt,
  IsOptional,
  IsString,
  IsIn,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SUPPORTED_ASSETS } from '../../wallet/assets';

/**
 * Query parameters for GET /api/v1/payments.
 *
 * All fields are optional. Defaults are applied in the service layer:
 *   - limit  defaults to 50, capped at 200
 *   - offset defaults to 0
 *   - status / currency are server-side `IN` filters
 */
export class ListPaymentsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  // Mirror of Prisma's PaymentStatus enum. Kept as a string literal list so
  // we don't import the generated client at the DTO layer.
  @IsOptional()
  @IsString()
  @IsIn(['PENDING', 'COMPLETED', 'FAILED', 'EXPIRED'], {
    message: 'status must be one of: PENDING, COMPLETED, FAILED, EXPIRED.',
  })
  status?: string;

  @IsOptional()
  @IsString()
  @IsIn(SUPPORTED_ASSETS as unknown as string[], {
    message: `currency must be one of: ${SUPPORTED_ASSETS.join(', ')}.`,
  })
  currency?: string;
}
