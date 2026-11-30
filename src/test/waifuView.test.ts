import * as fs from 'fs';
import * as assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import * as os from 'os';
import * as path from 'path';
import { FakeView } from './helpers/fakeWebview';
import { resetVscode, Uri, vscodeState } from './helpers/vscodeStub';
import type * as vscode from 'vscode';
import type { Character } from '../characters';
import type { Reaction } from '../reaction';
import { ViewState, WaifuViewProvider } from '../waifuView';

const extensionRoot = path.resolve(__dirname, '../..');

/** A character pack on disk with the given sprite files. */
function pack(id: string, sprites: string[]): Character {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kawaii-view-${id}-`));
  sprites.forEach((s) => fs.writeFileSync(path.join(dir, s), ''));
  return { id, name: id, dir, phrases: ['ня'], testPhrase: 'тест', errorEmotions: ['worried'] };
}

const reaction = (over: Partial<Reaction> = {}): Reaction => ({
  phrase: 'Хозяин, ошибка!',
  emotion: 'worried',
  sound: 'error',
  source: 'diagnostics',
  detail: 'main.ts:3 oops',
  count: 1,
  ...over,
});

/** A provider wired to a mutable state, plus a resolved fake view. */
function setup(state: Partial<ViewState> = {}) {
  const current: ViewState = { characters: [], ...state };
  const provider = new WaifuViewProvider(Uri.file(extensionRoot) as unknown as vscode.Uri, () => current);
  const view = new FakeView();
  return { provider, view, state: current, resolve: () => provider.resolveWebviewView(view as unknown as vscode.WebviewView) };
}

describe('WaifuViewProvider', () => {
  beforeEach(() => {
    resetVscode();
  });

  it('renders the template with every placeholder filled in', () => {
    const { view, resolve } = setup();
    resolve();
    assert.equal(view.webview.options.enableScripts, true);
    assert.ok(!/\{\{\w+\}\}/.test(view.webview.html), 'a placeholder was left unreplaced');
    assert.match(view.webview.html, /img-src vscode-webview:\/\/test/);
    assert.match(view.webview.html, /href="webview:.*webview\.css"/);
    assert.match(view.webview.html, /src="webview:.*webview\.js"/);
    const nonce = /nonce-([A-Za-z0-9]+)/.exec(view.webview.html)?.[1];
    assert.equal(nonce?.length, 32);
    assert.match(view.webview.html, new RegExp(`<script nonce="${nonce}"`));
  });

  it('gives every render a fresh nonce', () => {
    const { view, resolve } = setup();
    resolve();
    const first = view.webview.html;
    resolve();
    assert.notEqual(view.webview.html, first);
  });

  it('allows the media folder and, when set, the user sprite folder as resources', () => {
    const { view, state, provider, resolve } = setup();
    resolve();
    assert.deepEqual(
      view.webview.options.localResourceRoots?.map((u) => u.fsPath),
      [path.join(extensionRoot, 'media')],
    );
    state.spritesDirectory = '/tmp/my-sprites';
    provider.refresh();
    assert.deepEqual(
      view.webview.options.localResourceRoots?.map((u) => u.fsPath),
      [path.join(extensionRoot, 'media'), '/tmp/my-sprites'],
    );
  });

  it('holds a reaction back until the page says it is ready', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    await provider.show(reaction(), { durationMs: 6000, reveal: false });
    assert.deepEqual(view.webview.types, [], 'posted before the page was ready');

    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.types, ['init', 'react']);
    assert.deepEqual(view.webview.posted[1], { type: 'react', reaction: reaction(), durationMs: 6000 });
  });

  it('keeps only the latest held reaction', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    await provider.show(reaction({ phrase: 'первая' }), { durationMs: 1000, reveal: false });
    await provider.show(reaction({ phrase: 'вторая' }), { durationMs: 2000, reveal: false });
    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.types, ['init', 'react']);
    assert.equal((view.webview.posted[1].reaction as Reaction).phrase, 'вторая');
  });

  it('posts straight away once the page is ready', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    view.webview.receive({ type: 'ready' });
    await provider.show(reaction(), { durationMs: 6000, reveal: false });
    assert.deepEqual(view.webview.types, ['init', 'react']);
  });

  it('reveals a hidden view before showing a reaction', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    view.visible = false;
    await provider.show(reaction(), { durationMs: 6000, reveal: true });
    assert.equal(view.showCalls, 1);
    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.types, ['init', 'react']);
  });

  it('creates the view with the focus command when it has never been resolved', async () => {
    const { provider } = setup();
    vscodeState().activeTextEditor = { document: {} };
    await provider.show(reaction(), { durationMs: 6000, reveal: true });
    assert.deepEqual(
      vscodeState().executed.map((e) => e.command),
      ['kawaiiError.view.focus', 'workbench.action.focusActiveEditorGroup'],
    );
  });

  it('does not steal focus back when no editor had it', async () => {
    const { provider } = setup();
    await provider.openPicker();
    assert.deepEqual(
      vscodeState().executed.map((e) => e.command),
      ['kawaiiError.view.focus'],
    );
  });

  it('opens the carousel once the page is ready', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    await provider.openPicker();
    assert.deepEqual(view.webview.types, []);
    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.types, ['init', 'openPicker']);
  });

  it('reports the sprite the page has shown', () => {
    const { provider, view, resolve } = setup();
    const shown: unknown[] = [];
    provider.onDidShow((e) => shown.push(e));
    resolve();
    view.webview.receive({ type: 'shown', sprite: 'happy', loaded: true });
    assert.deepEqual(shown, [{ sprite: 'happy', loaded: true }]);
  });

  it('reports the character picked in the carousel', () => {
    const { provider, view, resolve } = setup();
    const picked: string[] = [];
    provider.onDidSelectCharacter((id) => picked.push(id));
    resolve();
    view.webview.receive({ type: 'select', id: 'kurilov' });
    assert.deepEqual(picked, ['kurilov']);
  });

  it('sends the characters again on update, and only when the page is ready', () => {
    const { provider, view, resolve } = setup();
    provider.update();
    resolve();
    provider.update();
    assert.deepEqual(view.webview.types, []);
    view.webview.receive({ type: 'ready' });
    provider.update();
    assert.deepEqual(view.webview.types, ['init', 'init']);
  });

  it('keeps a hidden page alive: the view is registered with retainContextWhenHidden', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    view.webview.receive({ type: 'ready' });
    view.hide();
    await provider.show(reaction(), { durationMs: 6000, reveal: false });
    assert.deepEqual(
      view.webview.types,
      ['init', 'visibility', 'react'],
      'the page survives a panel tab change',
    );
  });

  it('tells the page when the panel tab hides and shows it again', () => {
    const { view, resolve } = setup();
    resolve();
    view.webview.receive({ type: 'ready' });
    view.setVisible(false);
    view.setVisible(true);
    assert.deepEqual(view.webview.posted.slice(1), [
      { type: 'visibility', visible: false },
      { type: 'visibility', visible: true },
    ]);
  });

  it('says nothing to a page that is not ready yet', () => {
    const { view, resolve } = setup();
    resolve();
    view.setVisible(false);
    assert.deepEqual(view.webview.types, []);
  });

  it('waits for a new ready after the page is reloaded', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    view.webview.receive({ type: 'ready' });
    provider.refresh();
    await provider.show(reaction(), { durationMs: 6000, reveal: false });
    assert.deepEqual(view.webview.types, ['init'], 'posted to a page that is still reloading');
    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.types, ['init', 'init', 'react']);
  });

  it('forgets the view when it is disposed', async () => {
    const { provider, view, resolve } = setup();
    resolve();
    view.webview.receive({ type: 'ready' });
    view.destroy();
    await provider.show(reaction(), { durationMs: 6000, reveal: true });
    // No view left: it has to be re-created through the focus command.
    assert.deepEqual(
      vscodeState().executed.map((e) => e.command),
      ['kawaiiError.view.focus'],
    );
    assert.equal(view.showCalls, 0);
  });

  it('describes every character with its sprites, the user folder overriding only the current one', () => {
    const natsuki = pack('natsuki', ['idle.png', 'happy.gif']);
    const kurilov = pack('kurilov', ['idle.png', 'angry.png']);
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawaii-user-sprites-'));
    fs.writeFileSync(path.join(userDir, 'idle.webp'), '');

    const { view, resolve } = setup({
      characters: [natsuki, kurilov],
      current: natsuki,
      spritesDirectory: userDir,
    });
    resolve();
    view.webview.receive({ type: 'ready' });
    const init = view.webview.posted[0] as {
      current: string;
      characters: { id: string; name: string; sprites: Record<string, string> }[];
    };

    assert.equal(init.current, 'natsuki');
    assert.deepEqual(
      init.characters.map((c) => c.id),
      ['natsuki', 'kurilov'],
    );
    assert.equal(init.characters[0].sprites.idle, `webview:${path.join(userDir, 'idle.webp')}`);
    assert.equal(init.characters[0].sprites.happy, `webview:${path.join(natsuki.dir, 'happy.gif')}`);
    assert.equal(init.characters[0].sprites.angry, undefined);
    // Kurilov keeps his own idle: the user folder belongs to the chosen character.
    assert.equal(init.characters[1].sprites.idle, `webview:${path.join(kurilov.dir, 'idle.png')}`);
    assert.equal(init.characters[1].sprites.angry, `webview:${path.join(kurilov.dir, 'angry.png')}`);
  });

  it('reports no current character when there is none', () => {
    const { view, resolve } = setup({ characters: [] });
    resolve();
    view.webview.receive({ type: 'ready' });
    assert.deepEqual(view.webview.posted[0], { type: 'init', characters: [], current: '' });
  });

  it('drops its listeners on dispose', () => {
    const { provider, view, resolve } = setup();
    const shown: unknown[] = [];
    provider.onDidShow((e) => shown.push(e));
    resolve();
    provider.dispose();
    view.webview.receive({ type: 'shown', sprite: 'happy', loaded: true });
    assert.deepEqual(shown, []);
  });
});
