/**
 * RvfBackend — #4279 regression guard.
 *
 * The backend used to try `@ruvector/rvf` first and, had that ever succeeded,
 * skip `loadFromDisk()` and later overwrite `databasePath` with only the
 * entries written since startup. The native branch is gone; these tests pin
 * that a reopen always reloads the snapshot, even when an `@ruvector/rvf`
 * whose factories succeed is importable.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { RvfBackend } from './rvf-backend.js';
import { createDefaultEntry } from './types.js';

const rvfFactories = vi.hoisted(() => ({
  create: vi.fn(async () => ({ close: async () => {} })),
  open: vi.fn(async () => ({ close: async () => {} })),
}));

// Stand-in whose static factories and instance open() all succeed, so the
// old init would have taken the native branch.
vi.mock('@ruvector/rvf', () => {
  class MockRvfDb {
    static create = rvfFactories.create;
    static open = rvfFactories.open;
    async open(): Promise<void> {}
    async close(): Promise<void> {}
  }
  return { RvfDatabase: MockRvfDb };
});

// copyFile passes through to the real one unless a test makes it fail.
const copyFail = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    copyFile: vi.fn(async (...args: Parameters<typeof real.copyFile>) => {
      if (copyFail.on) throw new Error('copy refused');
      return real.copyFile(...args);
    }),
  };
});

const DIM = 8;

function vec(seed: number): Float32Array {
  const out = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) out[i] = Math.sin(seed * 7 + i);
  return out;
}

function entry(key: string, seed: number) {
  return { ...createDefaultEntry({ key, content: `content ${key}`, namespace: 'ns' }), embedding: vec(seed) };
}

describe('RvfBackend (#4279)', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-mem-rvf-4279-'));
    dbPath = path.join(dir, 'memory.rvf');
    rvfFactories.create.mockClear();
    rvfFactories.open.mockClear();
  });

  afterEach(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  function backend(): RvfBackend {
    return new RvfBackend({ databasePath: dbPath, dimensions: DIM, autoPersistInterval: 0 });
  }

  it('reloads existing entries on reopen and keeps them on the next persist', async () => {
    const first = backend();
    await first.initialize();
    await first.store(entry('a', 1));
    await first.store(entry('b', 2));
    await first.shutdown();

    const second = backend();
    await second.initialize();
    expect(await second.count()).toBe(2);
    expect((await second.getByKey('ns', 'a'))?.content).toBe('content a');

    await second.store(entry('c', 3));
    await second.shutdown();

    const raw = fs.readFileSync(dbPath);
    expect(raw.subarray(0, 4).toString('latin1')).toBe('RVF\0');

    const third = backend();
    await third.initialize();
    expect(await third.count()).toBe(3);
    const hits = await third.search(vec(2), { k: 1 });
    expect(hits[0]?.entry.key).toBe('b');
    await third.shutdown();
  });

  it('never opens a native @ruvector/rvf store', async () => {
    const b = backend();
    await b.initialize();
    await b.store(entry('a', 1));
    await b.shutdown();

    expect(rvfFactories.create).not.toHaveBeenCalled();
    expect(rvfFactories.open).not.toHaveBeenCalled();
  });

  it('reports a healthy index without recommending @ruvector/rvf', async () => {
    const b = backend();
    await b.initialize();
    const health = await b.healthCheck();
    expect(health.status).toBe('healthy');
    expect(health.components.index.status).toBe('healthy');
    expect(health.recommendations.join(' ')).not.toContain('@ruvector/rvf');
    await b.shutdown();
  });
});

// A file the backend could not read in full used to stop loading at the first
// bad entry, and the next persist rewrote the file from what had loaded: every
// entry after it, or the whole file when the header was unreadable, was gone.
describe('RvfBackend loading a damaged file', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-mem-rvf-damaged-'));
    dbPath = path.join(dir, 'memory.rvf');
    copyFail.on = false;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    copyFail.on = false;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  function backend(): RvfBackend {
    return new RvfBackend({ databasePath: dbPath, dimensions: DIM, autoPersistInterval: 0 });
  }

  function u32(n: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n, 0);
    return b;
  }

  function rvf(entryCount: number, bodies: Array<string | Buffer>): Buffer {
    const header = Buffer.from(JSON.stringify({
      magic: 'RVF\0', version: 1, dimensions: DIM, metric: 'cosine',
      quantization: 'fp32', entryCount, createdAt: 1, updatedAt: 1,
    }));
    const parts = [Buffer.from('RVF\0', 'latin1'), u32(header.length), header];
    for (const body of bodies) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      parts.push(u32(buf.length), buf);
    }
    return Buffer.concat(parts);
  }

  function stored(key: string, seed: number): string {
    return JSON.stringify({ ...entry(key, seed), embedding: Array.from(vec(seed)) });
  }

  function copies(): string[] {
    return fs.readdirSync(dir).filter((f) => f.startsWith('memory.rvf.corrupt-'));
  }

  async function keys(b: RvfBackend): Promise<string[]> {
    return (await b.query({ type: 'hybrid', namespace: 'ns', limit: 100 })).map((e) => e.key).sort();
  }

  it('loads every readable entry around a corrupt one', async () => {
    fs.writeFileSync(dbPath, rvf(3, [stored('a', 1), '{"id":', stored('c', 3)]));
    const b = backend();
    await b.initialize();
    expect(await keys(b)).toEqual(['a', 'c']);
    expect((await b.search(vec(3), { k: 1 }))[0]?.entry.key).toBe('c');
    await b.shutdown();
  });

  it('skips stored values that are not usable entries', async () => {
    fs.writeFileSync(dbPath, rvf(7, [
      stored('a', 1),
      'null',
      '[]',
      '"x"',
      '{"key":"k","namespace":"ns"}',
      '{"id":"e","key":"e","namespace":"ns","embedding":{"0":1}}',
      stored('c', 3),
    ]));
    const b = backend();
    await b.initialize();
    expect(await keys(b)).toEqual(['a', 'c']);
    await b.shutdown();
  });

  it('keeps a copy of the damaged file before its first rewrite', async () => {
    const original = rvf(3, [stored('a', 1), '{"id":', stored('c', 3)]);
    fs.writeFileSync(dbPath, original);
    const b = backend();
    await b.initialize();
    expect(copies()).toEqual([]);
    await b.store(entry('d', 4));
    await b.shutdown();

    expect(copies()).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, copies()[0])).equals(original)).toBe(true);

    const again = backend();
    await again.initialize();
    expect(await keys(again)).toEqual(['a', 'c', 'd']);
    await again.store(entry('e', 5));
    await again.shutdown();
    expect(copies()).toHaveLength(1);
  });

  it.each([
    ['an unreadable header', () => Buffer.concat([Buffer.from('RVF\0', 'latin1'), u32(5), Buffer.from('{"ent')])],
    ['a header length past the end', () => Buffer.concat([Buffer.from('RVF\0', 'latin1'), u32(9999), Buffer.from('{}')])],
    ['a file that is not RVF', () => Buffer.from('SQLite format 3\0 and some pages')],
    ['a file shorter than the preamble', () => Buffer.from('RVF')],
  ])('keeps a copy of %s', async (_label, make) => {
    const original = make();
    fs.writeFileSync(dbPath, original);
    const b = backend();
    await b.initialize();
    expect(await b.count()).toBe(0);
    await b.store(entry('d', 4));
    await b.shutdown();

    expect(copies()).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, copies()[0])).equals(original)).toBe(true);
  });

  it('loads the entries before a truncated tail and keeps a copy', async () => {
    const original = Buffer.concat([
      rvf(3, [stored('a', 1), stored('c', 3)]),
      u32(500),
      Buffer.from('{"id":"half'),
    ]);
    fs.writeFileSync(dbPath, original);
    const b = backend();
    await b.initialize();
    expect(await keys(b)).toEqual(['a', 'c']);
    await b.store(entry('d', 4));
    await b.shutdown();
    expect(copies()).toHaveLength(1);
  });

  it('copies nothing for a whole file, an empty file, or a damaged file it never rewrites', async () => {
    const clean = backend();
    await clean.initialize();
    await clean.store(entry('a', 1));
    await clean.shutdown();
    const reopened = backend();
    await reopened.initialize();
    await reopened.store(entry('b', 2));
    await reopened.shutdown();
    expect(copies()).toEqual([]);

    fs.writeFileSync(dbPath, Buffer.alloc(0));
    const empty = backend();
    await empty.initialize();
    await empty.store(entry('a', 1));
    await empty.shutdown();
    expect(copies()).toEqual([]);

    const damaged = rvf(2, ['{"id":', stored('c', 3)]);
    fs.writeFileSync(dbPath, damaged);
    const readOnly = backend();
    await readOnly.initialize();
    await readOnly.shutdown();
    expect(copies()).toEqual([]);
    expect(fs.readFileSync(dbPath).equals(damaged)).toBe(true);
  });

  it('leaves the damaged file in place when the copy fails', async () => {
    const original = rvf(2, ['{"id":', stored('c', 3)]);
    fs.writeFileSync(dbPath, original);
    copyFail.on = true;
    const b = backend();
    await b.initialize();
    await b.store(entry('d', 4));
    await b.shutdown();

    expect(fs.readFileSync(dbPath).equals(original)).toBe(true);
    expect(copies()).toEqual([]);
  });

  it('warns that the file is damaged without the verbose option', async () => {
    fs.writeFileSync(dbPath, rvf(2, ['{"id":', stored('c', 3)]));
    const b = backend();
    await b.initialize();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(dbPath));
    await b.shutdown();
  });
});
