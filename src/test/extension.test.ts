import * as assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import * as path from 'path';
import { onSpawn, recordSpawns, Spawned } from './helpers/childProcessStub';
import { FakeView } from './helpers/fakeWebview';
import { Diagnostic, DiagnosticSeverity, Range, resetVscode, sendDapMessage, Uri, vscodeState } from './helpers/vscodeStub';
import type * as vscode from 'vscode';
import { activate, deactivate, KawaiiApi } from '../extension';
import type { Reaction } from '../reaction';
import { SECTION } from '../config';
import { WaifuViewProvider } from '../waifuView';

const extensionRoot = path.resolve(__dirname, '../..');

/** Lets the extension's async handlers (config writes) settle. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function set(key: string, value: unknown): void {
  vscodeState().settings.set(`${SECTION}.${key}`, value);
}

describe('activate', () => {
  let spawns: Spawned[];
  let subscriptions: { dispose(): unknown }[];

  /** Activates the extension and collects every reaction it fires. */
  function start(): { api: KawaiiApi; reactions: Reaction[] } {
    subscriptions = [];
    const context = {
      extensionUri: Uri.file(extensionRoot),
      subscriptions,
    } as unknown as vscode.ExtensionContext;
    const api = activate(context);
    const reactions: Reaction[] = [];
    api.onReaction((r) => reactions.push(r));
    return { api, reactions };
  }

  /** Resolves the registered webview provider with a fake view and returns it. */
  function resolveView(): FakeView {
    const provider = vscodeState().webviewProviders.get(WaifuViewProvider.viewId) as WaifuViewProvider;
    assert.ok(provider, 'no webview provider was registered');
    const view = new FakeView();
    provider.resolveWebviewView(view as unknown as vscode.WebviewView);
    view.webview.receive({ type: 'ready' });
    return view;
  }

  const raiseDiagnostic = (message = 'boom') =>
    vscodeState().diagnostics.set(Uri.file('/ws/app.ts'), [
      new Diagnostic(new Range(2, 0), message, DiagnosticSeverity.Error),
    ]);

  beforeEach(() => {
    resetVscode();
    spawns = recordSpawns();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    set('debounceMs', 100);
    set('cooldownSeconds', 0);
  });

  afterEach(() => {
    subscriptions.forEach((d) => d.dispose());
    onSpawn(undefined);
    mock.timers.reset();
    mock.restoreAll();
  });

  it('registers the view, the commands and the output channel', () => {
    start();
    assert.ok(vscodeState().webviewProviders.has(WaifuViewProvider.viewId));
    assert.deepEqual(
      [...vscodeState().commands.keys()].sort(),
      ['kawaiiError.chooseCharacter', 'kawaiiError.testReaction'],
    );
    assert.deepEqual(
      vscodeState().channels.map((c) => c.name),
      ['Kawaii Error'],
    );
  });

  it('registers the view so the panel keeps its page when the tab changes', () => {
    start();
    assert.deepEqual(vscodeState().webviewViewOptions.get(WaifuViewProvider.viewId), {
      webviewOptions: { retainContextWhenHidden: true },
    });
  });

  it('answers the test command with a happy reaction, a voice line and a log entry', () => {
    const { reactions } = start();
    vscodeState().commands.get('kawaiiError.testReaction')!();
    assert.equal(reactions.length, 1);
    assert.deepEqual(
      [reactions[0].source, reactions[0].emotion, reactions[0].voice, reactions[0].phrase],
      ['test', 'happy', 'voice-test', 'Хозяин, это всего лишь проверка~'],
    );
    assert.equal(spawns.length, 1);
    // On Windows the file sits inside the PowerShell script, not in an argument of its own.
    const voiceLine = path.join('characters', 'natsuki', 'voice-test.wav');
    assert.ok(
      spawns[0].args.some((a) => a.includes(voiceLine)),
      `expected Natsuki's voice line, got ${JSON.stringify(spawns[0].args)}`,
    );
    assert.deepEqual(vscodeState().channels[0].lines, ['[test] x1 Kawaii: Test reaction']);
  });

  it('reacts to a new diagnostic once the debounce has passed', () => {
    const { reactions } = start();
    raiseDiagnostic("Cannot find name 'foo'");
    assert.equal(reactions.length, 0);
    mock.timers.tick(100);
    assert.equal(reactions.length, 1);
    assert.deepEqual(
      [reactions[0].source, reactions[0].detail, reactions[0].sound],
      ['diagnostics', "app.ts:3 Cannot find name 'foo'", 'error'],
    );
  });

  it('merges a burst of errors from different detectors into one reaction', () => {
    const { reactions } = start();
    raiseDiagnostic();
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'build' } }, exitCode: 2 });
    mock.timers.tick(100);
    assert.equal(reactions.length, 1);
    assert.equal(reactions[0].count, 2);
    assert.equal(reactions[0].source, 'task', 'the task explains the burst better than the diagnostic');
  });

  it('starts no detectors when the extension is disabled', () => {
    set('enabled', false);
    const { reactions } = start();
    raiseDiagnostic();
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'build' } }, exitCode: 2 });
    sendDapMessage({ type: 'event', event: 'exited', body: { exitCode: 1 } });
    mock.timers.tick(1000);
    assert.deepEqual(reactions, []);
    assert.deepEqual(vscodeState().trackerFactories, []);
  });

  it('starts only the detectors that are turned on', () => {
    set('detectors.debug', false);
    set('detectors.tasks', false);
    const { reactions } = start();
    assert.deepEqual(vscodeState().trackerFactories, [], 'the debug detector should not be registered');
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'build' } }, exitCode: 2 });
    mock.timers.tick(100);
    assert.deepEqual(reactions, []);
    raiseDiagnostic();
    mock.timers.tick(100);
    assert.equal(reactions.length, 1);
  });

  it('honours the terminal exit codes the user ignores', () => {
    set('terminal.ignoreExitCodes', [1]);
    const { reactions } = start();
    vscodeState().onDidEndTerminalShellExecution.fire({
      exitCode: 1,
      execution: { commandLine: { value: 'npm test' } },
      terminal: { name: 'zsh' },
    });
    mock.timers.tick(100);
    assert.deepEqual(reactions, []);
  });

  it('plays the sound of the configured character and nothing when muted', () => {
    set('character', 'kurilov');
    set('sound.enabled', false);
    const { reactions } = start();
    vscodeState().commands.get('kawaiiError.testReaction')!();
    assert.equal(reactions[0].phrase, 'Проверка связи. Всё работает!');
    assert.deepEqual(spawns, []);
  });

  it('applies a changed configuration without restarting', () => {
    const { reactions } = start();
    set('character', 'kurilov');
    set('debounceMs', 500);
    vscodeState().onDidChangeConfiguration.fire({ affectsConfiguration: () => true });

    raiseDiagnostic();
    mock.timers.tick(100);
    assert.equal(reactions.length, 0, 'the new, longer debounce was not applied');
    mock.timers.tick(400);
    assert.equal(reactions.length, 1);
    assert.ok(
      ['Так, ошибка. Разбираемся.', 'Ну и что это такое?', 'Компилятор опять недоволен.', 'Кто это написал?!', 'Опять красное… Ладно.', 'Спокойно, сейчас починим.'].includes(reactions[0].phrase),
      `expected one of Kurilov's lines, got ${reactions[0].phrase}`,
    );
  });

  it('ignores configuration changes in other sections', () => {
    const { reactions } = start();
    set('enabled', false);
    vscodeState().onDidChangeConfiguration.fire({ affectsConfiguration: () => false });
    raiseDiagnostic();
    mock.timers.tick(100);
    assert.equal(reactions.length, 1, 'the detectors should still be running');
  });

  it('uses the user phrases over the character lines', () => {
    set('phrases', ['Моя фраза']);
    const { reactions } = start();
    raiseDiagnostic();
    mock.timers.tick(100);
    assert.deepEqual([reactions[0].phrase, reactions[0].voice], ['Моя фраза', undefined]);
  });

  it('reloads the page when the sprite folder changes, and only re-sends the cards for a new character', () => {
    start();
    const view = resolveView();
    const htmlBefore = view.webview.html;

    set('character', 'kurilov');
    vscodeState().onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.deepEqual(view.webview.types, ['init', 'init'], 'the cards should be re-sent');
    assert.equal(view.webview.html, htmlBefore, 'the page should not be reloaded for a new character');

    set('sprites.directory', '/tmp/my-sprites');
    vscodeState().onDidChangeConfiguration.fire({ affectsConfiguration: () => true });
    assert.notEqual(view.webview.html, htmlBefore, 'the page should be reloaded for a new sprite folder');
    assert.deepEqual(
      view.webview.options.localResourceRoots?.map((u) => u.fsPath),
      [path.join(extensionRoot, 'media'), '/tmp/my-sprites'],
    );
  });

  it('shows the reaction in the panel', async () => {
    start();
    const view = resolveView();
    vscodeState().commands.get('kawaiiError.testReaction')!();
    // show() reveals the panel first, so the post lands a microtask later.
    await settle();
    assert.deepEqual(view.webview.types, ['init', 'react']);
    assert.equal((view.webview.posted[1].reaction as Reaction).emotion, 'happy');
    assert.equal(view.webview.posted[1].durationMs, 6000);
  });

  it('opens the carousel on command', async () => {
    start();
    const view = resolveView();
    await vscodeState().commands.get('kawaiiError.chooseCharacter')!();
    assert.deepEqual(view.webview.types, ['init', 'openPicker']);
  });

  it('saves the character picked in the carousel and greets with his own line', async () => {
    const { reactions } = start();
    const view = resolveView();
    view.webview.receive({ type: 'select', id: 'kurilov' });
    await settle();

    assert.deepEqual(vscodeState().settings.updates, [{ key: 'character', value: 'kurilov', target: 1 }]);
    assert.equal(reactions.length, 1);
    assert.equal(reactions[0].source, 'test');
    assert.equal(reactions[0].phrase, 'Проверка связи. Всё работает!');
    assert.equal(reactions[0].detail, 'Курилов ♡');
  });

  it('greets without saving when the current character is picked again', async () => {
    const { reactions } = start();
    const view = resolveView();
    view.webview.receive({ type: 'select', id: 'natsuki' });
    await settle();
    assert.deepEqual(vscodeState().settings.updates, []);
    assert.equal(reactions.length, 1);
    assert.equal(reactions[0].detail, 'Нацуки ♡');
  });

  it('ignores a character that does not exist', async () => {
    const { reactions } = start();
    const view = resolveView();
    view.webview.receive({ type: 'select', id: 'nobody' });
    await settle();
    assert.deepEqual(vscodeState().settings.updates, []);
    assert.deepEqual(reactions, []);
  });

  it('stops reacting once its subscriptions are disposed', () => {
    const { reactions } = start();
    subscriptions.forEach((d) => d.dispose());
    raiseDiagnostic();
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'build' } }, exitCode: 2 });
    mock.timers.tick(1000);
    assert.deepEqual(reactions, []);
    assert.deepEqual(vscodeState().trackerFactories, []);
  });

  it('deactivates without a word', () => {
    assert.equal(deactivate(), undefined);
  });
});
