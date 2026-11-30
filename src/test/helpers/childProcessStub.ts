/**
 * Makes `child_process.spawn` swappable for the modules under test.
 *
 * Importing this file installs a CommonJS loader hook that hands out a facade of
 * `child_process`; until a test calls `onSpawn`, every call goes to the real thing.
 * Import it *before* the module under test, so that module picks up the facade.
 */
import { interceptRequire, realRequire } from './loaderHook';

type ChildProcessModule = typeof import('child_process');
type SpawnFn = ChildProcessModule['spawn'];

let override: SpawnFn | undefined;

/** Routes `spawn` to `fn`; pass `undefined` to restore the real one. */
export function onSpawn(fn: SpawnFn | undefined): void {
  override = fn;
}

/** A spawn stub that records its calls and returns a fake process. */
export class FakeChild {
  private readonly handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  killed = false;

  on(event: string, handler: (...args: unknown[]) => void): this {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
    return this;
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  /** Fires an event on the fake process, as Node would. */
  emit(event: string, ...args: unknown[]): void {
    (this.handlers.get(event) ?? []).forEach((h) => h(...args));
  }
}

export interface Spawned {
  file: string;
  args: string[];
  child: FakeChild;
}

/** Installs a recording `spawn` and returns the list it fills. */
export function recordSpawns(): Spawned[] {
  const spawns: Spawned[] = [];
  onSpawn(((file: string, args: string[]) => {
    const child = new FakeChild();
    spawns.push({ file, args, child });
    return child;
  }) as unknown as SpawnFn);
  return spawns;
}

const facade = new Proxy(realRequire<ChildProcessModule>('child_process'), {
  get(target, property, receiver) {
    return property === 'spawn' && override ? override : Reflect.get(target, property, receiver);
  },
});

interceptRequire('child_process', () => facade);
interceptRequire('node:child_process', () => facade);
