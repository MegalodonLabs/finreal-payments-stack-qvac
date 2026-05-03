import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Payment } from '@prisma/client';
import { PaymentsService } from './payments.service';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { PayPaymentDto } from './dto/pay-payment.dto';
import { ConfirmExternalDto } from './dto/confirm-external.dto';
import { ListPaymentsQueryDto } from './dto/list-payments.query.dto';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * POST /api/v1/payments/create
   *
   * Body: { merchantWalletId, amount, currency?, description?, reference? }
   * Returns the Payment record in PENDING status.
   */
  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() dto: CreatePaymentDto): Promise<Payment> {
    return this.paymentsService.create(dto);
  }

  /**
   * POST /api/v1/payments/pay
   *
   * Settles a PENDING payment using a payer's INTERNAL wallet.
   * Body: { paymentId, fromWalletId }
   */
  @Post('pay')
  @HttpCode(HttpStatus.OK)
  async pay(@Body() dto: PayPaymentDto): Promise<Payment> {
    return this.paymentsService.pay(dto);
  }

  /**
   * GET /api/v1/payments
   *
   * Read-only paginated list. Used by the operator dashboard.
   * Optional query params: limit, offset, status, currency.
   * Defaults: limit=50 (max 200), offset=0.
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  async findAll(
    @Query() query: ListPaymentsQueryDto,
  ): Promise<{
    items:  Array<Payment & { merchantAddress: string | null }>;
    total:  number;
    limit:  number;
    offset: number;
  }> {
    return this.paymentsService.findAll(query);
  }

  /**
   * GET /api/v1/payments/:id
   */
  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async findById(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<Payment & { merchantAddress: string | null }> {
    return this.paymentsService.findById(id);
  }

  /**
   * POST /api/v1/payments/:id/confirm-external  (Phase 4)
   *
   * Confirms a payment that was settled by an external wallet
   * (Phantom/Solflare etc.). Body: { txHash: "<solana signature>" }.
   *
   * The backend verifies the transaction on-chain BEFORE marking the
   * payment COMPLETED. The frontend cannot flip the state on its own.
   *
   * Returns the updated Payment record (same shape as GET /payments/:id).
   */
  @Post(':id/confirm-external')
  @HttpCode(HttpStatus.OK)
  async confirmExternal(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ConfirmExternalDto,
  ): Promise<Payment & { merchantAddress: string | null }> {
    return this.paymentsService.confirmExternal(id, dto.txHash);
  }
}
