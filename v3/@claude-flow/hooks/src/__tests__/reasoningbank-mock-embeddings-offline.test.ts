/**
 * ReasoningBank({ useMockEmbeddings: true }) ran FallbackEmbeddingService's `npx agentic-flow@alpha`
 * subprocess per uncached text, up to 10 s each plus a registry fetch. Windows refuses to spawn
 * npx.cmd without a shell, so there the suites took about a second; on Linux guidance-provider and
 * reasoningbank took 3 to 5 minutes and timed out in CI. A bank on mock embeddings starts no
 * process; fallback-embedding-async-4410 covers the service on its own.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ files: [] as string[] }));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const execFile = (file: string, ...rest: unknown[]) => {
    spawned.files.push(file);
    const callback = rest[rest.length - 1];
    if (typeof callback === 'function') callback(new Error('no subprocess in this test'), '', '');
  };
  return { ...actual, default: { ...actual, execFile }, execFile };
});

import { ReasoningBank } from '../reasoningbank/index.js';

const dirs: string[] = [];

afterEach(() => {
  spawned.files.length = 0;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('mock embeddings never start a subprocess', () => {
  it('a ReasoningBank with useMockEmbeddings stores and searches without one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rb-mock-embeddings-'));
    dirs.push(dir);
    const bank = new ReasoningBank({ useMockEmbeddings: true, dimensions: 384, dbPath: join(dir, 'memory.db') });
    await bank.initialize();

    await bank.storePattern('Validate input at the API boundary', 'security');
    await bank.searchPatterns('input validation', 3);

    expect(spawned.files).toEqual([]);
  });
});
