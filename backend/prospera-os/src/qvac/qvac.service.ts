import { Injectable, Inject } from '@nestjs/common';
import {
  IQvacProvider,
  QVAC_PROVIDER_TOKEN,
  QvacAnalyzeInput,
  QvacContextResult,
} from './qvac.types';

/**
 * QvacService
 * ──────────────────────────────────────────────────────────────────────────────
 * Thin wrapper around the active IQvacProvider. Other modules (PaymentsModule)
 * depend on this service rather than the concrete provider so swapping in the
 * real @qvac/sdk later does not ripple through the codebase.
 */
@Injectable()
export class QvacService {
  constructor(
    @Inject(QVAC_PROVIDER_TOKEN) private readonly provider: IQvacProvider,
  ) {}

  analyzePaymentIntent(input: QvacAnalyzeInput): Promise<QvacContextResult> {
    return this.provider.analyzePaymentIntent(input);
  }
}
