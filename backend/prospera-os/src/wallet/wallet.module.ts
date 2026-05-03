import { Module } from '@nestjs/common';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';
import {
  IWdkProvider,
  StubWdkProvider,
  WDK_PROVIDER_TOKEN,
} from './wdk/wdk.interface';
import { SolanaWdkProvider } from './wdk/solana-wdk.provider';

/**
 * Selects the WDK provider based on the WDK_PROVIDER environment variable.
 *
 * WDK_PROVIDER=stub   → StubWdkProvider  (default, no credentials needed)
 * WDK_PROVIDER=solana → SolanaWdkProvider (requires WALLET_ENCRYPTION_KEY + SOLANA_RPC_URL)
 *
 * Adding a new chain in the future (e.g. bitcoin):
 *   1. Create BitcoinWdkProvider implements IWdkProvider
 *   2. Add case 'bitcoin' below
 *   No other file needs to change.
 */
function buildWdkProvider(): IWdkProvider {
  const selected = (process.env.WDK_PROVIDER ?? 'stub').toLowerCase().trim();

  switch (selected) {
    case 'solana':
      return new SolanaWdkProvider();

    case 'stub':
    default:
      return new StubWdkProvider();
  }
}

@Module({
  controllers: [WalletController],
  providers: [
    {
      provide: WDK_PROVIDER_TOKEN,
      useFactory: buildWdkProvider,
    },
    WalletService,
  ],
  exports: [WalletService],
})
export class WalletModule {}
