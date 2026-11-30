import * as assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { resetVscode, vscodeState } from './helpers/vscodeStub';
import { readConfig, SECTION } from '../config';

function set(key: string, value: unknown): void {
  vscodeState().settings.set(`${SECTION}.${key}`, value);
}

describe('readConfig', () => {
  beforeEach(() => {
    resetVscode();
  });

  it('returns the documented defaults when nothing is configured', () => {
    assert.deepEqual(readConfig(), {
      enabled: true,
      debounceMs: 1500,
      cooldownSeconds: 10,
      displayDuration: 6,
      revealPanel: true,
      phrases: [],
      detectors: { diagnostics: true, tasks: true, terminal: true, debug: true },
      diagnosticsOnlyOnSave: false,
      terminalIgnoreExitCodes: [130],
      character: 'natsuki',
      spritesDirectory: undefined,
      sound: { enabled: true, volume: 70, directory: undefined },
    });
  });

  it('reads the values that are set', () => {
    set('enabled', false);
    set('debounceMs', 300);
    set('cooldownSeconds', 2);
    set('displayDuration', 12);
    set('revealPanel', false);
    set('character', 'kurilov');
    set('diagnostics.onlyOnSave', true);
    set('sound.enabled', false);
    set('sound.volume', 35);
    const config = readConfig();
    assert.deepEqual(
      [config.enabled, config.debounceMs, config.cooldownSeconds, config.displayDuration, config.revealPanel],
      [false, 300, 2, 12, false],
    );
    assert.equal(config.character, 'kurilov');
    assert.equal(config.diagnosticsOnlyOnSave, true);
    assert.deepEqual(config.sound, { enabled: false, volume: 35, directory: undefined });
  });

  it('reads each detector from its own dotted key', () => {
    set('detectors.diagnostics', false);
    set('detectors.terminal', false);
    assert.deepEqual(readConfig().detectors, {
      diagnostics: false,
      tasks: true,
      terminal: false,
      debug: true,
    });
  });

  it('clamps numbers that would break the timers or the player', () => {
    set('debounceMs', -500);
    set('cooldownSeconds', -1);
    set('displayDuration', 0);
    set('sound.volume', 500);
    const low = readConfig();
    assert.deepEqual([low.debounceMs, low.cooldownSeconds, low.displayDuration, low.sound.volume], [0, 0, 1, 100]);

    set('sound.volume', -5);
    assert.equal(readConfig().sound.volume, 0);
  });

  it('keeps only strings in phrases', () => {
    set('phrases', ['Ня!', 42, null, undefined, { text: 'нет' }, 'Ещё']);
    assert.deepEqual(readConfig().phrases, ['Ня!', 'Ещё']);
  });

  it('keeps only whole numbers in terminal.ignoreExitCodes', () => {
    set('terminal.ignoreExitCodes', [130, 1.5, '2', 3, NaN]);
    assert.deepEqual(readConfig().terminalIgnoreExitCodes, [130, 3]);
  });

  it('treats a blank directory as unset and trims the rest', () => {
    set('sound.directory', '   ');
    set('sprites.directory', '  /tmp/sprites  ');
    const config = readConfig();
    assert.equal(config.sound.directory, undefined);
    assert.equal(config.spritesDirectory, '/tmp/sprites');
  });
});
