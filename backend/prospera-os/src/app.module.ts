import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { WalletModule } from './wallet/wallet.module';
import { PaymentsModule } from './payments/payments.module';
import { QvacModule } from './qvac/qvac.module';

@Module({
  imports: [
    PrismaModule,
    HealthModule,
    AuthModule,
    WalletModule,
    QvacModule,
    PaymentsModule,
  ],
})
export class AppModule {}
