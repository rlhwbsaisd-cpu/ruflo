/**
 * ReasoningBank switched to RealEmbeddingService whenever @claude-flow/embeddings imported, and
 * kept the hash fallback only if RealEmbeddingService.initialize() threw. It never threw: the
 * transformers provider loads its pipeline on the first embed. With the package installed but no
 * transformers package (or no model), every embed threw, so storePattern and searchPatterns
 * failed. A real service whose vectors do not fit the bank's dimensions broke the HNSW index the
 * same way.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const real = vi.hoisted(() => ({
  calls: 0,
  embed: async (_text: string): Promise<{ embedding: Float32Array }> => {
    throw new Error('set by each test');
  },
}));

vi.mock('@claude-flow/embeddings', () => ({
  createEmbeddingService: () => ({
    embed: (text: string) => {
      real.calls++;
      return real.embed(text);
    },
  }),
}));

import { ReasoningBank } from '../reasoningbank/index.js';

const DIMENSIONS = 384;
const dirs: string[] = [];

function newBank(): ReasoningBank {
  const dir = mkdtempSync(join(tmpdir(), 'rb-real-embeddings-'));
  dirs.push(dir);
  return new ReasoningBank({ dimensions: DIMENSIONS, dbPath: join(dir, 'memory.db') });
}

afterEach(() => {
  real.calls = 0;
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ReasoningBank and the real embedding service', () => {
  it('uses the real service when it embeds', async () => {
    real.embed = async () => ({ embedding: new Float32Array(DIMENSIONS).fill(1 / Math.sqrt(DIMENSIONS)) });
    const bank = newBank();
    await bank.initialize();

    await bank.storePattern('Validate input at the API boundary', 'security');

    // Also shows that the mocked module is the one ReasoningBank loaded.
    expect(real.calls).toBeGreaterThan(0);
  });

  it('stores and searches on hash embeddings when the real service cannot load', async () => {
    real.embed = async () => {
      throw new Error('No transformers package available');
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bank = newBank();
    await bank.initialize();

    await expect(bank.storePattern('Validate input at the API boundary', 'security')).resolves.toMatchObject({
      action: 'created',
    });
    const found = await bank.searchPatterns('Validate input at the API boundary', 3);

    expect(found[0]?.pattern.strategy).toBe('Validate input at the API boundary');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Real embeddings unavailable'));
  });

  it('keeps hash embeddings when the real vectors do not fit the bank', async () => {
    real.embed = async () => ({ embedding: new Float32Array(8).fill(0.5) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bank = newBank();
    await bank.initialize();

    await bank.storePattern('Validate input at the API boundary', 'security');
    const found = await bank.searchPatterns('Validate input at the API boundary', 3);

    expect(found[0]?.pattern.embedding).toHaveLength(DIMENSIONS);
  });
});
