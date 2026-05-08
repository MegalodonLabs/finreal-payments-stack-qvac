/**
 * LocalQvacProvider
 * ──────────────────────────────────────────────────────────────────────────────
 * First-pass deterministic implementation of IQvacProvider. Compares an
 * incoming payment intent against the merchant's recent payment history using
 * a small set of explainable signals. No external service is contacted.
 *
 * Signal weights (sum into a 0..N integer score):
 *
 *   identical reference          +50  very strong: same external order id
 *   identical amount             +25  strong
 *   amount within 1%             +20  strong
 *   same currency                +10  medium
 *   description Jaccard >= 0.5   +0..15 (proportional)
 *   created within 10 minutes    +10  medium
 *   created within 1 hour        +5   weak
 *   same merchant (precondition) +10  baseline; all candidates share merchant
 *
 * Decision boundaries:
 *
 *   score >= 70   POSSIBLE_DUPLICATE
 *   score >= 40   REVIEW_RECOMMENDED
 *   else          NO_SIMILAR_PAYMENT
 *
 * Cross-asset safeguard:
 *   When the matched payment uses a different asset (e.g. the operator
 *   re-entered the same numeric amount in BREAL after just creating it in
 *   SOL), POSSIBLE_DUPLICATE is demoted to REVIEW_RECOMMENDED unless an
 *   identical operator-supplied `reference` is present. The reason string
 *   always names the asset mismatch explicitly so the operator can tell
 *   apart "duplicate" from "same number, different asset".
 *
 * Time window: the provider only considers payments created in the last
 * RECENT_WINDOW_MS (24 hours), capped at RECENT_LIMIT (100) candidates by
 * recency. This keeps the analysis O(N) per request with N small.
 *
 * Limitations (intentionally simple, by design):
 *   - No ML / no embeddings on this path.
 *   - Description similarity is bag-of-words Jaccard, not semantic.
 *   - The 24h / 1% thresholds are tuned for demo realism, not production.
 *   - Cross-merchant duplicates are out of scope (filtered out at SQL level).
 *
 * A QVAC SDK provider can replace this class without changing any caller.
 */

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  IQvacProvider,
  QvacAnalyzeInput,
  QvacContextResult,
  QvacStatus,
} from './qvac.types';

@Injectable()
export class LocalQvacProvider implements IQvacProvider {
  private readonly logger = new Logger(LocalQvacProvider.name);

  // Tuned for demo behaviour. Raise the window or candidate cap for noisier
  // production data; lower the thresholds for stricter early warning.
  private readonly RECENT_WINDOW_MS    = 24 * 60 * 60 * 1000;
  private readonly RECENT_LIMIT        = 100;
  private readonly DUPLICATE_THRESHOLD = 70;
  private readonly REVIEW_THRESHOLD    = 40;

  constructor(private readonly prisma: PrismaService) {}

  async analyzePaymentIntent(input: QvacAnalyzeInput): Promise<QvacContextResult> {
    const since = new Date(Date.now() - this.RECENT_WINDOW_MS);

    const candidates = await this.prisma.payment.findMany({
      where: {
        merchantWalletId: input.merchantWalletId,
        createdAt: { gte: since },
        ...(input.paymentId ? { id: { not: input.paymentId } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: this.RECENT_LIMIT,
      select: {
        id:          true,
        createdAt:   true,
        currency:    true,
        amount:      true,
        reference:   true,
        description: true,
      },
    });

    if (candidates.length === 0) {
      return {
        status: 'NO_SIMILAR_PAYMENT',
        score:  0,
        reason: 'No recent payments for this merchant.',
      };
    }

    // Score every candidate and keep the highest. Ties are broken by recency
    // (the SQL ordering already returns most-recent-first).
    let best: {
      score:                 number;
      reasons:               string[];
      id:                    string;
      crossCurrency:         boolean;
      hasIdenticalReference: boolean;
    } | null = null;

    for (const cand of candidates) {
      const pair = this.scorePair(input, cand);
      if (!best || pair.score > best.score) {
        best = {
          score:                 pair.score,
          reasons:               pair.reasons,
          id:                    cand.id,
          crossCurrency:         pair.crossCurrency,
          hasIdenticalReference: pair.hasIdenticalReference,
        };
      }
    }

    if (!best || best.score < this.REVIEW_THRESHOLD) {
      return {
        status: 'NO_SIMILAR_PAYMENT',
        score:  best?.score ?? 0,
        reason: best
          ? `Best recent match scored ${best.score}, below review threshold (${this.REVIEW_THRESHOLD}).`
          : 'No closely related recent payment found.',
      };
    }

    // Initial classification from raw score.
    let status: QvacStatus =
      best.score >= this.DUPLICATE_THRESHOLD
        ? 'POSSIBLE_DUPLICATE'
        : 'REVIEW_RECOMMENDED';

    // Cross-asset safeguard: a real duplicate would move the same asset.
    // When currencies differ, refuse to call it POSSIBLE_DUPLICATE unless a
    // very strong intent signal is present. The only such signal in the
    // current local provider is an identical operator-supplied `reference`,
    // since references are explicit idempotency keys. Anything else (same
    // amount, recent timing, similar description) gets demoted to
    // REVIEW_RECOMMENDED so an operator decides.
    if (
      status === 'POSSIBLE_DUPLICATE' &&
      best.crossCurrency &&
      !best.hasIdenticalReference
    ) {
      status = 'REVIEW_RECOMMENDED';
      best.reasons.push(
        'asset mismatch prevents duplicate classification (review only)',
      );
    }

    const result: QvacContextResult = {
      status,
      score:            best.score,
      reason:           best.reasons.join('; '),
      matchedPaymentId: best.id,
    };

    this.logger.log(
      `QVAC analysis | merchant=${input.merchantWalletId} | status=${status} ` +
      `| score=${best.score} | match=${best.id} | crossCurrency=${best.crossCurrency}`,
    );

    return result;
  }

  // ── Pairwise scoring ───────────────────────────────────────────────────────

  private scorePair(
    input: QvacAnalyzeInput,
    cand: {
      id:          string;
      createdAt:   Date;
      currency:    string;
      amount:      { toString(): string };
      reference:   string | null;
      description: string | null;
    },
  ): {
    score:                 number;
    reasons:               string[];
    crossCurrency:         boolean;
    hasIdenticalReference: boolean;
  } {
    const reasons: string[] = [];
    let score = 0;

    const crossCurrency = input.currency !== cand.currency;
    let hasIdenticalReference = false;

    // Same merchant (filtered by SQL, but we still account for it explicitly
    // so the score number is interpretable on its own).
    score += 10;
    reasons.push('same merchant');

    if (input.reference && cand.reference && input.reference === cand.reference) {
      score += 50;
      reasons.push(`identical reference "${input.reference}"`);
      hasIdenticalReference = true;
    }

    if (!crossCurrency) {
      score += 10;
      reasons.push(`same asset (${input.currency})`);
    }

    const amountInput = parseFloat(input.amount);
    const amountCand  = parseFloat(cand.amount.toString());
    let amountMatched = false;
    if (Number.isFinite(amountInput) && Number.isFinite(amountCand) && amountCand > 0) {
      if (amountInput === amountCand) {
        score += 25;
        amountMatched = true;
        // Make the cross-asset case explicit so an operator reading the
        // reason understands this is NOT a same-asset duplicate. Common
        // failure mode: someone copies a charge and switches the asset
        // dropdown by mistake.
        reasons.push(
          crossCurrency
            ? `same numeric amount (${input.amount}) but different asset ` +
              `(${input.currency} vs ${cand.currency})`
            : `identical amount (${input.amount})`,
        );
      } else {
        const rel = Math.abs(amountInput - amountCand) / amountCand;
        if (rel <= 0.01) {
          score += 20;
          amountMatched = true;
          reasons.push(
            crossCurrency
              ? `amount within 1% but different asset ` +
                `(${input.currency} vs ${cand.currency})`
              : 'amount within 1%',
          );
        }
      }
    }

    // If currencies differ but no amount overlap caused a cross-asset reason
    // above, still surface the asset mismatch so the explanation never
    // hides it from the operator.
    if (crossCurrency && !amountMatched) {
      reasons.push(`different asset (${input.currency} vs ${cand.currency})`);
    }

    const descSim = this.jaccard(
      this.tokenize(input.description ?? null),
      this.tokenize(cand.description),
    );
    if (descSim >= 0.5) {
      const points = Math.round(descSim * 15);
      score += points;
      reasons.push(`similar description (${(descSim * 100).toFixed(0)}%)`);
    }

    const ageMs = Date.now() - cand.createdAt.getTime();
    if (ageMs <= 10 * 60 * 1000) {
      score += 10;
      reasons.push('created within 10 minutes');
    } else if (ageMs <= 60 * 60 * 1000) {
      score += 5;
      reasons.push('created within 1 hour');
    }

    return { score, reasons, crossCurrency, hasIdenticalReference };
  }

  // ── Text helpers ──────────────────────────────────────────────────────────
  //
  // Tiny bag-of-words tokenizer + Jaccard similarity. Local, deterministic,
  // case-insensitive, drops short tokens. Adequate for a coarse "do these
  // descriptions look related" signal; not meant to compete with semantic
  // embeddings.

  private tokenize(s: string | null): Set<string> {
    if (!s) return new Set();
    return new Set(
      s.toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(t => t.length >= 2),
    );
  }

  private jaccard(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 && b.size === 0) return 0;
    let inter = 0;
    for (const t of a) if (b.has(t)) inter++;
    const union = a.size + b.size - inter;
    return union === 0 ? 0 : inter / union;
  }
}
