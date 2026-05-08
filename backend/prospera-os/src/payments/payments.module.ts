import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { WalletModule } from '../wallet/wallet.module';
import { QvacModule } from '../qvac/qvac.module';

/**
 * PaymentsModule
 *
 * Imports WalletModule to gain access to WalletService.transfer(), which
 * handles signing, broadcasting, and persisting on-chain transactions.
 *
 * Imports QvacModule so PaymentsService can call QvacService to attach a
 * local contextual signal to each newly created payment.
 *
 * To add in the future:
 *   - ScheduleModule for automatic PENDING -> EXPIRED jobs
 *   - NotificationsModule for webhooks / push on status change
 */
@Module({
  imports: [WalletModule, QvacModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
