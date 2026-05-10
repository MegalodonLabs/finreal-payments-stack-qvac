/**
 * SdkQvacProvider
 * ──────────────────────────────────────────────────────────────────────────────
 * Real-runtime implementation of IQvacProvider that delegates to the official
 * @qvac/sdk (https://github.com/tetherto/qvac/tree/main/packages/sdk).
 *
 * Pipeline:
 *   1. On module init, load the GTE-Large FP16 embedding model locally via
 *      `loadModel({ modelSrc: GTE_LARGE_FP16, modelType: 'embeddings' })`.
 *      First run downloads ~670 MB of GGUF weights into the SDK's local cache
 *      (default: ~/.qvac/models/); subsequent runs are warm and load fast.
 *   2. On every analyzePaymentIntent call, fetch the same recent-payments
 *      window LocalQvacProvider uses, embed each candidate's serialized form
 *      AND the incoming intent, compute cosine similarity in pure code, pick
 *      the highest, and apply thresholds:
 *
 *          cosine >= 0.97   POSSIBLE_DUPLICATE
 *          cosine >= 0.85   REVIEW_RECOMMENDED
 *          else             NO_SIMILAR_PAYMENT
 *
 *   3. On module destroy, unload the model so the embedded RPC connection
 *      shuts down cleanly.
 *
 * ESM/CJS interop note:
 *   @qvac/sdk@0.10.x ships as ESM-only ("type": "module"). The NestJS project
 *   is compiled as CommonJS (tsconfig: "module": "commonjs"). A static
 *   `import { … } from '@qvac/sdk'` would be transpiled to `require()` and
 *   throw ERR_REQUIRE_ESM at runtime. We resolve the module via an indirect
 *   dynamic import wrapped in `new Function(...)` so TypeScript leaves the
 *   import() expression untouched in the emitted CJS.
 *
 * The choice of input serialization is intentionally simple: the model sees a
 * pipe-delimited bag of structured fields (currency, amount, reference,
 * description) so two payments that share most slots embed close together,
 * and the description carries semantic weight on top of exact matches.
 *
 * This provider is bound by QvacModule when QVAC_PROVIDER is unset (default)
 * or any value other than "local". Setting QVAC_PROVIDER=local falls back to
 * the deterministic LocalQvacProvider — useful for tests and offline dev.
 */

import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  IQvacProvider,
  QvacAnalyzeInput,
  QvacContextResult,
  QvacStatus,
} from './qvac.types';

// ── ESM dynamic import shim (see header note) ─────────────────────────────
// Using `new Function(...)` keeps the `import()` expression literal in the
// emitted CommonJS bundle, so Node treats it as a real ESM dynamic import.
// TypeScript's own `await import('@qvac/sdk')` would be downcompiled to
// `Promise.resolve(require('@qvac/sdk'))` under module: commonjs, which
// crashes with ERR_REQUIRE_ESM when the target is ESM-only.
const dynamicImport = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<QvacSdkModule>;

// Loose shape of the bits of @qvac/sdk we touch. We deliberately do not
// `import type` from the SDK to keep this file resilient if the SDK shifts
// minor versions; the dynamic import is checked at runtime via the
// `unwrapVector` helper anyway.
interface QvacSdkModule {
  loadModel: (options: {
    modelSrc:    unknown;
    modelType?:  string;
    onProgress?: (p: { percentage?: number; downloaded?: number; total?: number }) => void;
    modelConfig?: Record<string, unknown>;
  }) => Promise<string>;
  unloadModel: (params: { modelId: string; clearStorage?: boolean }) => Promise<void>;
  embed:       (params: { modelId: string; text: string }) => Promise<unknown>;
  GTE_LARGE_FP16: unknown;
}

@Injectable()
export class SdkQvacProvider
  implements IQvacProvider, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(SdkQvacProvider.name);

  // Mirror LocalQvacProvider's window so the candidate set is identical and
  // operators can compare the two providers head-to-head with the same data.
  private readonly RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
  private readonly RECENT_LIMIT     = 100;

  // Cosine similarity thresholds. GTE-Large produces L2-normalized vectors,
  // so cosine in practice falls in [-1, 1] but tracks ~[0, 1] for natural
  // language. 0.97 is "essentially the same intent"; 0.85 is "worth a look".
  private readonly DUPLICATE_THRESHOLD = 0.97;
  private readonly REVIEW_THRESHOLD    = 0.85;

  private sdk:     QvacSdkModule | null = null;
  private modelId: string        | null = null;

  constructor(private readonly prisma: PrismaService) {}

  // ── Lifecycle ────────────────────────────────────────────────────────────

  async onModuleInit(): Promise<void> {
    this.logger.log(
      'Loading QVAC GTE-Large embedding model ' +
      '(first run downloads ~670MB into the QVAC model cache)',
    );

    try {
      this.sdk = await dynamicImport('@qvac/sdk');
    } catch (err) {
      const msg = (err as Error).message ?? String(err);
      this.logger.error(
        `Failed to import @qvac/sdk: ${msg}. ` +
        'Confirm the package is installed (npm install @qvac/sdk) and that ' +
        'Node can resolve ESM. Set QVAC_PROVIDER=local to fall back.',
      );
      throw err;
    }

    try {
      this.modelId = await this.sdk.loadModel({
        modelSrc:  this.sdk.GTE_LARGE_FP16,
        modelType: 'embeddings',
        onProgress: (p) => {
          if (p && typeof p.percentage === 'number') {
            this.logger.log(`QVAC model loading: ${p.percentage.toFixed(1)}%`);
          }
        },
      });
    } catch (err) {
      this.logger.error(
        `loadModel(GTE_LARGE_FP16) failed: ${(err as Error).message}`,
      );
      throw err;
    }

    this.logger.log(`QVAC model ready: ${this.modelId}`);
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.sdk || !this.modelId) return;
    this.logger.log(`Unloading QVAC model ${this.modelId}`);
    try {
      await this.sdk.unloadModel({
        modelId:      this.modelId,
        clearStorage: false,
      });
      this.logger.log('QVAC model unloaded');
    } catch (err) {
      // Don't block shutdown on a stale RPC. Log and move on.
      this.logger.warn(
        `unloadModel failed (continuing shutdown): ${(err as Error).message}`,
      );
    } finally {
      this.modelId = null;
      this.sdk     = null;
    }
  }

  // ── IQvacProvider ────────────────────────────────────────────────────────

  async analyzePaymentIntent(
    input: QvacAnalyzeInput,
  ): Promise<QvacContextResult> {
    if (!this.sdk || !this.modelId) {
      // Module not yet initialized, or already destroyed. Fail open so the
      // payment flow keeps working — QVAC is advisory, not gating.
      return {
        status: 'NO_SIMILAR_PAYMENT',
        score:  0,
        reason: 'QVAC SDK model not initialized.',
      };
    }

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

    // Embed the incoming intent.
    const queryVec = this.unwrapVector(
      await this.sdk.embed({
        modelId: this.modelId,
        text:    this.serializeInput(input),
      }),
    );

    if (queryVec.length === 0) {
      this.logger.warn('Empty embedding for input intent — skipping analysis.');
      return {
        status: 'NO_SIMILAR_PAYMENT',
        score:  0,
        reason: 'Embedding for input intent was empty.',
      };
    }

    // Embed every candidate. Sequential — keeps the embed RPC queue calm and
    // avoids burst memory pressure on the local llama.cpp worker. With the
    // RECENT_LIMIT of 100 this is bounded.
    let best: {
      id:           string;
      sim:          number;
      currency:     string;
      reference:    string | null;
    } | null = null;

    for (const cand of candidates) {
      const candVec = this.unwrapVector(
        await this.sdk.embed({
          modelId: this.modelId,
          text:    this.serializeCandidate(cand),
        }),
      );
      if (candVec.length === 0) continue;

      const sim = this.cosine(queryVec, candVec);
      if (!best || sim > best.sim) {
        best = {
          id:        cand.id,
          sim,
          currency:  cand.currency,
          reference: cand.reference,
        };
      }
    }

    if (!best) {
      return {
        status: 'NO_SIMILAR_PAYMENT',
        score:  0,
        reason: 'No candidate produced a usable embedding.',
      };
    }

    let status: QvacStatus;
    if (best.sim >= this.DUPLICATE_THRESHOLD) {
      status = 'POSSIBLE_DUPLICATE';
    } else if (best.sim >= this.REVIEW_THRESHOLD) {
      status = 'REVIEW_RECOMMENDED';
    } else {
      status = 'NO_SIMILAR_PAYMENT';
    }

    // Cross-asset safeguard, mirroring LocalQvacProvider's intent. Even if
    // the embedding is suspiciously close, refuse to call it a duplicate
    // when assets differ unless an identical operator-supplied reference is
    // present (references are explicit idempotency keys).
    const crossCurrency = input.currency !== best.currency;
    const sharedRef =
      !!input.reference &&
      !!best.reference &&
      input.reference === best.reference;
    let demotedReason = '';
    if (status === 'POSSIBLE_DUPLICATE' && crossCurrency && !sharedRef) {
      status = 'REVIEW_RECOMMENDED';
      demotedReason =
        ` (asset mismatch ${input.currency} vs ${best.currency}: ` +
        'demoted from POSSIBLE_DUPLICATE)';
    }

    const result: QvacContextResult = {
      status,
      // Score is exposed as cosine in [0, 1] rounded to 4 decimals so the
      // operator UI can compare runs without seeing floating-point jitter.
      score: Math.round(best.sim * 10000) / 10000,
      reason:
        `GTE-Large cosine similarity ${best.sim.toFixed(4)} ` +
        `against payment ${best.id}${demotedReason}.`,
      matchedPaymentId:
        status === 'NO_SIMILAR_PAYMENT' ? undefined : best.id,
    };

    this.logger.log(
      `QVAC SDK analysis | merchant=${input.merchantWalletId} ` +
      `| status=${status} | sim=${best.sim.toFixed(4)} | match=${best.id} ` +
      `| crossCurrency=${crossCurrency}`,
    );

    return result;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Serialize a payment intent into a single text blob the embedding model
   * can consume. Field tags ("currency=", "amount=", …) help the model
   * disambiguate "10 BREAL for coffee" from "coffee for 10 BREAL"; using
   * structured tags keeps the embedding stable under reordering.
   */
  private serializeInput(input: QvacAnalyzeInput): string {
    return [
      `currency=${input.currency}`,
      `amount=${input.amount}`,
      `reference=${input.reference ?? ''}`,
      `description=${input.description ?? ''}`,
    ].join(' | ');
  }

  private serializeCandidate(c: {
    currency:    string;
    amount:      { toString(): string };
    reference:   string | null;
    description: string | null;
  }): string {
    return [
      `currency=${c.currency}`,
      `amount=${c.amount.toString()}`,
      `reference=${c.reference ?? ''}`,
      `description=${c.description ?? ''}`,
    ].join(' | ');
  }

  /**
   * Defensive unwrap of `embed()` result. SDK 0.10.x returns
   * `{ embedding: number[] }` for single-text input, but minor versions have
   * shifted between `embedding` / `embeddings` / `vector` historically and
   * batch results are `number[][]`. Take the first row when batched.
   */
  private unwrapVector(result: unknown): number[] {
    const r = result as Record<string, unknown> | unknown[] | null | undefined;
    if (!r) return [];

    let v: unknown =
      (r as Record<string, unknown>).embedding ??
      (r as Record<string, unknown>).embeddings ??
      (r as Record<string, unknown>).vector ??
      result;

    if (Array.isArray(v) && v.length > 0 && Array.isArray(v[0])) {
      v = v[0];
    }
    return Array.isArray(v) ? (v as number[]) : [];
  }

  /**
   * Cosine similarity. Returns 0 on degenerate inputs so callers never get
   * a NaN propagating into the threshold decision.
   */
  private cosine(a: number[], b: number[]): number {
    if (!a.length || !b.length || a.length !== b.length) return 0;

    let dot = 0;
    let na  = 0;
    let nb  = 0;
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      const bi = b[i];
      dot += ai * bi;
      na  += ai * ai;
      nb  += bi * bi;
    }

    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
  }
}
