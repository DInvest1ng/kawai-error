/**
 * A fake `vscode` module for unit tests.
 *
 * Importing this file installs a CommonJS loader hook, so any module that does
 * `require('vscode')` afterwards gets the stub below instead of failing (the real module
 * only exists inside a running VS Code). Import it *before* the module under test:
 *
 * ```ts
 * import { resetVscode, vscode } from './helpers/vscodeStub';
 * import { readConfig } from '../config';
 * ```
 *
 * Only the API surface this extension actually touches is implemented.
 */
import * as path from 'node:path';
import { interceptRequire } from './loaderHook';

type Listener<T> = (e: T) => void;

export class Disposable {
  constructor(private readonly callback: () => void) {}

  dispose(): void {
    this.callback();
  }

  static from(...items: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => items.forEach((i) => i.dispose()));
  }
}

/** Mirrors `vscode.EventEmitter`: `event` is a property, so it can be handed out on its own. */
export class EventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>();
  disposed = false;

  readonly event = (listener: Listener<T>): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => {
      this.listeners.delete(listener);
    });
  };

  get listenerCount(): number {
    return this.listeners.size;
  }

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(startLine: number, startCharacter: number, endLine = startLine, endCharacter = startCharacter) {
    this.start = new Position(startLine, startCharacter);
    this.end = new Position(endLine, endCharacter);
  }
}

export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;

export class Diagnostic {
  constructor(
    readonly range: Range,
    readonly message: string,
    readonly severity: number = DiagnosticSeverity.Error,
  ) {}
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly path: string,
  ) {}

  static file(fsPath: string): Uri {
    return new Uri('file', fsPath);
  }

  static parse(value: string): Uri {
    const [scheme, rest] = value.split('://');
    return new Uri(scheme, rest ?? '');
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    return new Uri(base.scheme, path.join(base.path, ...segments));
  }

  get fsPath(): string {
    return this.path;
  }

  toString(): string {
    return `${this.scheme}://${this.path}`;
  }
}

export interface ConfigUpdate {
  key: string;
  value: unknown;
  target: number | undefined;
}

export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as const;

/** Settings the stubbed `workspace.getConfiguration` serves, keyed `section.key`. */
class Settings {
  readonly values = new Map<string, unknown>();
  readonly updates: ConfigUpdate[] = [];

  set(fullKey: string, value: unknown): void {
    this.values.set(fullKey, value);
  }

  clear(): void {
    this.values.clear();
    this.updates.length = 0;
  }
}

class Diagnostics {
  private readonly byUri = new Map<string, { uri: Uri; list: Diagnostic[] }>();
  readonly onDidChange = new EventEmitter<{ uris: readonly Uri[] }>();

  get(uri?: Uri): Diagnostic[] | [Uri, Diagnostic[]][] {
    if (uri) {
      return this.byUri.get(uri.toString())?.list ?? [];
    }
    return [...this.byUri.values()].map((e) => [e.uri, e.list] as [Uri, Diagnostic[]]);
  }

  /** Replaces a file's diagnostics *without* notifying: used to seed the startup baseline. */
  seed(uri: Uri, list: Diagnostic[]): void {
    if (list.length === 0) {
      this.byUri.delete(uri.toString());
    } else {
      this.byUri.set(uri.toString(), { uri, list });
    }
  }

  /** Replaces a file's diagnostics and fires the change event, as VS Code does. */
  set(uri: Uri, list: Diagnostic[]): void {
    this.seed(uri, list);
    this.onDidChange.fire({ uris: [uri] });
  }

  /** Replaces several files at once, firing a single change event. */
  setMany(entries: [Uri, Diagnostic[]][]): void {
    entries.forEach(([uri, list]) => this.seed(uri, list));
    this.onDidChange.fire({ uris: entries.map(([uri]) => uri) });
  }

  clear(): void {
    this.byUri.clear();
    this.onDidChange.dispose();
  }
}

export interface OutputChannelStub {
  name: string;
  lines: string[];
  appendLine(line: string): void;
  append(value: string): void;
  clear(): void;
  show(): void;
  hide(): void;
  replace(value: string): void;
  dispose(): void;
}

function outputChannel(name: string): OutputChannelStub {
  const lines: string[] = [];
  return {
    name,
    lines,
    appendLine: (line) => void lines.push(line),
    append: (value) => void lines.push(value),
    clear: () => void (lines.length = 0),
    show: () => {},
    hide: () => {},
    replace: () => {},
    dispose: () => {},
  };
}

/** A debug adapter tracker factory registered by `DebugDetector`. */
interface TrackerFactory {
  createDebugAdapterTracker(session: { name: string }): { onDidSendMessage?(message: unknown): void } | undefined;
}

class State {
  readonly settings = new Settings();
  readonly diagnostics = new Diagnostics();
  readonly onDidSaveTextDocument = new EventEmitter<{ uri: Uri }>();
  readonly onDidChangeConfiguration = new EventEmitter<{ affectsConfiguration(section: string): boolean }>();
  readonly onDidEndTaskProcess = new EventEmitter<{ execution: { task: { name: string } }; exitCode?: number }>();
  readonly onDidEndTerminalShellExecution = new EventEmitter<{
    exitCode?: number;
    execution: { commandLine: { value: string } };
    terminal: { name: string };
  }>();
  /** Factories registered through `debug.registerDebugAdapterTrackerFactory`. */
  readonly trackerFactories: TrackerFactory[] = [];
  readonly commands = new Map<string, (...args: unknown[]) => unknown>();
  readonly executed: { command: string; args: unknown[] }[] = [];
  readonly channels: OutputChannelStub[] = [];
  readonly webviewProviders = new Map<string, unknown>();
  /** Третий аргумент registerWebviewViewProvider: { webviewOptions }. */
  readonly webviewViewOptions = new Map<string, unknown>();
  activeTextEditor: unknown = undefined;
}

let state = new State();

/** Fresh event emitters, settings and recorded calls. Call it in `beforeEach`. */
export function resetVscode(): State {
  state.diagnostics.clear();
  state.settings.clear();
  state = new State();
  return state;
}

export function vscodeState(): State {
  return state;
}

/** Sends a DAP message to every registered tracker, as the debug adapter would. */
export function sendDapMessage(message: unknown, sessionName = 'session'): void {
  for (const factory of state.trackerFactories) {
    factory.createDebugAdapterTracker({ name: sessionName })?.onDidSendMessage?.(message);
  }
}

export const vscode = {
  Disposable,
  EventEmitter,
  Position,
  Range,
  Diagnostic,
  DiagnosticSeverity,
  Uri,
  ConfigurationTarget,
  languages: {
    getDiagnostics: (uri?: Uri) => state.diagnostics.get(uri),
    onDidChangeDiagnostics: (listener: Listener<{ uris: readonly Uri[] }>) => state.diagnostics.onDidChange.event(listener),
  },
  workspace: {
    getConfiguration: (section: string) => ({
      get: <T>(key: string, fallback?: T): T | undefined => {
        const value = state.settings.values.get(`${section}.${key}`);
        return (value === undefined ? fallback : value) as T | undefined;
      },
      update: (key: string, value: unknown, target?: number) => {
        state.settings.updates.push({ key, value, target });
        if (value === undefined) {
          state.settings.values.delete(`${section}.${key}`);
        } else {
          state.settings.values.set(`${section}.${key}`, value);
        }
        return Promise.resolve();
      },
    }),
    onDidSaveTextDocument: (listener: Listener<{ uri: Uri }>) => state.onDidSaveTextDocument.event(listener),
    onDidChangeConfiguration: (listener: Listener<{ affectsConfiguration(section: string): boolean }>) =>
      state.onDidChangeConfiguration.event(listener),
  },
  window: {
    get activeTextEditor() {
      return state.activeTextEditor;
    },
    createOutputChannel: (name: string) => {
      const channel = outputChannel(name);
      state.channels.push(channel);
      return channel;
    },
    registerWebviewViewProvider: (id: string, provider: unknown, options?: unknown) => {
      state.webviewProviders.set(id, provider);
      state.webviewViewOptions.set(id, options);
      return new Disposable(() => state.webviewProviders.delete(id));
    },
    onDidEndTerminalShellExecution: (listener: Listener<Parameters<State['onDidEndTerminalShellExecution']['fire']>[0]>) =>
      state.onDidEndTerminalShellExecution.event(listener),
  },
  tasks: {
    onDidEndTaskProcess: (listener: Listener<Parameters<State['onDidEndTaskProcess']['fire']>[0]>) =>
      state.onDidEndTaskProcess.event(listener),
  },
  debug: {
    registerDebugAdapterTrackerFactory: (_selector: string, factory: TrackerFactory) => {
      state.trackerFactories.push(factory);
      return new Disposable(() => {
        const i = state.trackerFactories.indexOf(factory);
        if (i >= 0) {
          state.trackerFactories.splice(i, 1);
        }
      });
    },
  },
  commands: {
    registerCommand: (command: string, callback: (...args: unknown[]) => unknown) => {
      state.commands.set(command, callback);
      return new Disposable(() => state.commands.delete(command));
    },
    executeCommand: (command: string, ...args: unknown[]) => {
      state.executed.push({ command, args });
      return Promise.resolve(undefined);
    },
  },
};

interceptRequire('vscode', () => vscode);
