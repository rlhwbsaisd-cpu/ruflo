/**
 * Shape check for the optional @ruvector packages the bridges import.
 *
 * A package that resolves is not necessarily the module a bridge expects: `@ruvector/sona`
 * exports a `SonaEngine` class and `@ruvector/learning-wasm` exports MicroLoRA classes, not the
 * functions their bridges call. A bridge uses a loaded package only when it, or its default
 * export, provides every method; otherwise the bridge falls back to its own JS module.
 */

/**
 * The names of T's function members. Data members such as a wasm `memory` are not checked.
 */
export type MethodNames<T> = { [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T] & string;

/**
 * Every method of a bridge's module, as a record so the compiler rejects a missing or extra name.
 */
export type ModuleMethods<T> = Record<MethodNames<T>, true>;

function provides(candidate: unknown, names: readonly string[]): boolean {
  if (typeof candidate !== 'object' || candidate === null) return false;
  // `in` before reading: an export the module lacks is absent, never read.
  return names.every(name => name in candidate && typeof (candidate as Record<string, unknown>)[name] === 'function');
}

/**
 * The loaded package as the bridge's module, or null when it lacks any of `methods`.
 */
export function asBridgeModule<T>(loaded: unknown, methods: ModuleMethods<T>): T | null {
  const names = Object.keys(methods);
  if (provides(loaded, names)) return loaded as T;
  if (typeof loaded === 'object' && loaded !== null && 'default' in loaded) {
    const inner = (loaded as { default: unknown }).default;
    if (provides(inner, names)) return inner as T;
  }
  return null;
}
