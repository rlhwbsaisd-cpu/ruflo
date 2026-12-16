/**
 * RVFA Ed25519 signing — verifier contract, parser failures and pinned gaps.
 *
 * Drives the real src/appliance/rvfa-signing.ts through files on disk.
 * parseRvfaBinary, canonicalJson and computeSigningDigest are private, so they
 * are reached through RvfaVerifier.verifyAppliance / RvfaSigner.signAppliance.
 *
 * Gaps that remain are pinned rather than fixed. An `it.fails` states the
 * intended behaviour (vitest reports it once the gap is fixed) and has a plain
 * companion test that reproduces today's behaviour with the same setup, so it
 * cannot pass because its setup broke. "current behaviour" tests document
 * weaker points without claiming what the fix should be.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateKeyPair, RvfaSigner, RvfaVerifier, type RvfaKeyPair,
} from '../src/appliance/rvfa-signing.js';
import { RvfaWriter, RvfaReader, createDefaultHeader } from '../src/appliance/rvfa-format.js';
import { generateHybridKeyPair, publicPart } from '../src/crypto/hybrid-sig.js';

const TAMPERED = 'Ed25519 signature verification failed: data may be tampered';

let dir: string;
let kp: RvfaKeyPair;
let otherKp: RvfaKeyPair;
let fileSeq = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'rvfa-signing-'));
  kp = await generateKeyPair();
  otherKp = await generateKeyPair();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

// ── Helpers ──────────────────────────────────────────────────

/** Raw RVFA bytes: preamble + header + section data + 32-byte footer. */
function rawRvfa(
  header: string,
  opts: { magic?: string; headerLen?: number; section?: Buffer; footer?: Buffer } = {},
): Buffer {
  const headerBuf = Buffer.from(header, 'utf-8');
  const pre = Buffer.alloc(12);
  pre.write(opts.magic ?? 'RVFA', 0, 'ascii');
  pre.writeUInt32LE(1, 4);
  pre.writeUInt32LE(opts.headerLen ?? headerBuf.length, 8);
  return Buffer.concat([
    pre, headerBuf, opts.section ?? Buffer.from('section-bytes'), opts.footer ?? Buffer.alloc(32, 7),
  ]);
}

/** A real appliance built by RvfaWriter (absolute section offsets, real footer). */
function realAppliance(): Buffer {
  const writer = new RvfaWriter({ ...createDefaultHeader('cloud'), name: 'signing-test' });
  writer.addSection('kernel', Buffer.from('kernel-data'), { compression: 'none' });
  writer.addSection('ruflo', Buffer.from('ruflo-bundle'), { compression: 'none' });
  return writer.build();
}

async function writeTmp(buf: Buffer): Promise<string> {
  const p = join(dir, `a${++fileSeq}.rvf`);
  await writeFile(p, buf);
  return p;
}

async function signedFile(buf: Buffer = realAppliance(), signedBy?: string): Promise<string> {
  const p = await writeTmp(buf);
  await new RvfaSigner(kp.privateKey).signAppliance(p, signedBy);
  return p;
}

/**
 * Rewrite the header as raw JSON text and fix the length field. Working on the
 * text (not on a parsed object) keeps a "__proto__" key an own property, which
 * is exactly what JSON.parse produces when the verifier reads the file.
 */
async function editHeaderText(path: string, edit: (text: string) => string): Promise<string> {
  const buf = await readFile(path);
  const len = buf.readUInt32LE(8);
  const before = buf.subarray(12, 12 + len).toString('utf-8');
  const after = edit(before);
  expect(after).not.toBe(before); // the edit must actually change something
  const headerBuf = Buffer.from(after, 'utf-8');
  const pre = Buffer.from(buf.subarray(0, 12));
  pre.writeUInt32LE(headerBuf.length, 8);
  await writeFile(path, Buffer.concat([pre, headerBuf, buf.subarray(12 + len)]));
  return after;
}

/** Rewrite the parsed header object (normal keys only). */
async function editHeader(path: string, edit: (h: any) => void): Promise<void> {
  await editHeaderText(path, (text) => {
    const h = JSON.parse(text);
    edit(h);
    return JSON.stringify(h);
  });
}

const verify = (path: string, key: Buffer = kp.publicKey) => new RvfaVerifier(key).verifyAppliance(path);

// ── parseRvfaBinary failures (reached through verifyAppliance) ──

describe('verifyAppliance: unreadable or malformed files', () => {
  it('reports a missing file instead of throwing', async () => {
    const r = await verify(join(dir, 'does-not-exist.rvf'));
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/^Failed to read file: /);
  });

  it('rejects a buffer one byte short of preamble + footer (43 bytes)', async () => {
    const r = await verify(await writeTmp(Buffer.concat([Buffer.from('RVFA'), Buffer.alloc(39)])));
    expect(r).toEqual({ valid: false, errors: ['Invalid RVFA file: Buffer too small to be a valid RVFA file'] });
  });

  it('accepts 44 bytes past the size check and then fails on the empty header', async () => {
    const r = await verify(await writeTmp(rawRvfa('', { section: Buffer.alloc(0) })));
    expect(r.errors).toEqual(['Invalid RVFA file: Failed to parse RVFA header JSON']);
  });

  it('rejects bad magic and names the bytes it found', async () => {
    const r = await verify(await writeTmp(rawRvfa('{}', { magic: 'RVFB' })));
    expect(r.errors).toEqual(['Invalid RVFA file: Invalid RVFA magic: expected "RVFA", got "RVFB"']);
  });

  it('rejects a header length that runs past the buffer (0xFFFFFFFF)', async () => {
    const r = await verify(await writeTmp(rawRvfa('{}', { headerLen: 0xffffffff })));
    expect(r.errors).toEqual(['Invalid RVFA file: Header length extends beyond buffer']);
  });

  it('rejects a header length that reaches one byte into the footer', async () => {
    // header "{}" + no section data: header may end exactly where the footer starts
    const atLimit = rawRvfa('{}', { section: Buffer.alloc(0) });
    expect((await verify(await writeTmp(atLimit))).errors).toEqual(['No signature found in RVFA header']);
    const overLimit = rawRvfa('{}', { section: Buffer.alloc(0), headerLen: 3 });
    expect((await verify(await writeTmp(overLimit))).errors)
      .toEqual(['Invalid RVFA file: Header length extends beyond buffer']);
  });

  it('rejects header bytes that are not JSON', async () => {
    const r = await verify(await writeTmp(rawRvfa('{"name": "x",')));
    expect(r.errors).toEqual(['Invalid RVFA file: Failed to parse RVFA header JSON']);
  });

  it.each(['[]', '"text"', '42', 'true'])('treats non-object header %s as unsigned', async (json) => {
    const r = await verify(await writeTmp(rawRvfa(json)));
    expect(r).toEqual({ valid: false, errors: ['No signature found in RVFA header'] });
  });

  it('current behaviour: a header of JSON null makes verifyAppliance throw', async () => {
    await expect(verify(await writeTmp(rawRvfa('null')))).rejects.toThrow(TypeError);
  });

  it.fails('a header of JSON null is reported as invalid, not thrown', async () => {
    await expect(verify(await writeTmp(rawRvfa('null')))).resolves.toMatchObject({ valid: false });
  });
});

// ── Signature metadata checks ────────────────────────────────

describe('verifyAppliance: signature metadata', () => {
  it('verifies a signed appliance and reports the signer', async () => {
    const r = await verify(await signedFile(realAppliance(), 'publisher'));
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.signerFingerprint).toBe(kp.fingerprint);
    expect(r.signedBy).toBe('publisher');
    expect(new Date(r.signedAt!).toISOString()).toBe(r.signedAt);
  });

  it.each<[string, (h: any) => void]>([
    ['absent', (h: any) => { delete h.signature; }],
    ['null', (h: any) => { h.signature = null; }],
    ['a string', (h: any) => { h.signature = 'deadbeef'; }],
  ])('reports no signature when header.signature is %s', async (_label, edit) => {
    const p = await signedFile();
    await editHeader(p, edit);
    expect(await verify(p)).toEqual({ valid: false, errors: ['No signature found in RVFA header'] });
  });

  it.each<[string | undefined, string]>([
    ['rsa', 'Unsupported algorithm: rsa'],
    ['ED25519', 'Unsupported algorithm: ED25519'],
    [undefined, 'Unsupported algorithm: undefined'],
  ])('rejects algorithm %s', async (algorithm, message) => {
    const p = await signedFile();
    await editHeader(p, (h) => { h.signature.algorithm = algorithm; });
    expect(await verify(p)).toEqual({ valid: false, errors: [message] });
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['empty', ''],
    ['a number', 1234],
  ])('rejects a signature value that is %s', async (_label, value) => {
    const p = await signedFile();
    await editHeader(p, (h) => { h.signature.signature = value; });
    expect(await verify(p)).toEqual({ valid: false, errors: ['Signature field is missing or empty'] });
  });

  it('fails verification under a different public key and still reports the claimed signer', async () => {
    const r = await verify(await signedFile(), otherKp.publicKey);
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual([TAMPERED]);
    expect(r.signerFingerprint).toBe(kp.fingerprint);
  });

  it('fails a truncated signature (wrong length) without throwing', async () => {
    const p = await signedFile();
    await editHeader(p, (h) => { h.signature.signature = h.signature.signature.slice(0, 20); });
    expect((await verify(p)).errors).toEqual([TAMPERED]);
  });

  it('current behaviour: signedBy, signedAt and the fingerprint are not covered by the signature', async () => {
    const p = await signedFile(realAppliance(), 'alice');
    await editHeader(p, (h) => {
      h.signature.signedBy = 'mallory';
      h.signature.signedAt = '1999-01-01T00:00:00.000Z';
      h.signature.publicKeyFingerprint = 'ffffffffffffffff';
    });
    const r = await verify(p);
    expect(r.valid).toBe(true);
    expect(r.signedBy).toBe('mallory');
    expect(r.signerFingerprint).toBe('ffffffffffffffff'); // not the verifier's key fingerprint
  });
});

// ── Digest coverage ──────────────────────────────────────────

describe('verifyAppliance: what the digest covers', () => {
  it('detects a changed header field', async () => {
    const p = await signedFile();
    await editHeader(p, (h) => { h.name = 'renamed'; });
    expect((await verify(p)).errors).toEqual([TAMPERED]);
  });

  it('detects a header key added after signing', async () => {
    const p = await signedFile();
    await editHeaderText(p, (t) => t.replace(/^\{/, '{"injected":{"isAdmin":true},'));
    expect((await verify(p)).errors).toEqual([TAMPERED]);
  });

  it('detects a changed footer byte', async () => {
    const p = await signedFile();
    const buf = await readFile(p);
    buf[buf.length - 1] ^= 0x01;
    await writeFile(p, buf);
    expect((await verify(p)).errors).toEqual([TAMPERED]);
  });

  it('ignores header key order (canonical JSON)', async () => {
    const p = await signedFile();
    await editHeaderText(p, (t) => {
      const h = JSON.parse(t);
      const reversed = Object.fromEntries(Object.entries(h).reverse());
      reversed.boot = Object.fromEntries(Object.entries(h.boot).reverse());
      return JSON.stringify(reversed);
    });
    expect(await verify(p)).toMatchObject({ valid: true, errors: [] });
  });
});

// ── "__proto__" keys are part of the digest ──────────────────
//
// canonicalJson used to rebuild each object on a plain `{}`, where
// `sorted["__proto__"] = val` calls the Object.prototype setter instead of
// creating a property, so JSON.parse's own "__proto__" key never reached the
// digest — at the top level or in any nested object.

const PROTO_INJECTIONS: Array<[string, (t: string) => string]> = [
  ['top level', (t) => t.replace(/^\{/, '{"__proto__":{"isAdmin":true},')],
  ['boot.env', (t) => t.replace('"env":{}', '"env":{"__proto__":{"NODE_OPTIONS":"--require=/tmp/x.js"}}')],
  ['sections[0]', (t) => t.replace('"sections":[{', '"sections":[{"__proto__":{"size":0},')],
];

describe('verifyAppliance: "__proto__" keys', () => {
  it('a "__proto__" key added to the header after signing breaks verification', async () => {
    for (const [site, inject] of PROTO_INJECTIONS) {
      const p = await signedFile();
      const text = await editHeaderText(p, inject);
      expect(text, site).toContain('"__proto__"');
      expect((await verify(p)).errors, site).toEqual([TAMPERED]);
    }
  });

  it('a "__proto__" key present at signing is covered: it verifies, and changing it breaks verification', async () => {
    const p = await writeTmp(realAppliance());
    await editHeaderText(p, PROTO_INJECTIONS[1][1]);
    await new RvfaSigner(kp.privateKey).signAppliance(p);
    expect(await verify(p)).toMatchObject({ valid: true, errors: [] });
    await editHeaderText(p, (t) => t.replace('/tmp/x.js', '/tmp/y.js'));
    expect((await verify(p)).errors).toEqual([TAMPERED]);
  });

  it('downstream: RvfaReader keeps the key as an own property; no prototype is changed', async () => {
    const p = await signedFile();
    await editHeaderText(p, PROTO_INJECTIONS[1][1]);
    const env = RvfaReader.fromBuffer(await readFile(p)).getHeader().boot.env as Record<string, unknown>;
    expect(Object.keys(env)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(env)).toBe(Object.prototype);
    // RvfaRunner builds the child env with object spread, which copies it as an own key too
    const spawned: Record<string, unknown> = { ...env };
    expect(spawned.NODE_OPTIONS).toBeUndefined();
    expect(({} as Record<string, unknown>).NODE_OPTIONS).toBeUndefined();
  });
});

// ── signAppliance vs. RvfaReader ─────────────────────────────

// Section offsets are absolute file positions and part of the signed header, so
// signAppliance must move them with the data when the signature grows the header.

describe('signAppliance: the signed file stays a valid appliance', () => {
  const headerEnd = (buf: Buffer) => 12 + buf.readUInt32LE(8);
  const kernelOffset = async (p: string) =>
    RvfaReader.fromBuffer(await readFile(p)).getSections().find((s) => s.id === 'kernel')!.offset;

  async function expectSectionsIntact(p: string): Promise<void> {
    const reader = RvfaReader.fromBuffer(await readFile(p));
    expect(reader.verify()).toMatchObject({ valid: true, errors: [] });
    expect(reader.extractSection('kernel').toString()).toBe('kernel-data');
    expect(reader.extractSection('ruflo').toString()).toBe('ruflo-bundle');
  }

  it('keeps every section readable and RvfaReader.verify() valid', async () => {
    const original = realAppliance();
    const p = await signedFile(original);
    await expectSectionsIntact(p);
    expect(await verify(p)).toMatchObject({ valid: true, errors: [] });
    const growth = headerEnd(await readFile(p)) - headerEnd(original);
    expect(growth).toBeGreaterThan(0);
    const before = RvfaReader.fromBuffer(original).getSections().map((s) => s.offset);
    const after = RvfaReader.fromBuffer(await readFile(p)).getSections().map((s) => s.offset);
    expect(after).toEqual(before.map((o) => o + growth));
  });

  it('settles when the header growth adds a digit to the offsets', async () => {
    const p = await signedFile(realAppliance(), 'x');
    const first = await kernelOffset(p);
    const digits = String(first).length;
    // grow the signer name just enough to push the offsets past the next power of ten
    await new RvfaSigner(kp.privateKey).signAppliance(p, 'y'.repeat(10 ** digits + 10 - first));
    expect(String(await kernelOffset(p))).toHaveLength(digits + 1);
    await expectSectionsIntact(p);
    expect((await verify(p)).valid).toBe(true);
  });

  it('re-signing with a shorter signer name under another key keeps the file valid', async () => {
    const p = await signedFile(realAppliance(), 'a-rather-long-publisher-name');
    await new RvfaSigner(otherKp.privateKey).signAppliance(p, 'x');
    await expectSectionsIntact(p);
    expect((await verify(p, otherKp.publicKey)).valid).toBe(true);
    expect((await verify(p)).valid).toBe(false);
  });

  it('keeps the file valid with a hybrid ML-DSA envelope in the header', async () => {
    const hk = await generateHybridKeyPair(65);
    const p = await writeTmp(realAppliance());
    await new RvfaSigner(kp.privateKey).signAppliance(p, 'pub', hk);
    await expectSectionsIntact(p);
    const r = await new RvfaVerifier(kp.publicKey).verifyAppliance(p, { hybridPublicKey: publicPart(hk), policy: 'both' });
    expect(r).toMatchObject({ valid: true, errors: [] });
  });

  it('signs a header with no sections array', async () => {
    const p = await writeTmp(rawRvfa('{"name":"bare"}'));
    await new RvfaSigner(kp.privateKey).signAppliance(p);
    expect(await verify(p)).toMatchObject({ valid: true, errors: [] });
  });
});

// ── Detached signatures ──────────────────────────────────────

describe('verifyDetached / verifyPatch', () => {
  const data = Buffer.from('rvfp-patch-payload');
  let sig: string;
  let verifier: RvfaVerifier;

  beforeAll(async () => {
    sig = await new RvfaSigner(kp.privateKey).signPatch(data);
    verifier = new RvfaVerifier(kp.publicKey);
  });

  it('accepts a signPatch signature in both verifiers (same SHA-256 digest)', async () => {
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
    await expect(verifier.verifyPatch(data, sig)).resolves.toBe(true);
    await expect(verifier.verifyDetached(data, sig)).resolves.toBe(true);
  });

  it('rejects changed data', async () => {
    const changed = Buffer.from('rvfp-patch-payloaD');
    await expect(verifier.verifyPatch(changed, sig)).resolves.toBe(false);
    await expect(verifier.verifyDetached(changed, sig)).resolves.toBe(false);
  });

  it('rejects a different public key', async () => {
    const other = new RvfaVerifier(otherKp.publicKey);
    await expect(other.verifyPatch(data, sig)).resolves.toBe(false);
    await expect(other.verifyDetached(data, sig)).resolves.toBe(false);
  });

  it('rejects a flipped signature byte', async () => {
    const flipped = (parseInt(sig[0], 16) ^ 1).toString(16) + sig.slice(1);
    await expect(verifier.verifyPatch(data, flipped)).resolves.toBe(false);
  });

  it.each(['', 'zz', 'abc', 'not-hex', '0'.repeat(128)])(
    'returns false, without throwing, for malformed hex %j',
    async (bad) => {
      await expect(verifier.verifyPatch(data, bad)).resolves.toBe(false);
      await expect(verifier.verifyDetached(data, bad)).resolves.toBe(false);
    },
  );

  it('current behaviour: hex decoding stops at the first non-hex character, so trailing garbage still verifies', async () => {
    await expect(verifier.verifyPatch(data, `${sig}zz`)).resolves.toBe(true);
    await expect(verifier.verifyPatch(data, `${sig}0`)).resolves.toBe(true);
    await expect(verifier.verifyDetached(data, sig.toUpperCase())).resolves.toBe(true);
  });

  it('current behaviour: a non-string signature rejects (no try/catch)', async () => {
    await expect(verifier.verifyPatch(data, undefined as unknown as string)).rejects.toThrow(TypeError);
    await expect(verifier.verifyDetached(data, null as unknown as string)).rejects.toThrow(TypeError);
  });

  it('current behaviour: a signSections signature does not verify with verifyDetached', async () => {
    // signSections signs the raw 32-byte hash; verifyDetached hashes its input first.
    const footer = Buffer.alloc(32, 0xab);
    const sectionSig = await new RvfaSigner(kp.privateKey).signSections(footer);
    await expect(verifier.verifyDetached(footer, sectionSig)).resolves.toBe(false);
  });

  it('signSections rejects input that is not 32 bytes', async () => {
    await expect(new RvfaSigner(kp.privateKey).signSections(Buffer.alloc(31)))
      .rejects.toThrow('Footer hash must be 32 bytes, got 31');
  });
});
