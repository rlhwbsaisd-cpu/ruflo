/**
 * RVF Migration Utility — bidirectional migration between RVF and legacy
 * formats (JSON files, sql.js / better-sqlite3 databases).
 * @module @claude-flow/memory/rvf-migration
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { RvfBackend } from './rvf-backend.js';
import { safeJsonParse } from './json-security.js';
import type { MemoryEntry, MemoryType, AccessLevel } from './types.js';
import { generateMemoryId } from './types.js';

/** Options for controlling the migration process. */
export interface RvfMigrationOptions {
  verbose?: boolean;
  /** Entries per batch (default 500). */
  batchSize?: number;
  /** Embedding dimensions for target RVF file (default 1536). */
  dimensions?: number;
  onProgress?: (progress: { current: number; total: number; phase: string }) => void;
}

/** Result returned after a migration completes. */
export interface RvfMigrationResult {
  success: boolean;
  entriesMigrated: number;
  sourceFormat: string;
  targetFormat: string;
  durationMs: number;
  errors: string[];
}

// -- Internal helpers -------------------------------------------------------

function fillDefaults(raw: Record<string, unknown>): MemoryEntry {
  const now = Date.now();
  return {
    id: (raw.id as string) ?? generateMemoryId(),
    key: (raw.key as string) ?? '',
    content: (raw.content as string) ?? '',
    type: (raw.type as MemoryType) ?? 'semantic',
    namespace: (raw.namespace as string) ?? 'default',
    tags: (raw.tags as string[]) ?? [],
    metadata: (raw.metadata as Record<string, unknown>) ?? {},
    // SQL NULL arrives as null; an optional field must come out as undefined.
    ownerId: (raw.ownerId as string | null | undefined) ?? undefined,
    accessLevel: (raw.accessLevel as AccessLevel) ?? 'private',
    createdAt: (raw.createdAt as number) ?? now,
    updatedAt: (raw.updatedAt as number) ?? now,
    expiresAt: (raw.expiresAt as number | null | undefined) ?? undefined,
    version: (raw.version as number) ?? 1,
    references: (raw.references as string[]) ?? [],
    accessCount: (raw.accessCount as number) ?? 0,
    lastAccessedAt: (raw.lastAccessedAt as number) ?? now,
    embedding: deserializeEmbedding(raw.embedding),
  };
}

function deserializeEmbedding(value: unknown): Float32Array | undefined {
  if (!value) return undefined;
  if (value instanceof Float32Array) return value;
  if (value instanceof Buffer || value instanceof Uint8Array) {
    if (value.byteLength === 0) return undefined;
    const out = new Float32Array(value.byteLength / 4);
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
    return out;
  }
  if (Array.isArray(value)) return new Float32Array(value as number[]);
  return undefined;
}

function serializeForJson(entry: MemoryEntry): Record<string, unknown> {
  return { ...entry, embedding: entry.embedding ? Array.from(entry.embedding) : undefined };
}

function validateMigrationPath(p: string): void {
  if (!p || typeof p !== 'string') throw new Error('Path must be a non-empty string');
  if (p.includes('\0')) throw new Error('Path contains null bytes');
}

async function ensureDir(filePath: string): Promise<void> {
  validateMigrationPath(filePath);
  const dir = dirname(resolve(filePath));
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
}

async function atomicWrite(targetPath: string, data: string | Buffer): Promise<void> {
  validateMigrationPath(targetPath);
  const abs = resolve(targetPath);
  const tmp = abs + '.tmp.' + Date.now();
  await ensureDir(abs);
  await writeFile(tmp, data, typeof data === 'string' ? 'utf-8' : undefined);
  await rename(tmp, abs);
}

function mkResult(
  success: boolean, entriesMigrated: number, sourceFormat: string,
  targetFormat: string, startMs: number, errors: string[],
): RvfMigrationResult {
  return { success, entriesMigrated, sourceFormat, targetFormat, durationMs: Date.now() - startMs, errors };
}

/** SQLiteBackend, SqlJsBackend and AgentDBBackend name these columns in snake_case. */
const SNAKE_CASE_COLUMNS = [
  ['owner_id', 'ownerId'], ['access_level', 'accessLevel'], ['created_at', 'createdAt'],
  ['updated_at', 'updatedAt'], ['expires_at', 'expiresAt'], ['access_count', 'accessCount'],
  ['last_accessed_at', 'lastAccessedAt'],
] as const;

function normalizeSqliteRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const [column, field] of SNAKE_CASE_COLUMNS) {
    if (out[field] === undefined && column in out) out[field] = out[column];
  }
  for (const col of ['tags', 'metadata', 'references'] as const) {
    if (typeof out[col] === 'string') {
      try { out[col] = safeJsonParse(out[col] as string); } catch { out[col] = col === 'metadata' ? {} : []; }
    }
  }
  return out;
}

// -- SQLite reader (better-sqlite3 first, then sql.js) ----------------------

interface SqliteRow { [key: string]: unknown }

/**
 * SQLiteBackend keeps vectors in a separate memory_embeddings table, while
 * SqlJsBackend stores them in an embedding column of memory_entries.
 */
function attachEmbeddings(rows: SqliteRow[], vectors: SqliteRow[]): SqliteRow[] {
  if (vectors.length === 0) return rows;
  const byId = new Map(vectors.map((v) => [v.entry_id, v.embedding]));
  for (const row of rows) {
    if (row.embedding == null && byId.has(row.id)) row.embedding = byId.get(row.id);
  }
  return rows;
}

async function readSqliteRows(dbPath: string): Promise<SqliteRow[]> {
  // Attempt better-sqlite3
  try {
    const mod = await import('better-sqlite3' as string);
    const Database = mod.default ?? mod;
    const db = new Database(dbPath, { readonly: true });
    try {
      const rows = db.prepare('SELECT * FROM memory_entries').all() as SqliteRow[];
      let vectors: SqliteRow[] = [];
      try { vectors = db.prepare('SELECT entry_id, embedding FROM memory_embeddings').all() as SqliteRow[]; }
      catch { /* no memory_embeddings table */ }
      return attachEmbeddings(rows, vectors);
    } finally { db.close(); }
  } catch { /* unavailable */ }
  // Attempt sql.js
  try {
    const mod = await import('sql.js' as string);
    const SQL = await (mod.default ?? mod)();
    const db = new SQL.Database(await readFile(dbPath));
    const selectAll = (sql: string): SqliteRow[] => {
      const stmt = db.prepare(sql);
      const rows: SqliteRow[] = [];
      try { while (stmt.step()) rows.push(stmt.getAsObject() as SqliteRow); }
      finally { stmt.free(); }
      return rows;
    };
    try {
      const rows = selectAll('SELECT * FROM memory_entries');
      let vectors: SqliteRow[] = [];
      try { vectors = selectAll('SELECT entry_id, embedding FROM memory_embeddings'); }
      catch { /* no memory_embeddings table */ }
      return attachEmbeddings(rows, vectors);
    } finally { db.close(); }
  } catch { /* unavailable */ }
  throw new Error('Cannot read SQLite: install better-sqlite3 or sql.js');
}

/** Every entry in an RVF file, expired ones included. */
async function readRvfEntries(rvfPath: string): Promise<MemoryEntry[]> {
  const backend = new RvfBackend({ databasePath: rvfPath });
  await backend.initialize();
  try {
    return await backend.query({ type: 'hybrid', limit: Number.MAX_SAFE_INTEGER, includeExpired: true });
  } finally { await backend.shutdown(); }
}

// -- Batch migration helper -------------------------------------------------

async function migrateBatches(
  items: unknown[],
  rvfPath: string,
  options: RvfMigrationOptions,
  normalize?: (r: Record<string, unknown>) => Record<string, unknown>,
): Promise<{ migrated: number; errors: string[] }> {
  const batchSize = options.batchSize ?? 500;
  const dimensions = options.dimensions ?? 1536;
  const backend = new RvfBackend({ databasePath: rvfPath, dimensions, verbose: options.verbose });
  await backend.initialize();
  let migrated = 0;
  const errors: string[] = [];
  try {
    for (let i = 0; i < items.length; i += batchSize) {
      const batch = items.slice(i, i + batchSize);
      const entries: MemoryEntry[] = [];
      batch.forEach((item, j) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          errors.push(`Entry ${i + j}: not an object`);
          return;
        }
        const record = item as Record<string, unknown>;
        try {
          entries.push(fillDefaults(normalize ? normalize(record) : record));
        } catch (e) {
          const label = typeof record.id === 'string' ? record.id : String(i + j);
          errors.push(`Entry ${label}: ${(e as Error).message}`);
        }
      });
      if (entries.length > 0) { await backend.bulkInsert(entries); migrated += entries.length; }
      options.onProgress?.({ current: Math.min(i + batchSize, items.length), total: items.length, phase: 'migrating' });
    }
  } finally { await backend.shutdown(); }
  return { migrated, errors };
}

/**
 * Bidirectional migration utility between RVF and legacy memory formats.
 *
 * All methods are static — no instantiation required.
 */
export class RvfMigrator {
  /** Migrate a JSON memory file to RVF format. */
  static async fromJsonFile(
    jsonPath: string, rvfPath: string, options: RvfMigrationOptions = {},
  ): Promise<RvfMigrationResult> {
    const start = Date.now();
    const raw = await readFile(jsonPath, 'utf-8');
    let parsed: unknown;
    try { parsed = safeJsonParse(raw); }
    catch (e) { return mkResult(false, 0, 'json', 'rvf', start, [`Invalid JSON: ${(e as Error).message}`]); }
    const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    const { migrated, errors } = await migrateBatches(items, rvfPath, options);
    if (options.verbose) console.log(`[RvfMigrator] Migrated ${migrated} entries from JSON to RVF`);
    return mkResult(errors.length === 0, migrated, 'json', 'rvf', start, errors);
  }

  /** Migrate a SQLite (better-sqlite3 / sql.js) database to RVF. */
  static async fromSqlite(
    dbPath: string, rvfPath: string, options: RvfMigrationOptions = {},
  ): Promise<RvfMigrationResult> {
    const start = Date.now();
    let rows: SqliteRow[];
    try { rows = await readSqliteRows(dbPath); }
    catch (e) { return mkResult(false, 0, 'sqlite', 'rvf', start, [(e as Error).message]); }
    options.onProgress?.({ current: 0, total: rows.length, phase: 'reading' });
    const { migrated, errors } = await migrateBatches(rows, rvfPath, options, normalizeSqliteRow);
    if (options.verbose) console.log(`[RvfMigrator] Migrated ${migrated} entries from SQLite to RVF`);
    return mkResult(errors.length === 0, migrated, 'sqlite', 'rvf', start, errors);
  }

  /** Export an RVF file back to a JSON array (backward compatibility). */
  static async toJsonFile(rvfPath: string, jsonPath: string): Promise<RvfMigrationResult> {
    const start = Date.now();
    const entries = await readRvfEntries(rvfPath);
    const warnings: string[] = [];
    if (entries.length === 0) warnings.push('Source RVF file contained no entries');
    await atomicWrite(jsonPath, JSON.stringify(entries.map(serializeForJson), null, 2));
    return mkResult(true, entries.length, 'rvf', 'json', start, warnings);
  }

  /**
   * Detect file format by magic bytes.
   * - RVF\0 (0x52 0x56 0x46 0x00) -> 'rvf'
   * - SQLi  (0x53 0x51 0x4C 0x69) -> 'sqlite'
   * - Leading [ or {              -> 'json'
   */
  static async detectFormat(filePath: string): Promise<'rvf' | 'json' | 'sqlite' | 'unknown'> {
    if (!existsSync(filePath)) return 'unknown';
    const fd = await import('node:fs').then(m => m.promises.open(filePath, 'r'));
    try {
      const buf = Buffer.alloc(16);
      await fd.read(buf, 0, 16, 0);
      if (buf[0] === 0x52 && buf[1] === 0x56 && buf[2] === 0x46 && buf[3] === 0x00) return 'rvf';
      if (buf[0] === 0x53 && buf[1] === 0x51 && buf[2] === 0x4C && buf[3] === 0x69) return 'sqlite';
      const head = buf.toString('utf-8').trimStart();
      if (head.startsWith('[') || head.startsWith('{')) return 'json';
      return 'unknown';
    } finally { await fd.close(); }
  }

  /** Merge one RVF file into another; a no-op when both paths name the same file. */
  private static async copyRvf(
    sourcePath: string, targetRvfPath: string, options: RvfMigrationOptions,
  ): Promise<RvfMigrationResult> {
    const start = Date.now();
    if (resolve(sourcePath) === resolve(targetRvfPath)) return mkResult(true, 0, 'rvf', 'rvf', start, []);
    const entries = await readRvfEntries(sourcePath);
    options.onProgress?.({ current: 0, total: entries.length, phase: 'reading' });
    const { migrated, errors } = await migrateBatches(entries, targetRvfPath, options);
    if (options.verbose) console.log(`[RvfMigrator] Copied ${migrated} entries from RVF to RVF`);
    return mkResult(errors.length === 0, migrated, 'rvf', 'rvf', start, errors);
  }

  /** Auto-detect source format and migrate to RVF. */
  static async autoMigrate(
    sourcePath: string, targetRvfPath: string, options: RvfMigrationOptions = {},
  ): Promise<RvfMigrationResult> {
    const format = await RvfMigrator.detectFormat(sourcePath);
    if (options.verbose) console.log(`[RvfMigrator] Detected source format: ${format}`);
    switch (format) {
      case 'json':   return RvfMigrator.fromJsonFile(sourcePath, targetRvfPath, options);
      case 'sqlite': return RvfMigrator.fromSqlite(sourcePath, targetRvfPath, options);
      case 'rvf':    return RvfMigrator.copyRvf(sourcePath, targetRvfPath, options);
      default:      return { success: false, entriesMigrated: 0, sourceFormat: 'unknown', targetFormat: 'rvf', durationMs: 0, errors: [`Unrecognized format: ${sourcePath}`] };
    }
  }
}
