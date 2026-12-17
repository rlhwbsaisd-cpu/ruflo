// Cross-encoder reranker — graceful-degradation tests (ADR-080).
//
// We don't run the actual cross-encoder here (network + 30MB model download
// would make the test suite flaky). Instead we verify the fallback contract:
// when the model can't be loaded the API must still return a well-shaped
// answer (input order preserved, score=0) so callers never break.
//
// Where @xenova/transformers is installed (the root install CI tests from),
// a bad model name alone did not keep these tests offline: each load still
// asked the Hugging Face hub, and 'handles empty doc list' loads the default
// model, a 23 MB download that took 2.7 s to over 5 s on a fresh install and
// timed the test out. So the loader is replaced by one that fails the way an
// offline machine without a model cache does. Where the package is not
// installed (the CLI does not declare it; the v3 workspace install lacks it)
// the mock does not apply, and the import fails locally instead: offline too.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { fromPretrained, LOAD_ERROR } = vi.hoisted(() => {
  const LOAD_ERROR = 'fetch failed (offline stand-in for the Hugging Face hub)';
  return {
    LOAD_ERROR,
    fromPretrained: vi.fn(async (_name: string, _options?: unknown) => {
      throw new Error(LOAD_ERROR);
    }),
  };
});

vi.mock('@xenova/transformers', () => ({
  AutoTokenizer: { from_pretrained: fromPretrained },
  AutoModelForSequenceClassification: { from_pretrained: fromPretrained },
}));

import {
  crossEncoderRerank,
  getCrossEncoder,
  getCrossEncoderStatus,
  resetCrossEncoder,
} from '../src/memory/cross-encoder-rerank.js';

// getCrossEncoder's error when '@xenova/transformers' cannot be imported.
const PACKAGE_MISSING = '@xenova/transformers missing AutoTokenizer / AutoModelForSequenceClassification';

describe('crossEncoderRerank — graceful degradation contract', () => {
  beforeEach(() => {
    resetCrossEncoder();
    fromPretrained.mockClear();
  });

  it('returns input order with score=0 when model name is invalid', async () => {
    // The stand-in loader fails for any name, as an offline machine would.
    const ce = await getCrossEncoder('does-not-exist/no-such-model-anywhere');
    expect(ce).toBeNull();

    // Even though the model failed, rerank() must still return a usable
    // ranking — caller falls back to hybrid order.
    const out = await crossEncoderRerank('query', ['doc1', 'doc2', 'doc3']);
    expect(out).toHaveLength(3);
    expect(out.map((r) => r.index)).toEqual([0, 1, 2]);
    expect(out.every((r) => r.score === 0)).toBe(true);
  });

  it('respects topK when degraded', async () => {
    resetCrossEncoder();
    // Trigger a failure first
    await getCrossEncoder('does-not-exist/no-such-model-anywhere');
    const out = await crossEncoderRerank('query', ['a', 'b', 'c', 'd', 'e'], 2);
    expect(out).toHaveLength(2);
  });

  it('handles empty doc list', async () => {
    const out = await crossEncoderRerank('query', []);
    expect(out).toEqual([]);
  });

  it('getCrossEncoderStatus reports loaded=false after failed load', async () => {
    resetCrossEncoder();
    await getCrossEncoder('does-not-exist/no-such-model-anywhere');
    const status = getCrossEncoderStatus();
    expect(status.attempted).toBe(true);
    expect(status.loaded).toBe(false);
    // Status reports why loading failed, and it must be one of the two offline
    // failures: the stand-in loader's, or the package not being installed.
    // Any other reason means a real download was attempted.
    expect([LOAD_ERROR, PACKAGE_MISSING]).toContain(status.error);
  });

  it('does not retry after a failure (one-shot load policy)', async () => {
    resetCrossEncoder();
    const first = await getCrossEncoder('does-not-exist/no-such-model-anywhere');
    expect(first).toBeNull();
    const loadsAfterFirst = fromPretrained.mock.calls.length;
    // Subsequent call should NOT re-attempt — returns null immediately.
    const tStart = Date.now();
    const second = await getCrossEncoder('any-other-name');
    const elapsed = Date.now() - tStart;
    expect(second).toBeNull();
    expect(fromPretrained.mock.calls.length).toBe(loadsAfterFirst); // no second load
    expect(elapsed).toBeLessThan(50); // No retry; instant return.
  });
});
