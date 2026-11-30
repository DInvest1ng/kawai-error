/**
 * One hook into Node's CommonJS loader, shared by the test stubs.
 *
 * It lets a test hand a fake module to code that does `require('vscode')` or
 * `require('child_process')`. Patching `Module._load` is the only way in: the modules
 * under test capture their dependency when they are first loaded, so the override has to
 * be in place *before* they are required.
 */

type Loader = {
  _load(request: string, parent: unknown, isMain: boolean): unknown;
};

/** `module.constructor` is the CommonJS `Module` class; importing it would copy its exports. */
const loader = module.constructor as unknown as Loader;
const originalLoad = loader._load;
const overrides = new Map<string, () => unknown>();

loader._load = function (request: string, parent: unknown, isMain: boolean): unknown {
  const override = overrides.get(request);
  return override ? override() : originalLoad.call(this, request, parent, isMain);
};

/** Serves `exports()` to everything that requires `request` from now on. */
export function interceptRequire(request: string, exports: () => unknown): void {
  overrides.set(request, exports);
}

/** Loads a module as if nothing had been intercepted. */
export function realRequire<T>(request: string): T {
  return originalLoad.call(module, request, module, false) as T;
}
