import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  ParseUUIDPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Transaction } from '@prisma/client';
import { WalletService, WalletPublic } from './wallet.service';
import { CreateWalletDto } from './dto/create-wallet.dto';
import { TransferWalletDto } from './dto/transfer-wallet.dto';

@Controller('wallet')
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  /**
   * POST /api/v1/wallet/create
   *
   * Creates a new wallet for the specified user.
   * Body: { userId: string, currency?: string }
   */
  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() dto: CreateWalletDto): Promise<WalletPublic> {
    return this.walletService.create(dto);
  }

  /**
   * POST /api/v1/wallet/transfer
   *
   * Transfers native SOL from a wallet in our system to any Solana address.
   *
   * Body:
   *   {
   *     fromWalletId: string   // internal wallet UUID
   *     toAddress:   string   // destination Solana base58 address
   *     amount:      string   // SOL amount, e.g. "0.001"
   *     description?: string
   *   }
   *
   * Returns the Transaction record (COMPLETED or FAILED).
   * encryptedSeed is fetched server-side and never included in request or response.
   */
  @Post('transfer')
  @HttpCode(HttpStatus.CREATED)
  async transfer(@Body() dto: TransferWalletDto): Promise<Transaction> {
    return this.walletService.transfer(dto);
  }

  /**
   * GET /api/v1/wallet/:userId
   *
   * Returns all wallets for the user with refreshed on-chain balances.
   * encryptedSeed is never included in the response.
   */
  @Get(':userId')
  @HttpCode(HttpStatus.OK)
  async findByUserId(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ): Promise<WalletPublic[]> {
    return this.walletService.findByUserId(userId);
  }
}
