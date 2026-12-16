/**
 * FallbackEmbeddingService must not wait on a process for an embedding.
 *
 * #4410: it ran `npx agentic-flow@alpha embeddings generate <text>` through execFileSync,
 * blocking the event loop for up to 10 s per embedding. The async execFile that replaced it
 * still cost up to 10 s per uncached text, and the command never produced an embedding:
 * agentic-flow has no `embeddings generate`, and 3.0.0-alpha.2 (what `@alpha` resolves to)
 * prints its CLI help and exits 0, so every call ended in the hash anyway. Windows refuses
 * npx.cmd without a shell, so only Linux and macOS paid. The service now hashes in the process.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawned, mockChildProcess } = vi.hoisted(() => {
  const spawned: string[] = [];
  const mockChildProcess = async (importOriginal: () => Promise<Record<string, unknown>>) => {
    const actual = await importOriginal();
    const refuse = (name: string) => (file: string, ...rest: unknown[]) => {
      spawned.push(`${name} ${file}`);
      const callback = rest[rest.length - 1];
      if (typeof callback === 'function') return callback(new Error('no subprocess in this test'), '', '');
      throw new Error('no subprocess in this test');
    };
    const stubs = Object.fromEntries(
      ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'].map((name) => [name, refuse(name)]),
    );
    return { ...actual, ...stubs, default: { ...actual, ...stubs } };
  };
  return { spawned, mockChildProcess };
});

vi.mock('child_process', mockChildProcess);
vi.mock('node:child_process', mockChildProcess);

import { FallbackEmbeddingService } from '../reasoningbank/index.js';

afterEach(() => {
  spawned.length = 0;
});

describe('FallbackEmbeddingService hashes in the process (#4410)', () => {
  it('starts no process and returns a normalized vector of the configured size', async () => {
    const embedding = await new FallbackEmbeddingService(16).embed('retry the flaky step');

    expect(spawned).toEqual([]);
    expect(embedding).toHaveLength(16);
    expect(Math.hypot(...embedding)).toBeCloseTo(1, 5);
  });

  it('gives a text the same vector in every instance, and another text a different one', async () => {
    const first = await new FallbackEmbeddingService(16).embed('retry the flaky step');
    const again = await new FallbackEmbeddingService(16).embed('retry the flaky step');
    const other = await new FallbackEmbeddingService(16).embed('validate input at the boundary');

    expect(spawned).toEqual([]);
    expect(Array.from(again)).toEqual(Array.from(first));
    expect(Array.from(other)).not.toEqual(Array.from(first));
  });
});
