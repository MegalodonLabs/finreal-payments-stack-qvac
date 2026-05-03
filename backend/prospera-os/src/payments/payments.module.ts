import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { WalletModule } from '../wallet/wallet.module';

/**
 * PaymentsModule
 *
 * Imports WalletModule to gain access to WalletService.transfer(),
 * which handles signing, broadcasting, and persisting on-chain transactions.
 *
 * WalletModule already exports WalletService — no circular dependency.
 *
 * To add in the future:
 *   - ScheduleModule for automatic PENDING → EXPIRED jobs
 *   - NotificationsModule for webhooks / push on status change
 */
@Module({
  imports: [WalletModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
