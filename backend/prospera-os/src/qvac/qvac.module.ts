import { Module } from '@nestjs/common';
import { QvacService } from './qvac.service';
import { LocalQvacProvider } from './local.qvac.provider';
import { QVAC_PROVIDER_TOKEN } from './qvac.types';

/**
 * QvacModule
 * ──────────────────────────────────────────────────────────────────────────────
 * Wires the QVAC contextual layer into the application.
 *
 * QVAC by Tether (https://docs.qvac.tether.io/) is a local-first AI SDK and
 * ecosystem for private, on-device, peer-to-peer AI. The first concrete
 * provider here is LocalQvacProvider, which uses deterministic local
 * similarity logic over the recent payment history. It does not call any
 * remote service.
 *
 * To plug in the actual @qvac/sdk runtime later, write a new provider class
 * (e.g. SdkQvacProvider) that implements IQvacProvider and bind it under
 * QVAC_PROVIDER_TOKEN below. No other file needs to change.
 */
@Module({
  providers: [
    {
      provide: QVAC_PROVIDER_TOKEN,
      useClass: LocalQvacProvider,
    },
    QvacService,
  ],
  exports: [QvacService],
})
export class QvacModule {}
