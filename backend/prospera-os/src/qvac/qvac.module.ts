import { Module } from '@nestjs/common';
import { QvacService } from './qvac.service';
import { LocalQvacProvider } from './local.qvac.provider';
import { SdkQvacProvider } from './sdk.qvac.provider';
import { QVAC_PROVIDER_TOKEN } from './qvac.types';

/**
 * QvacModule
 * ----------------------------------------------------------------------------
 * Wires the QVAC contextual layer into the application.
 *
 * Two providers are available:
 *
 *   SdkQvacProvider   (default) - delegates to the real @qvac/sdk runtime,
 *                                 loads the GTE-Large FP16 embedding model
 *                                 locally on boot, and uses cosine similarity
 *                                 over the embeddings of recent payments.
 *
 *   LocalQvacProvider           - deterministic Jaccard + rule-based scoring,
 *                                 no model load. Useful for tests, offline
 *                                 dev, or environments without ~670MB to
 *                                 spend on the embedding model cache.
 *
 * Selection is driven by the QVAC_PROVIDER environment variable:
 *
 *   QVAC_PROVIDER=local         -> LocalQvacProvider
 *   anything else (incl. unset) -> SdkQvacProvider  (default in this repo)
 *
 * Only the chosen class is bound under QVAC_PROVIDER_TOKEN, so the SDK model
 * is not loaded when the local provider is selected.
 *
 * LocalQvacProvider remains imported here so the symbol is in scope for the
 * conditional below; it is still a fully valid drop-in fallback.
 */
const ActiveQvacProvider =
  process.env.QVAC_PROVIDER === 'local' ? LocalQvacProvider : SdkQvacProvider;

@Module({
  providers: [
    {
      provide:  QVAC_PROVIDER_TOKEN,
      useClass: ActiveQvacProvider,
    },
    QvacService,
  ],
  exports: [QvacService],
})
export class QvacModule {}
