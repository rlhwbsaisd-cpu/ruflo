/**
 * Cognitive Kernel Plugin - bridge loading tests
 *
 * Each bridge imports an optional @ruvector package at init(). A package is used only when it
 * provides every method the bridge calls; otherwise the bridge falls back to its own JS module.
 * The package is faked with vi.doMock, so these tests do not depend on what is installed.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { CognitiveBridge } from '../src/bridges/cognitive-bridge.js';
import { SonaBridge } from '../src/bridges/sona-bridge.js';

interface Bridge {
  init(): Promise<void>;
  isReady(): boolean;
  getModule(): object | null;
}

const bridges: Array<{ pkg: string; create: () => Bridge }> = [
  { pkg: '@ruvector/cognitum-gate-kernel', create: () => new CognitiveBridge() },
  { pkg: '@ruvector/sona', create: () => new SonaBridge() },
];

/** What a published package exports instead of the bridge's functions (for sona: its real exports). */
const OTHER_EXPORTS: Record<string, Record<string, unknown>> = {
  '@ruvector/sona': { SonaEngine: class SonaEngine {} },
};

function fakePackage(pkg: string, exports: Record<string, unknown> | 'missing') {
  vi.resetModules();
  vi.doMock(pkg, () => {
    if (exports === 'missing') throw new Error(`Cannot find package '${pkg}'`);
    return exports;
  });
}

/** The bridge's own JS module, taken from a bridge whose package is missing. */
async function fallbackModule(pkg: string, create: () => Bridge): Promise<Record<string, unknown>> {
  fakePackage(pkg, 'missing');
  const bridge = create();
  await bridge.init();
  return bridge.getModule() as Record<string, unknown>;
}

/** Names of the methods in `module` that are the very functions `source` provides. */
function sharedMethods(module: object | null, source: Record<string, unknown>): string[] {
  const loaded = (module ?? {}) as Record<string, unknown>;
  return Object.keys(source).filter(name => name in loaded && loaded[name] === source[name]);
}

afterEach(() => {
  for (const { pkg } of bridges) vi.doUnmock(pkg);
  vi.resetModules();
});

describe.each(bridges)('$pkg bridge', ({ pkg, create }) => {
  it('should fall back to its JS module when the package is missing', async () => {
    const module = await fallbackModule(pkg, create);

    expect(Object.keys(module).length).toBeGreaterThan(0);
    for (const method of Object.keys(module)) {
      expect(typeof module[method]).toBe('function');
    }
  });

  it('should fall back when the package has other exports', async () => {
    fakePackage(pkg, OTHER_EXPORTS[pkg] ?? { SomeEngine: class SomeEngine {}, default: async () => undefined });
    const bridge = create();

    await bridge.init();

    expect(bridge.isReady()).toBe(true);
    const module = bridge.getModule() as Record<string, unknown>;
    const missing = Object.keys(await fallbackModule(pkg, create)).filter(name => !(name in module) || typeof module[name] !== 'function');
    expect(missing).toEqual([]);
  });

  it('should fall back when the package lacks one of the methods', async () => {
    const complete = await fallbackModule(pkg, create);
    const [dropped, ...kept] = Object.keys(complete);
    const partial = Object.fromEntries(kept.map(m => [m, complete[m]]));
    fakePackage(pkg, partial);
    const bridge = create();

    await bridge.init();

    expect(sharedMethods(bridge.getModule(), partial)).toEqual([]);
    expect(typeof (bridge.getModule() as Record<string, unknown>)[dropped]).toBe('function');
  });

  it('should use a package that provides every method', async () => {
    const complete = await fallbackModule(pkg, create);
    const exports = { ...complete };
    fakePackage(pkg, exports);
    const bridge = create();

    await bridge.init();

    expect(bridge.isReady()).toBe(true);
    expect(sharedMethods(bridge.getModule(), exports)).toEqual(Object.keys(complete));
  });

  it('should use the default export when that provides every method', async () => {
    const complete = await fallbackModule(pkg, create);
    const inner = { ...complete };
    fakePackage(pkg, { default: inner });
    const bridge = create();

    await bridge.init();

    expect(sharedMethods(bridge.getModule(), inner)).toEqual(Object.keys(complete));
  });
});
