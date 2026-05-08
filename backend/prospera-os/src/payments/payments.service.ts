import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { PayPaymentDto } from './dto/pay-payment.dto';
import {
  AssetSymbol,
  DEFAULT_ASSET,
  normaliseCurrency,
  resolveAssetConfig,
} from '../wallet/assets';
import { QvacService } from '../qvac/qvac.service';
import { QvacContextResult } from '../qvac/qvac.types';

/**
 * Local enrichment of Prisma's Payment type with the QVAC columns.
 *
 * The qvac_* columns are added by migration
 * 20260508190000_add_qvac_fields_to_payment; once `prisma generate` is run,
 * Prisma's own Payment type will include them and this shim becomes a no-op
 * superset. Until then, declaring the fields here keeps the type checker
 * happy without disabling strict checking on the rest of the file.
 */
type PaymentWithQvac = Payment & {
  qvacStatus:           string | null;
  qvacScore:            number | null;
  qvacReason:           string | null;
  qvacMatchedPaymentId: string | null;
};

/**
 * Public response shape for endpoints that return a Payment.
 * Adds the flattened `merchantAddress` and a nested `qvac` block on top of
 * the raw Prisma row. The flat qvac_* columns remain on the row for clients
 * that prefer them, but the canonical access path is `payment.qvac`.
 */
export type PaymentResponse = PaymentWithQvac & {
  merchantAddress: string | null;
  qvac:            QvacContextResult | null;
};

function projectQvac(p: PaymentWithQvac): QvacContextResult | null {
  if (!p.qvacStatus) return null;
  return {
    status:           p.qvacStatus as QvacContextResult['status'],
    score:            p.qvacScore  ?? 0,
    reason:           p.qvacReason ?? '',
    matchedPaymentId: p.qvacMatchedPaymentId ?? undefined,
  };
}

const PAYMENT_TTL_MS = 60 * 60 * 1000; // 1 hour

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly walletService: WalletService,
    private readonly qvacService: QvacService,
  ) {}

  // ─── Create ────────────────────────────────────────────────────────────────

  async create(dto: CreatePaymentDto): Promise<PaymentResponse> {
    const merchantWallet = await this.prisma.wallet.findUnique({
      where: { id: dto.merchantWalletId },
      select: { id: true, status: true, address: true },
    });
    if (!merchantWallet) {
      throw new NotFoundException(
        `Merchant wallet "${dto.merchantWalletId}" not found.`,
      );
    }
    if (merchantWallet.status !== 'ACTIVE') {
      throw new BadRequestException('Merchant wallet is not active.');
    }
    if (!merchantWallet.address) {
      throw new BadRequestException(
        'Merchant wallet has no on-chain address. Re-create the wallet.',
      );
    }

    const symbol = normaliseCurrency(dto.currency);
    if (!symbol) {
      throw new BadRequestException(
        `Unsupported currency "${dto.currency}". Supported: SOL, BREAL.`,
      );
    }
    this.walletService.resolveAssetOrThrow(symbol);

    if (dto.reference) {
      const duplicate = await this.prisma.payment.findUnique({
        where: { reference: dto.reference },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException(
          `A payment with reference "${dto.reference}" already exists (id: ${duplicate.id}).`,
        );
      }
    }

    const payment = await this.prisma.payment.create({
      data: {
        merchantWalletId: dto.merchantWalletId,
        amount: new Prisma.Decimal(dto.amount),
        currency: symbol,
        description: dto.description ?? null,
        reference: dto.reference ?? null,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + PAYMENT_TTL_MS),
      },
    });

    this.logger.log(
      `Payment created | id=${payment.id} | amount=${dto.amount} ${payment.currency} | ` +
        `merchant=${dto.merchantWalletId} | expiresAt=${payment.expiresAt?.toISOString()}`,
    );

    // QVAC contextual analysis. Failures here are non-fatal: a payment is
    // too important to reject because the advisory layer broke. The result
    // is also returned in the response so the dashboard sees it on the next
    // GET /payments/:id round-trip.
    let qvacResult: QvacContextResult | null = null;
    try {
      qvacResult = await this.qvacService.analyzePaymentIntent({
        amount:           dto.amount,
        currency:         symbol,
        merchantWalletId: dto.merchantWalletId,
        reference:        dto.reference   ?? null,
        description:      dto.description ?? null,
        paymentId:        payment.id,
      });

      await this.prisma.payment.update({
        where: { id: payment.id },
        // Cast: the local Prisma client may not have regenerated yet. The
        // four qvac_* fields are declared in schema.prisma and applied by
        // the migration above; once `prisma generate` runs, the cast
        // becomes a no-op.
        data: ({
          qvacStatus:           qvacResult.status,
          qvacScore:            qvacResult.score,
          qvacReason:           qvacResult.reason,
          qvacMatchedPaymentId: qvacResult.matchedPaymentId ?? null,
        } as unknown) as Prisma.PaymentUpdateInput,
      });
    } catch (err) {
      this.logger.warn(
        `QVAC analysis failed for payment ${payment.id}: ${(err as Error).message}`,
      );
    }

    return this.findById(payment.id);
  }

  // ─── Pay (internal-wallet path) ────────────────────────────────────────────

  async pay(dto: PayPaymentDto): Promise<Payment> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: dto.paymentId },
      include: {
        merchantWallet: {
          select: { id: true, address: true, status: true },
        },
      },
    });

    if (!payment) {
      throw new NotFoundException(`Payment "${dto.paymentId}" not found.`);
    }

    if (payment.status === 'COMPLETED') {
      throw new BadRequestException('This payment has already been settled.');
    }
    if (payment.status === 'FAILED') {
      throw new BadRequestException(
        'This payment has failed and cannot be retried. Create a new payment.',
      );
    }
    if (payment.status === 'EXPIRED') {
      throw new BadRequestException('This payment has expired.');
    }

    if (payment.expiresAt && payment.expiresAt < new Date()) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'EXPIRED' },
      });
      throw new BadRequestException(
        `Payment expired at ${payment.expiresAt.toISOString()}.`,
      );
    }

    if (payment.merchantWalletId === dto.fromWalletId) {
      throw new BadRequestException('Payer and merchant cannot be the same wallet.');
    }

    const merchantAddress = payment.merchantWallet.address;
    if (!merchantAddress) {
      throw new BadRequestException(
        'Merchant wallet has no on-chain address. The payment cannot be settled.',
      );
    }

    this.logger.log(
      `Settling payment | id=${payment.id} | fromWallet=${dto.fromWalletId} | ` +
        `to=${merchantAddress} | ${payment.amount} ${payment.currency}`,
    );

    try {
      const settleCurrency = payment.currency ?? DEFAULT_ASSET;
      const tx = await this.walletService.transfer({
        fromWalletId: dto.fromWalletId,
        toAddress: merchantAddress,
        amount: payment.amount.toString(),
        currency: settleCurrency,
        description: payment.description ?? `Payment ${payment.id}`,
      });

      const settled = await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'COMPLETED',
          txHash: tx.txHash,
          transactionId: tx.id,
          paidAt: new Date(),
        },
      });

      this.logger.log(
        `Payment settled | id=${settled.id} | txHash=${tx.txHash} | tx=${tx.id}`,
      );

      return settled;
    } catch (err) {
      await this.prisma.payment
        .update({
          where: { id: payment.id },
          data: { status: 'FAILED' },
        })
        .catch((updateErr: Error) =>
          this.logger.error(
            `Could not mark payment ${payment.id} as FAILED: ${updateErr.message}`,
          ),
        );

      this.logger.error(
        `Payment failed | id=${payment.id} | ${(err as Error).message}`,
        (err as Error).stack,
      );

      throw err;
    }
  }

  // ─── Confirm external (Phase 4) ────────────────────────────────────────────

  async confirmExternal(
    paymentId: string,
    txHash:    string,
  ): Promise<PaymentResponse> {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        merchantWallet: {
          select: { id: true, address: true, status: true },
        },
      },
    });
    if (!payment) {
      throw new NotFoundException(`Payment "${paymentId}" not found.`);
    }

    if (payment.status === 'COMPLETED' && payment.txHash === txHash) {
      return this.findById(payment.id);
    }

    if (payment.status === 'COMPLETED') {
      throw new BadRequestException(
        'Payment is already COMPLETED with a different transaction.',
      );
    }
    if (payment.status === 'FAILED') {
      throw new BadRequestException(
        'Payment is in FAILED state and cannot be confirmed externally.',
      );
    }
    if (payment.status === 'EXPIRED') {
      throw new BadRequestException('Payment has expired.');
    }
    if (payment.status !== 'PENDING') {
      throw new BadRequestException(
        `Unexpected payment status "${payment.status}".`,
      );
    }
    if (payment.expiresAt && payment.expiresAt < new Date()) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data:  { status: 'EXPIRED' },
      });
      throw new BadRequestException(
        `Payment expired at ${payment.expiresAt.toISOString()}.`,
      );
    }

    const merchantAddress = payment.merchantWallet.address;
    if (!merchantAddress) {
      throw new BadRequestException(
        'Merchant wallet has no on-chain address. Cannot verify external payment.',
      );
    }

    const symbol = (normaliseCurrency(payment.currency) ?? DEFAULT_ASSET) as AssetSymbol;
    const asset  = (() => {
      try { return resolveAssetConfig(symbol); }
      catch (err) { throw new BadRequestException((err as Error).message); }
    })();

    this.logger.log(
      `Verifying external payment | id=${payment.id} | asset=${symbol} | txHash=${txHash}`,
    );
    const verification = await this.walletService.verifyExternalTransfer({
      txHash,
      toAddress:     merchantAddress,
      expectedAmount: payment.amount.toString(),
      currency:      symbol,
      tokenMint:     asset.kind === 'spl' ? asset.mintAddress : undefined,
      tokenDecimals: asset.kind === 'spl' ? asset.decimals    : undefined,
    });

    if (!verification.ok) {
      this.logger.warn(
        `External payment verification REJECTED | id=${payment.id} | reason=${verification.reason}`,
      );
      throw new BadRequestException(
        verification.reason ?? 'On-chain verification failed.',
      );
    }

    const externalTx = await this.prisma.transaction.create({
      data: {
        fromWalletId: null,
        toWalletId:   payment.merchantWalletId,
        amount:       payment.amount,
        currency:     symbol,
        type:         'TRANSFER',
        status:       'COMPLETED',
        description:  payment.description ?? `External payment ${payment.id}`,
        txHash,
        wdkReference: txHash,
      },
    });

    const completed = await this.prisma.payment.update({
      where: { id: payment.id },
      data:  {
        status:        'COMPLETED',
        txHash,
        transactionId: externalTx.id,
        paidAt:        new Date(),
      },
    });

    this.logger.log(
      `External payment confirmed | id=${completed.id} | txHash=${txHash} | tx=${externalTx.id}`,
    );

    return this.findById(completed.id);
  }

  // ─── Read ──────────────────────────────────────────────────────────────────
  //
  // GET /api/v1/payments
  //
  // Read-only paginated list. Used by the operator dashboard. Returns the
  // same flattened shape as findById (merchantAddress alongside the Payment
  // fields) so a single response type can be shared by the frontend.
  //
  // All filters are optional. Server-side IN clauses; no full-text search
  // yet. Hard cap of 200 rows per page to keep the response bounded.
  async findAll(query: {
    limit?:    number;
    offset?:   number;
    status?:   string;
    currency?: string;
  }): Promise<{
    items:  PaymentResponse[];
    total:  number;
    limit:  number;
    offset: number;
  }> {
    const limit  = Math.min(Math.max(query.limit  ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);

    const where: Prisma.PaymentWhereInput = {};
    if (query.status)   where.status   = query.status as Prisma.PaymentWhereInput['status'];
    if (query.currency) where.currency = query.currency;

    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take:    limit,
        skip:    offset,
        include: {
          merchantWallet: { select: { address: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    const items: PaymentResponse[] = rows.map((row) => {
      const { merchantWallet, ...rest } = row as typeof row & {
        merchantWallet: { address: string | null };
      };
      return {
        ...(rest as PaymentWithQvac),
        merchantAddress: merchantWallet.address,
        qvac:            projectQvac(rest as PaymentWithQvac),
      };
    });

    return { items, total, limit, offset };
  }

  async findById(id: string): Promise<PaymentResponse> {
    const payment = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        merchantWallet: {
          select: { id: true, address: true },
        },
      },
    });

    if (!payment) {
      throw new NotFoundException(`Payment "${id}" not found.`);
    }

    const { merchantWallet, ...rest } = payment as typeof payment & {
      merchantWallet: { id: string; address: string | null };
    };

    return {
      ...(rest as PaymentWithQvac),
      merchantAddress: merchantWallet.address,
      qvac:            projectQvac(rest as PaymentWithQvac),
    };
  }
}
