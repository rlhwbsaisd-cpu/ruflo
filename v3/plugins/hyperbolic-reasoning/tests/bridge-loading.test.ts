/**
 * Hyperbolic Reasoning Plugin - bridge loading tests
 *
 * Each bridge imports an optional @ruvector package at initialize(). A package is used only when
 * it provides every method the bridge's module has; otherwise the bridge falls back to its own JS
 * module. The package is faked with vi.doMock, so these tests do not depend on what is installed.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { GnnBridge } from '../src/bridges/gnn-bridge.js';
import { HyperbolicBridge } from '../src/bridges/hyperbolic-bridge.js';

interface Bridge {
  initialize(): Promise<void>;
  readonly initialized: boolean;
}

const bridges: Array<{ pkg: string; create: () => Bridge }> = [
  { pkg: '@ruvector/gnn-wasm', create: () => new GnnBridge() },
  { pkg: '@ruvector/hyperbolic-hnsw-wasm', create: () => new HyperbolicBridge() },
];

/** A package with other exports: a class and a wasm init, the shape published @ruvector packages have. */
const OTHER_EXPORTS = { SomeEngine: class SomeEngine {}, default: async () => undefined };

/** The module the bridge chose (the bridges keep it private). */
const moduleOf = (bridge: Bridge) => Reflect.get(bridge, '_module') as Record<string, unknown> | null;
const methodsOf = (module: Record<string, unknown>) => Object.keys(module).filter(name => typeof module[name] === 'function');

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
  await bridge.initialize();
  return moduleOf(bridge)!;
}

/** A fake package with the module's members, each method a new function, so its use can be told apart. */
function fakeOf(module: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(module).map(([name, value]) => [
    name,
    typeof value === 'function' ? (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args) : value,
  ]));
}

/** Names of the methods in `module` that are the very functions `source` provides. */
function sharedMethods(module: Record<string, unknown> | null, source: Record<string, unknown>): string[] {
  const loaded = module ?? {};
  return methodsOf(source).filter(name => name in loaded && loaded[name] === source[name]);
}

afterEach(() => {
  for (const { pkg } of bridges) vi.doUnmock(pkg);
  vi.resetModules();
});

describe.each(bridges)('$pkg bridge', ({ pkg, create }) => {
  it('should fall back to its JS module when the package is missing', async () => {
    const module = await fallbackModule(pkg, create);

    expect(methodsOf(module).length).toBeGreaterThan(0);
  });

  it('should fall back when the package has other exports', async () => {
    fakePackage(pkg, OTHER_EXPORTS);
    const bridge = create();

    await bridge.initialize();

    expect(bridge.initialized).toBe(true);
    const module = moduleOf(bridge)!;
    const missing = methodsOf(await fallbackModule(pkg, create)).filter(name => !(name in module) || typeof module[name] !== 'function');
    expect(missing).toEqual([]);
  });

  it('should fall back when the package lacks one of the methods', async () => {
    const complete = await fallbackModule(pkg, create);
    const [dropped] = methodsOf(complete);
    const partial = fakeOf(Object.fromEntries(Object.entries(complete).filter(([name]) => name !== dropped)));
    fakePackage(pkg, partial);
    const bridge = create();

    await bridge.initialize();

    expect(sharedMethods(moduleOf(bridge), partial)).toEqual([]);
    expect(typeof moduleOf(bridge)![dropped]).toBe('function');
  });

  it('should use a package that provides every method', async () => {
    const complete = await fallbackModule(pkg, create);
    const exports = fakeOf(complete);
    fakePackage(pkg, exports);
    const bridge = create();

    await bridge.initialize();

    expect(bridge.initialized).toBe(true);
    expect(sharedMethods(moduleOf(bridge), exports)).toEqual(methodsOf(complete));
  });

  it('should use the default export when that provides every method', async () => {
    const complete = await fallbackModule(pkg, create);
    const inner = fakeOf(complete);
    fakePackage(pkg, { default: inner });
    const bridge = create();

    await bridge.initialize();

    expect(sharedMethods(moduleOf(bridge), inner)).toEqual(methodsOf(complete));
  });
});
