/**
 * RvfMigrator (src/rvf-migration.ts): the public JSON / SQLite <-> RVF migration
 * utility, exported from the package index and untested until now.
 *
 * Real files only. Each test works in its own temp directory, builds its source
 * with the real SQLiteBackend / SqlJsBackend (or raw bytes), and reads the RVF
 * result back through RvfBackend.
 *
 * `it.fails` marks a known bug: the test states the correct behaviour and fails
 * today. Once the bug is fixed vitest reports it as failing; make it a plain `it`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { RvfMigrator } from './rvf-migration.js';
import { RvfBackend } from './rvf-backend.js';
import { SQLiteBackend } from './sqlite-backend.js';
import { SqlJsBackend } from './sqljs-backend.js';
import type { MemoryEntry, MemoryQuery } from './types.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cf-rvf-migration-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const p = (name: string): string => join(dir, name);
const byId = (a: { id: string }, b: { id: string }): number => a.id.localeCompare(b.id);

/** An entry in which every field differs from the migrator's defaults. */
function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'entry-1',
    key: 'auth/pattern',
    content: 'JWT with refresh tokens',
    type: 'procedural',
    namespace: 'patterns',
    tags: ['auth', 'jwt'],
    metadata: { source: 'review', score: 0.9 },
    ownerId: 'agent-7',
    accessLevel: 'team',
    createdAt: 1_600_000_000_000,
    updatedAt: 1_600_000_100_000,
    expiresAt: 4_000_000_000_000,
    version: 3,
    references: ['entry-0'],
    accessCount: 9,
    lastAccessedAt: 1_600_000_200_000,
    embedding: new Float32Array([0.25, -0.5, 1, 2]),
    ...overrides,
  };
}

/** An entry as JSON holds it: the embedding as a plain array. */
function asJson(e: MemoryEntry): Record<string, unknown> {
  return { ...e, embedding: e.embedding ? Array.from(e.embedding) : undefined };
}

function writeFile(name: string, data: unknown): string {
  const file = p(name);
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
}

/** Every entry in an RVF file, expired ones included. */
async function readRvf(file: string): Promise<MemoryEntry[]> {
  const backend = new RvfBackend({ databasePath: file, autoPersistInterval: 0 });
  await backend.initialize();
  try {
    const all = await backend.query({ type: 'hybrid', limit: 10_000, includeExpired: true } as MemoryQuery);
    return all.sort(byId);
  } finally {
    await backend.shutdown();
  }
}

/** A database written by SQLiteBackend (better-sqlite3): embeddings live in memory_embeddings. */
async function sqliteBackendDb(name: string, entries: MemoryEntry[]): Promise<string> {
  const backend = new SQLiteBackend({ databasePath: p(name), walMode: false });
  await backend.initialize();
  for (const e of entries) await backend.store(e);
  await backend.shutdown();
  return p(name);
}

/** SqlJsBackend fetches its wasm from https://sql.js.org unless told where the local copy is. */
const SQL_WASM = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');

/** A database written by SqlJsBackend: the embedding is a BLOB column of memory_entries. */
async function sqlJsBackendDb(name: string, entries: MemoryEntry[]): Promise<string> {
  const backend = new SqlJsBackend({ databasePath: p(name), autoPersistInterval: 0, wasmPath: SQL_WASM });
  await backend.initialize();
  for (const e of entries) await backend.store(e);
  await backend.shutdown();
  return p(name);
}

/** A hand-made memory_entries table holding one row with the given JSON-text columns. */
function rawRowDb(name: string, cols: { tags: string; metadata: string; references: string }): string {
  const db = new Database(p(name));
  db.exec('CREATE TABLE memory_entries (id TEXT PRIMARY KEY, key TEXT, content TEXT, tags TEXT, metadata TEXT, "references" TEXT)');
  db.prepare('INSERT INTO memory_entries VALUES (?, ?, ?, ?, ?, ?)').run('row-1', 'k', 'c', cols.tags, cols.metadata, cols.references);
  db.close();
  return p(name);
}

describe('RvfMigrator.detectFormat', () => {
  it('recognises the RVF file that RvfBackend writes', async () => {
    await RvfMigrator.fromJsonFile(writeFile('in.json', [asJson(entry())]), p('out.rvf'));
    expect(await RvfMigrator.detectFormat(p('out.rvf'))).toBe('rvf');
  });

  it('recognises a SQLite database by its header', async () => {
    expect(await RvfMigrator.detectFormat(await sqliteBackendDb('mem.db', [entry()]))).toBe('sqlite');
  });

  it.each([
    ['an array', '[{"key":"a"}]'],
    ['an object', '{"key":"a"}'],
    ['leading whitespace', '  \n [ ]'],
    ['a UTF-8 BOM', '﻿[]'],
  ])('recognises JSON: %s', async (_label, text) => {
    expect(await RvfMigrator.detectFormat(writeFile('f.json', text))).toBe('json');
  });

  it('reports unknown for a missing, empty or plain-text file', async () => {
    expect(await RvfMigrator.detectFormat(p('missing'))).toBe('unknown');
    expect(await RvfMigrator.detectFormat(writeFile('empty', ''))).toBe('unknown');
    expect(await RvfMigrator.detectFormat(writeFile('notes.txt', 'hello'))).toBe('unknown');
  });
});

describe('RvfMigrator.fromJsonFile', () => {
  it('carries every field of every entry into the RVF file', async () => {
    const items = [entry(), entry({ id: 'entry-2', key: 'k2', embedding: undefined, ownerId: undefined, expiresAt: undefined })];
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', items.map(asJson)), p('out.rvf'));
    expect(result).toMatchObject({ success: true, entriesMigrated: 2, sourceFormat: 'json', targetFormat: 'rvf', errors: [] });
    expect((await readRvf(p('out.rvf'))).map(asJson)).toEqual(items.map(asJson));
  });

  it('accepts a single object as well as an array', async () => {
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', asJson(entry())), p('out.rvf'));
    expect(result.entriesMigrated).toBe(1);
    expect((await readRvf(p('out.rvf')))[0].id).toBe('entry-1');
  });

  it('fills in the defaults for fields a legacy file left out', async () => {
    await RvfMigrator.fromJsonFile(writeFile('in.json', [{ content: 'only content' }]), p('out.rvf'));
    const [e] = await readRvf(p('out.rvf'));
    expect(e).toMatchObject({
      key: '', content: 'only content', type: 'semantic', namespace: 'default', tags: [], metadata: {},
      accessLevel: 'private', version: 1, references: [], accessCount: 0,
    });
    expect(e.id).toMatch(/^mem_/);
    expect(e.embedding).toBeUndefined();
  });

  it('returns a failed result for invalid JSON and writes nothing', async () => {
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', '{ not json'), p('out.rvf'));
    expect(result.success).toBe(false);
    expect(result.errors[0]).toMatch(/^Invalid JSON:/);
    expect(existsSync(p('out.rvf'))).toBe(false);
  });

  it('rejects for a missing source file (fromSqlite returns a failed result instead)', async () => {
    await expect(RvfMigrator.fromJsonFile(p('missing.json'), p('out.rvf'))).rejects.toThrow(/ENOENT/);
  });

  it('migrates in batches and reports progress after each one', async () => {
    const items = [1, 2, 3, 4, 5].map((n) => asJson(entry({ id: `e${n}`, key: `k${n}` })));
    const progress: unknown[] = [];
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', items), p('out.rvf'), {
      batchSize: 2, onProgress: (x) => progress.push(x),
    });
    expect(result.entriesMigrated).toBe(5);
    expect(progress).toEqual([2, 4, 5].map((current) => ({ current, total: 5, phase: 'migrating' })));
    expect(await readRvf(p('out.rvf'))).toHaveLength(5);
  });

  it('adds to an existing RVF file and overwrites an entry with the same id', async () => {
    await RvfMigrator.fromJsonFile(
      writeFile('a.json', [asJson(entry({ id: 'keep', key: 'keep' })), asJson(entry({ id: 'same', content: 'old' }))]),
      p('out.rvf'),
    );
    await RvfMigrator.fromJsonFile(writeFile('b.json', [asJson(entry({ id: 'same', content: 'new' }))]), p('out.rvf'));
    expect((await readRvf(p('out.rvf'))).map((e) => [e.id, e.content])).toEqual([
      ['keep', 'JWT with refresh tokens'],
      ['same', 'new'],
    ]);
  });

  it('is not idempotent for entries without an id: a second run adds a duplicate', async () => {
    // Current behaviour: each run generates a fresh id, so the same namespace+key is stored twice.
    const file = writeFile('in.json', [{ key: 'k', content: 'c' }]);
    await RvfMigrator.fromJsonFile(file, p('out.rvf'));
    await RvfMigrator.fromJsonFile(file, p('out.rvf'));
    const out = await readRvf(p('out.rvf'));
    expect(out.map((e) => e.key)).toEqual(['k', 'k']);
    expect(out[0].id).not.toBe(out[1].id);
  });

  it.fails('reports a null item as an error instead of rejecting', async () => {
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', [asJson(entry()), null]), p('out.rvf'));
    expect(result).toMatchObject({ success: false, entriesMigrated: 1 });
    expect(result.errors).toHaveLength(1);
  });

  it('currently rejects on a null item, losing the valid entries of its batch', async () => {
    // fillDefaults(null) throws, then the catch block reads `item.id` on null and throws again.
    await expect(
      RvfMigrator.fromJsonFile(writeFile('in.json', [asJson(entry()), null]), p('out.rvf')),
    ).rejects.toThrow(TypeError);
    expect(existsSync(p('out.rvf'))).toBe(false);
  });

  it.fails('rejects items that are not objects instead of storing empty entries', async () => {
    // Today 42, "text" and true each become an entry with a generated id and empty content.
    const result = await RvfMigrator.fromJsonFile(writeFile('in.json', [42, 'text', true]), p('out.rvf'));
    expect(result).toMatchObject({ success: false, entriesMigrated: 0 });
  });

  it('does not pollute Object.prototype through __proto__ keys', async () => {
    const text = '[{"id":"p","key":"k","__proto__":{"polluted":1},"metadata":{"__proto__":{"polluted":1}}}]';
    await RvfMigrator.fromJsonFile(writeFile('in.json', text), p('out.rvf'));
    await readRvf(p('out.rvf'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.fails('strips __proto__ keys from metadata, as the SQLite backends do with safeJsonParse', async () => {
    // Today the key survives as an own property, so Object.assign({}, metadata) gets a
    // prototype that says isAdmin: true.
    const text = '[{"id":"p","key":"k","metadata":{"note":"x","__proto__":{"isAdmin":true}}}]';
    await RvfMigrator.fromJsonFile(writeFile('in.json', text), p('out.rvf'));
    const [e] = await readRvf(p('out.rvf'));
    expect(Object.keys(e.metadata)).toEqual(['note']);
    expect((Object.assign({}, e.metadata) as Record<string, unknown>).isAdmin).toBeUndefined();
  });
});

describe('RvfMigrator.fromSqlite', () => {
  it('carries the columns whose names match MemoryEntry, and reports progress', async () => {
    const e = entry();
    const progress: Array<{ phase: string }> = [];
    const result = await RvfMigrator.fromSqlite(await sqliteBackendDb('mem.db', [e]), p('out.rvf'), {
      onProgress: (x) => progress.push(x),
    });
    expect(result).toMatchObject({ success: true, entriesMigrated: 1, sourceFormat: 'sqlite', targetFormat: 'rvf', errors: [] });
    expect(progress.map((x) => x.phase)).toEqual(['reading', 'migrating']);
    const [out] = await readRvf(p('out.rvf'));
    expect(out).toMatchObject({
      id: e.id, key: e.key, content: e.content, type: e.type, namespace: e.namespace,
      tags: e.tags, metadata: e.metadata, version: e.version, references: e.references,
    });
  });

  it.fails('keeps owner, access level, timestamps, expiry and access count', async () => {
    // Both SQLite backends store these as owner_id, access_level, created_at, updated_at,
    // expires_at, access_count and last_accessed_at; fillDefaults reads the camelCase names.
    const e = entry();
    await RvfMigrator.fromSqlite(await sqliteBackendDb('mem.db', [e]), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(out).toMatchObject({
      ownerId: e.ownerId, accessLevel: e.accessLevel, createdAt: e.createdAt, updatedAt: e.updatedAt,
      expiresAt: e.expiresAt, accessCount: e.accessCount, lastAccessedAt: e.lastAccessedAt,
    });
  });

  it('currently drops or resets the snake_case columns', async () => {
    const before = Date.now();
    await RvfMigrator.fromSqlite(await sqlJsBackendDb('mem.db', [entry()]), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(out.ownerId).toBeUndefined();
    expect(out.expiresAt).toBeUndefined(); // an entry that should expire never does
    expect(out.accessLevel).toBe('private'); // 'team' before
    expect(out.accessCount).toBe(0);
    expect(out.createdAt).toBeGreaterThanOrEqual(before); // the original 2020 timestamp is gone
  });

  it.fails('keeps the embeddings SQLiteBackend stores in memory_embeddings', async () => {
    // Only memory_entries is read; SQLiteBackend keeps vectors in a separate table.
    await RvfMigrator.fromSqlite(await sqliteBackendDb('mem.db', [entry()]), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(out.embedding && Array.from(out.embedding)).toEqual([0.25, -0.5, 1, 2]);
  });

  it('keeps the embedding BLOB that SqlJsBackend stores in memory_entries', async () => {
    await RvfMigrator.fromSqlite(await sqlJsBackendDb('mem.db', [entry()]), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(out.embedding && Array.from(out.embedding)).toEqual([0.25, -0.5, 1, 2]);
  });

  it('parses tags, metadata and references stored as JSON text, falling back on bad JSON', async () => {
    await RvfMigrator.fromSqlite(rawRowDb('raw.db', { tags: 'not json', metadata: '{bad', references: '["r1"]' }), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(out).toMatchObject({ id: 'row-1', tags: [], metadata: {}, references: ['r1'] });
  });

  it.fails('strips __proto__ keys from metadata read from database rows', async () => {
    // SQLiteBackend and SqlJsBackend parse these columns with safeJsonParse; the migrator
    // uses JSON.parse, so the key survives into the RVF file.
    const metadata = '{"note":"x","__proto__":{"isAdmin":true}}';
    await RvfMigrator.fromSqlite(rawRowDb('raw.db', { tags: '[]', metadata, references: '[]' }), p('out.rvf'));
    const [out] = await readRvf(p('out.rvf'));
    expect(Object.keys(out.metadata)).toEqual(['note']);
  });

  it('returns a failed result for a missing database, with a misleading message', async () => {
    const result = await RvfMigrator.fromSqlite(p('missing.db'), p('out.rvf'));
    expect(result.success).toBe(false);
    // Current behaviour: both drivers are installed here; the file is simply missing.
    expect(result.errors).toEqual(['Cannot read SQLite: install better-sqlite3 or sql.js']);
    expect(existsSync(p('out.rvf'))).toBe(false);
  });
});

describe('RvfMigrator.toJsonFile', () => {
  it('round-trips JSON -> RVF -> JSON without losing a field, via a temp file', async () => {
    const items = [entry(), entry({ id: 'entry-2', key: 'k2', embedding: undefined })];
    await RvfMigrator.fromJsonFile(writeFile('in.json', items.map(asJson)), p('mid.rvf'));
    const result = await RvfMigrator.toJsonFile(p('mid.rvf'), p('out/nested/back.json'));
    expect(result).toMatchObject({ success: true, entriesMigrated: 2, sourceFormat: 'rvf', targetFormat: 'json', errors: [] });
    const back = JSON.parse(readFileSync(p('out/nested/back.json'), 'utf-8')) as MemoryEntry[];
    expect(back.sort(byId)).toEqual(items.map(asJson));
    expect(readdirSync(p('out/nested'))).toEqual(['back.json']);
  });

  it.fails('exports expired entries too', async () => {
    // toJsonFile reads with query(), which skips entries whose expiresAt has passed.
    const items = [entry({ id: 'live', key: 'live' }), entry({ id: 'expired', key: 'expired', expiresAt: 1_700_000_000_000 })];
    await RvfMigrator.fromJsonFile(writeFile('in.json', items.map(asJson)), p('mid.rvf'));
    expect(await readRvf(p('mid.rvf'))).toHaveLength(2);
    const result = await RvfMigrator.toJsonFile(p('mid.rvf'), p('back.json'));
    expect(result.entriesMigrated).toBe(2);
    expect(JSON.parse(readFileSync(p('back.json'), 'utf-8'))).toHaveLength(2);
  });

  it('treats a missing or non-RVF source as an empty store and still reports success', async () => {
    // Current behaviour: indistinguishable from an RVF file that really is empty.
    const missing = await RvfMigrator.toJsonFile(p('missing.rvf'), p('a.json'));
    expect(missing).toMatchObject({ success: true, entriesMigrated: 0, errors: ['Source RVF file contained no entries'] });
    expect(JSON.parse(readFileSync(p('a.json'), 'utf-8'))).toEqual([]);
    expect(existsSync(p('missing.rvf'))).toBe(false);
    const notRvf = await RvfMigrator.toJsonFile(writeFile('legacy.json', [asJson(entry())]), p('b.json'));
    expect(notRvf).toMatchObject({ success: true, entriesMigrated: 0 });
  });
});

describe('RvfMigrator.autoMigrate', () => {
  it('routes JSON and SQLite sources to the matching migration', async () => {
    const fromJson = await RvfMigrator.autoMigrate(writeFile('in.json', [asJson(entry())]), p('a.rvf'));
    expect(fromJson).toMatchObject({ success: true, entriesMigrated: 1, sourceFormat: 'json' });
    const fromDb = await RvfMigrator.autoMigrate(await sqlJsBackendDb('mem.db', [entry()]), p('b.rvf'));
    expect(fromDb).toMatchObject({ success: true, entriesMigrated: 1, sourceFormat: 'sqlite' });
    expect(await readRvf(p('b.rvf'))).toHaveLength(1);
  });

  it('refuses an unrecognised file and writes nothing', async () => {
    const result = await RvfMigrator.autoMigrate(writeFile('notes.txt', 'hello'), p('out.rvf'));
    expect(result).toMatchObject({ success: false, sourceFormat: 'unknown' });
    expect(result.errors[0]).toMatch(/^Unrecognized format:/);
    expect(existsSync(p('out.rvf'))).toBe(false);
  });

  it('treats an RVF source migrated onto itself as a no-op', async () => {
    await RvfMigrator.fromJsonFile(writeFile('in.json', [asJson(entry())]), p('store.rvf'));
    const result = await RvfMigrator.autoMigrate(p('store.rvf'), p('store.rvf'));
    expect(result).toMatchObject({ success: true, entriesMigrated: 0, sourceFormat: 'rvf' });
    expect(await readRvf(p('store.rvf'))).toHaveLength(1);
  });

  it.fails('copies an RVF source to a different target', async () => {
    // Today it reports success with 0 entries and never creates the target.
    await RvfMigrator.fromJsonFile(writeFile('in.json', [asJson(entry())]), p('source.rvf'));
    const result = await RvfMigrator.autoMigrate(p('source.rvf'), p('target.rvf'));
    expect(result.success).toBe(true);
    expect(await readRvf(p('target.rvf'))).toHaveLength(1);
  });
});
