import * as fs from 'fs';
import * as assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import * as os from 'os';
import * as path from 'path';
import type * as vscode from 'vscode';
import { onSpawn, recordSpawns, Spawned } from './helpers/childProcessStub';
import { AudioPlayer, AudioSettings, commandsFor } from '../audio';

const log = (): vscode.OutputChannel & { lines: string[] } => {
  const lines: string[] = [];
  return { lines, appendLine: (line: string) => void lines.push(line) } as unknown as vscode.OutputChannel & {
    lines: string[];
  };
};

const settings = (over: Partial<AudioSettings> = {}): AudioSettings => ({ enabled: true, volume: 70, ...over });

function dirWith(...files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawaii-audio-'));
  for (const file of files) {
    fs.writeFileSync(path.join(dir, file), '');
  }
  return dir;
}

describe('commandsFor', () => {
  it('uses afplay with a 0..1 volume on macOS', () => {
    assert.deepEqual(commandsFor('darwin', '/s/error-1.wav', 0.7), [
      { file: 'afplay', args: ['-v', '0.70', '/s/error-1.wav'] },
    ]);
  });

  it('uses paplay on Linux and keeps aplay as a fallback', () => {
    const [primary, fallback] = commandsFor('linux', '/s/error-1.wav', 0.7);
    assert.deepEqual(primary, { file: 'paplay', args: ['--volume=45875', '/s/error-1.wav'] });
    assert.deepEqual(fallback, { file: 'aplay', args: ['-q', '/s/error-1.wav'] });
    assert.deepEqual(commandsFor('freebsd', '/s/a.wav', 1)[0].args, ['--volume=65536', '/s/a.wav']);
  });

  it('uses PowerShell on Windows and escapes single quotes in the path', () => {
    const [command] = commandsFor('win32', "C:\\it's\\error.wav", 0.5);
    assert.equal(command.file, 'powershell.exe');
    assert.deepEqual(command.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
    assert.equal(command.args[3], "(New-Object System.Media.SoundPlayer 'C:\\it''s\\error.wav').PlaySync()");
  });

  it('has no command for an unsupported platform', () => {
    assert.deepEqual(commandsFor('aix', '/s/a.wav', 1), []);
  });
});

describe('AudioPlayer', () => {
  let spawns: Spawned[];
  let channel: ReturnType<typeof log>;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

  const setPlatform = (value: NodeJS.Platform) =>
    Object.defineProperty(process, 'platform', { value, configurable: true });

  beforeEach(() => {
    channel = log();
    setPlatform('darwin');
    spawns = recordSpawns();
  });

  afterEach(() => {
    onSpawn(undefined);
    mock.restoreAll();
    Object.defineProperty(process, 'platform', platform);
  });

  it('plays nothing when sound is off or muted', () => {
    const player = new AudioPlayer(dirWith('error-1.wav'), channel);
    player.play('error', settings({ enabled: false }));
    player.play('error', settings({ volume: 0 }));
    assert.deepEqual(spawns, []);
  });

  it('plays the bundled sound whose name starts with the requested one', () => {
    mock.method(Math, 'random', () => 0);
    const bundled = dirWith('error-1.wav', 'error-2.wav', 'warning-1.wav', 'test-1.wav');
    new AudioPlayer(bundled, channel).play('warning', settings());
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].file, 'afplay');
    assert.deepEqual(spawns[0].args, ['-v', '0.70', path.join(bundled, 'warning-1.wav')]);
  });

  it('prefers the user folder over the bundled sounds', () => {
    const bundled = dirWith('error-1.wav');
    const user = dirWith('error-mine.wav');
    new AudioPlayer(bundled, channel).play('error', settings({ directory: user }));
    assert.equal(spawns[0].args[2], path.join(user, 'error-mine.wav'));
  });

  it('plays any available .wav when nothing matches the name', () => {
    const bundled = dirWith('error-1.wav');
    new AudioPlayer(bundled, channel).play('nosuchsound', settings());
    assert.equal(spawns[0].args[2], path.join(bundled, 'error-1.wav'));
  });

  it('looks for a voice line in the user folder, then the character, then the bundle', () => {
    const bundled = dirWith('error-1.wav', 'voice-0.wav');
    const character = dirWith('voice-0.wav', 'voice-1.wav');
    const user = dirWith('voice-0.wav');

    const player = new AudioPlayer(bundled, channel);
    player.play('error', settings({ directory: user }), 'voice-0', character);
    assert.equal(spawns[0].args[2], path.join(user, 'voice-0.wav'));

    player.play('error', settings({ directory: dirWith() }), 'voice-1', character);
    assert.equal(spawns[1].args[2], path.join(character, 'voice-1.wav'));

    player.play('error', settings(), 'voice-0');
    assert.equal(spawns[2].args[2], path.join(bundled, 'voice-0.wav'));
  });

  it('matches a voice file exactly, ignoring case', () => {
    const character = dirWith('Voice-3.WAV', 'voice-30.wav');
    new AudioPlayer(dirWith('error-1.wav'), channel).play('error', settings(), 'voice-3', character);
    assert.equal(spawns[0].args[2], path.join(character, 'Voice-3.WAV'));
  });

  it('falls back to the plain sound when the voice line is missing', () => {
    const bundled = dirWith('error-1.wav');
    new AudioPlayer(bundled, channel).play('error', settings(), 'voice-42', dirWith());
    assert.equal(spawns[0].args[2], path.join(bundled, 'error-1.wav'));
  });

  it('logs and plays nothing when there is no .wav at all', () => {
    new AudioPlayer(dirWith(), channel).play('error', settings());
    assert.deepEqual(spawns, []);
    assert.deepEqual(channel.lines, ['[audio] no .wav found for "error"']);
  });

  it('survives a missing sounds folder', () => {
    new AudioPlayer(path.join(os.tmpdir(), 'kawaii-no-such-dir'), channel).play('error', settings());
    assert.deepEqual(spawns, []);
  });

  it('stops the previous sound before starting a new one', () => {
    const player = new AudioPlayer(dirWith('error-1.wav'), channel);
    player.play('error', settings());
    player.play('error', settings());
    assert.equal(spawns[0].child.killed, true);
    assert.equal(spawns[1].child.killed, false);
    player.dispose();
    assert.equal(spawns[1].child.killed, true);
  });

  it('does not kill a process that already exited', () => {
    const player = new AudioPlayer(dirWith('error-1.wav'), channel);
    player.play('error', settings());
    spawns[0].child.emit('exit', 0, null);
    player.play('error', settings());
    assert.equal(spawns[0].child.killed, false);
  });

  it('tries the fallback player when the first one is not installed', () => {
    setPlatform('linux');
    new AudioPlayer(dirWith('error-1.wav'), channel).play('error', settings());
    assert.equal(spawns[0].file, 'paplay');
    spawns[0].child.emit('error', Object.assign(new Error('spawn paplay ENOENT'), { code: 'ENOENT' }));
    assert.equal(spawns.length, 2);
    assert.equal(spawns[1].file, 'aplay');
    assert.deepEqual(channel.lines, ['[audio] paplay not found, trying aplay']);
  });

  it('logs an error that is not a missing binary, without retrying', () => {
    new AudioPlayer(dirWith('error-1.wav'), channel).play('error', settings());
    spawns[0].child.emit('error', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    assert.equal(spawns.length, 1);
    assert.deepEqual(channel.lines, ['[audio] afplay failed: EACCES']);
  });

  it('logs a non-zero exit code but stays quiet about a kill', () => {
    const player = new AudioPlayer(dirWith('error-1.wav'), channel);
    player.play('error', settings());
    spawns[0].child.emit('exit', 1, null);
    player.play('error', settings());
    spawns[1].child.emit('exit', null, 'SIGTERM');
    assert.deepEqual(channel.lines, ['[audio] afplay exited with code 1']);
  });

  it('reports a platform it cannot play on', () => {
    setPlatform('android' as NodeJS.Platform);
    new AudioPlayer(dirWith('error-1.wav'), channel).play('error', settings());
    assert.deepEqual(spawns, []);
    assert.deepEqual(channel.lines, ['[audio] unsupported platform: android']);
  });

  it('clamps the volume it passes to the player', () => {
    new AudioPlayer(dirWith('error-1.wav'), channel).play('error', settings({ volume: 250 }));
    assert.equal(spawns[0].args[1], '1.00');
  });
});
