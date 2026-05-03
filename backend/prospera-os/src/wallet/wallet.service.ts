import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  BadRequestException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Prisma, Transaction, Wallet } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { TransferWalletDto } from './dto/transfer-wallet.dto';
import {
  IWdkProvider,
  WDK_PROVIDER_TOKEN,
  VerifyIncomingTransferRequest,
  VerifyIncomingTransferResult,
} from './wdk/wdk.interface';
import {
  AssetSymbol,
  DEFAULT_ASSET,
  normaliseCurrency,
  resolveAssetConfig,
} from './assets';

/** Wallet shape returned to API consumers — never includes encryptedSeed */
export type WalletPublic = Omit<Wallet, 'encryptedSeed'>;

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WDK_PROVIDER_TOKEN) private readonly wdk: IWdkProvider,
  ) {}

  // ─── Create wallet ─────────────────────────────────────────────────────────

  async create(dto: CreateWalletDto): Promise<WalletPublic> {
    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException(`User with id "${dto.userId}" not found.`);
    }

    const existing = await this.prisma.wallet.findFirst({
      where: { userId: dto.userId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('This user already has an active wallet.');
    }

    const wdkWallet = await this.wdk.createWallet(dto.userId);
    this.logger.log(
      `WDK wallet provisioned | userId=${dto.userId} | address=${wdkWallet.address}`,
    );

    const rawMetadata = wdkWallet.metadata ?? {};
    const encryptedSeed =
      typeof rawMetadata['encryptedSeed'] === 'string'
        ? rawMetadata['encryptedSeed']
        : null;

    const { encryptedSeed: _removed, ...safeMetadata } =
      rawMetadata as Record<string, unknown>;

    const wallet = await this.prisma.wallet.create({
      data: {
        userId: dto.userId,
        address: wdkWallet.address,
        currency: dto.currency ?? 'BRL',
        wdkExternalId: wdkWallet.externalId,
        network: (safeMetadata['network'] as string | undefined) ?? null,
        provider: (safeMetadata['provider'] as string | undefined) ?? null,
        encryptedSeed,
        metadata: safeMetadata as Prisma.InputJsonValue,
        status: 'ACTIVE',
      },
    });

    return this.toPublic(wallet);
  }

  // ─── Read wallets ──────────────────────────────────────────────────────────

  async findByUserId(userId: string): Promise<WalletPublic[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException(`User with id "${userId}" not found.`);
    }

    const wallets = await this.prisma.wallet.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    const refreshed = await Promise.all(
      wallets.map((w) => this.refreshBalance(w)),
    );

    return refreshed.map((w) => this.toPublic(w));
  }

  // ─── Transfer (SOL or SPL) ─────────────────────────────────────────────────

  async transfer(dto: TransferWalletDto): Promise<Transaction> {
    const symbol = normaliseCurrency(dto.currency);
    if (!symbol) {
      throw new BadRequestException(
        `Unsupported currency "${dto.currency}". Supported: SOL, BREAL.`,
      );
    }
    const asset = this.resolveAssetOrThrow(symbol);

    const fromWallet = await this.prisma.wallet.findUnique({
      where: { id: dto.fromWalletId },
    });
    if (!fromWallet) {
      throw new NotFoundException(
        `Source wallet "${dto.fromWalletId}" not found.`,
      );
    }

    if (fromWallet.status !== 'ACTIVE') {
      throw new BadRequestException('Source wallet is not active.');
    }
    if (fromWallet.provider !== 'wdk-solana') {
      throw new BadRequestException(
        'On-chain transfers are only supported for wdk-solana wallets.',
      );
    }
    if (!fromWallet.address) {
      throw new BadRequestException(
        'Source wallet has no on-chain address. Re-create the wallet.',
      );
    }
    if (!fromWallet.encryptedSeed) {
      throw new BadRequestException(
        'Source wallet has no signing key. Re-create the wallet.',
      );
    }
    if (fromWallet.address === dto.toAddress) {
      throw new BadRequestException('Cannot transfer to the same address.');
    }

    const toWallet = await this.prisma.wallet.findUnique({
      where: { address: dto.toAddress },
      select: { id: true },
    });

    const pendingTx = await this.prisma.transaction.create({
      data: {
        fromWalletId: fromWallet.id,
        toWalletId: toWallet?.id ?? null,
        amount: new Prisma.Decimal(dto.amount),
        currency: symbol,
        type: 'TRANSFER',
        status: 'PENDING',
        description: dto.description ?? null,
      },
    });

    this.logger.log(
      `Transfer initiated | tx=${pendingTx.id} | asset=${symbol} | ` +
        `from=${fromWallet.address} -> to=${dto.toAddress} | ${dto.amount} ${symbol}`,
    );

    try {
      const wdkResult = await this.wdk.transfer({
        fromAddress:   fromWallet.address,
        toAddress:     dto.toAddress,
        amount:        dto.amount,
        currency:      symbol,
        encryptedSeed: fromWallet.encryptedSeed,
        tokenMint:     asset.kind === 'spl' ? asset.mintAddress : undefined,
        tokenDecimals: asset.kind === 'spl' ? asset.decimals    : undefined,
      });

      const completedTx = await this.prisma.transaction.update({
        where: { id: pendingTx.id },
        data: {
          status: 'COMPLETED',
          txHash: wdkResult.txHash,
          wdkReference: wdkResult.txHash,
        },
      });

      this.logger.log(
        `Transfer completed | tx=${completedTx.id} | hash=${wdkResult.txHash}`,
      );

      await this.refreshBalance(fromWallet).catch((err: Error) =>
        this.logger.warn(
          `Balance refresh failed for fromWallet after transfer: ${err.message}`,
        ),
      );
      if (toWallet) {
        const toWalletFull = await this.prisma.wallet.findUnique({
          where: { id: toWallet.id },
        });
        if (toWalletFull) {
          await this.refreshBalance(toWalletFull).catch((err: Error) =>
            this.logger.warn(
              `Balance refresh failed for toWallet after transfer: ${err.message}`,
            ),
          );
        }
      }

      return completedTx;
    } catch (err) {
      await this.prisma.transaction
        .update({
          where: { id: pendingTx.id },
          data: { status: 'FAILED' },
        })
        .catch((updateErr: Error) =>
          this.logger.error(
            `Could not mark tx ${pendingTx.id} as FAILED: ${updateErr.message}`,
          ),
        );

      const message = (err as Error).message ?? 'Unknown error';
      this.logger.error(
        `Transfer failed | tx=${pendingTx.id} | ${message}`,
        (err as Error).stack,
      );

      throw new InternalServerErrorException(
        `Transfer failed: ${message}`,
      );
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async refreshBalance(wallet: Wallet): Promise<Wallet> {
    if (wallet.provider !== 'wdk-solana' || !wallet.address) {
      return wallet;
    }

    try {
      const { amount } = await this.wdk.getBalance(wallet.address);
      const onChainBalance = new Prisma.Decimal(amount);

      if (onChainBalance.equals(wallet.balance)) {
        return wallet;
      }

      return await this.prisma.wallet.update({
        where: { id: wallet.id },
        data: { balance: onChainBalance },
      });
    } catch (err) {
      this.logger.warn(
        `On-chain balance refresh failed for wallet ${wallet.id} ` +
          `(${wallet.address}): ${(err as Error).message}. ` +
          `Returning stored balance as fallback.`,
      );
      return wallet;
    }
  }

  private toPublic(wallet: Wallet): WalletPublic {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { encryptedSeed: _seed, ...pub } = wallet;
    return pub;
  }

  resolveAssetOrThrow(symbol: AssetSymbol) {
    try {
      return resolveAssetConfig(symbol);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  static readonly DEFAULT_ASSET = DEFAULT_ASSET;

  // ─── External-payment verification (Phase 4) ────────────────────────────────
  //
  // Pass-through to the WDK provider. PaymentsService uses this to verify a
  // transaction submitted by an external wallet BEFORE flipping the payment
  // to COMPLETED. Kept thin on purpose — all chain logic lives in the
  // provider so WalletService stays chain-agnostic.
  async verifyExternalTransfer(
    req: VerifyIncomingTransferRequest,
  ): Promise<VerifyIncomingTransferResult> {
    return this.wdk.verifyIncomingTransfer(req);
  }
}
