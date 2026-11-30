import * as assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Diagnostic, DiagnosticSeverity, Range, resetVscode, sendDapMessage, Uri, vscodeState } from './helpers/vscodeStub';
import { DebugDetector } from '../detectors/debugDetector';
import { DiagnosticsDetector } from '../detectors/diagnosticsDetector';
import { TaskDetector } from '../detectors/taskDetector';
import { TerminalDetector } from '../detectors/terminalDetector';
import type { Detector } from '../detectors/detector';
import type { ErrorEvent } from '../types';

const error = (line: number, message: string) => new Diagnostic(new Range(line, 0), message, DiagnosticSeverity.Error);
const warning = (line: number, message: string) =>
  new Diagnostic(new Range(line, 0), message, DiagnosticSeverity.Warning);

/** Collects everything a detector emits. */
function collect(detector: Detector): ErrorEvent[] {
  const events: ErrorEvent[] = [];
  detector.onError((e) => events.push(e));
  return events;
}

let open: Detector[] = [];

function track<T extends Detector>(detector: T): T {
  open.push(detector);
  return detector;
}

beforeEach(() => {
  resetVscode();
});

afterEach(() => {
  open.forEach((d) => d.dispose());
  open = [];
  mock.timers.reset();
});

describe('DiagnosticsDetector', () => {
  const file = Uri.file('/ws/fake.ts');
  const other = Uri.file('/ws/other.ts');

  it('treats the errors present at startup as the baseline', () => {
    vscodeState().diagnostics.seed(file, [error(4, 'old')]);
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [error(4, 'old')]);
    assert.deepEqual(events, []);
  });

  it('reports a new error as file:line message', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [error(4, "Cannot find name 'foo'\nsecond line")]);
    assert.deepEqual(events, [
      { source: 'diagnostics', severity: 'error', message: "fake.ts:5 Cannot find name 'foo'" },
    ]);
  });

  it('ignores warnings', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [warning(1, 'just a warning')]);
    assert.deepEqual(events, []);
  });

  it('stays quiet when the error count does not grow', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [error(4, 'first')]);
    assert.equal(events.length, 1);
    // A different error, but still only one: nothing new to shout about.
    vscodeState().diagnostics.set(file, [error(9, 'second')]);
    assert.equal(events.length, 1);
  });

  it('re-arms after the errors are fixed', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [error(4, 'boom')]);
    vscodeState().diagnostics.set(file, []);
    assert.equal(events.length, 1);
    vscodeState().diagnostics.set(file, [error(4, 'boom')]);
    assert.equal(events.length, 2);
  });

  it('sums the errors of every file in one change event', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.setMany([
      [file, [error(0, 'a')]],
      [other, [error(1, 'b')]],
    ]);
    assert.equal(events.length, 1);
    assert.equal(events[0].message, 'fake.ts:1 a');
  });

  it('falls back to a count when the extra error is a duplicate', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(file, [error(4, 'same')]);
    vscodeState().diagnostics.set(file, [error(4, 'same'), error(4, 'same')]);
    assert.equal(events.length, 2);
    assert.equal(events[1].message, 'Ошибок: 2');
  });

  it('names the file of a non-file uri too', () => {
    const events = collect(track(new DiagnosticsDetector({ onlyOnSave: false })));
    vscodeState().diagnostics.set(Uri.parse('untitled://Untitled-1'), [error(0, 'oops')]);
    assert.equal(events[0].message, 'Untitled-1:1 oops');
  });

  it('stops listening after dispose', () => {
    const detector = new DiagnosticsDetector({ onlyOnSave: false });
    const events = collect(detector);
    detector.dispose();
    vscodeState().diagnostics.set(file, [error(4, 'boom')]);
    assert.deepEqual(events, []);
  });

  describe('onlyOnSave', () => {
    beforeEach(() => {
      mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    });

    it('ignores errors that appear without a save', () => {
      const events = collect(track(new DiagnosticsDetector({ onlyOnSave: true })));
      vscodeState().diagnostics.set(file, [error(4, 'boom')]);
      assert.deepEqual(events, []);
    });

    it('reports errors on save and for the three seconds after it', () => {
      const events = collect(track(new DiagnosticsDetector({ onlyOnSave: true })));
      // The error is already in Problems when the save arrives.
      vscodeState().diagnostics.seed(file, [error(4, 'boom')]);
      vscodeState().onDidSaveTextDocument.fire({ uri: file });
      assert.equal(events.length, 1);
      assert.equal(events[0].message, 'fake.ts:5 boom');

      // A slow language server reports a second error 2s later: still the save's doing.
      mock.timers.tick(2000);
      vscodeState().diagnostics.set(file, [error(4, 'boom'), error(7, 'late')]);
      assert.equal(events.length, 2);
      assert.equal(events[1].message, 'fake.ts:8 late');

      // Past the window: not news any more.
      mock.timers.tick(2000);
      vscodeState().diagnostics.set(file, [error(4, 'boom'), error(7, 'late'), error(9, 'later')]);
      assert.equal(events.length, 2);
    });
  });
});

describe('TaskDetector', () => {
  it('reports a task that exits with a non-zero code', () => {
    const events = collect(track(new TaskDetector()));
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'build' } }, exitCode: 3 });
    assert.deepEqual(events, [
      { source: 'task', severity: 'error', message: 'Задача «build» завершилась с кодом 3' },
    ]);
  });

  it('ignores a successful task and one with no exit code', () => {
    const events = collect(track(new TaskDetector()));
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'ok' } }, exitCode: 0 });
    vscodeState().onDidEndTaskProcess.fire({ execution: { task: { name: 'unknown' } }, exitCode: undefined });
    assert.deepEqual(events, []);
  });
});

describe('TerminalDetector', () => {
  const end = (exitCode: number | undefined, commandLine: string, terminalName = 'zsh') =>
    vscodeState().onDidEndTerminalShellExecution.fire({
      exitCode,
      execution: { commandLine: { value: commandLine } },
      terminal: { name: terminalName },
    });

  it('reports a failed command', () => {
    const events = collect(track(new TerminalDetector({ ignoreExitCodes: [130] })));
    end(7, '  npm run build  ');
    assert.deepEqual(events, [{ source: 'terminal', severity: 'error', message: '$ npm run build → код 7' }]);
  });

  it('ignores success, missing codes and the configured codes', () => {
    const events = collect(track(new TerminalDetector({ ignoreExitCodes: [130, 2] })));
    end(0, 'true');
    end(undefined, 'no shell integration');
    end(130, 'sleep 100');
    end(2, 'grep nothing');
    assert.deepEqual(events, []);
  });

  it('falls back to the terminal name when the command line is empty', () => {
    const events = collect(track(new TerminalDetector({ ignoreExitCodes: [] })));
    end(1, '   ', 'bash');
    assert.equal(events[0].message, '$ bash → код 1');
  });

  it('truncates a very long command line to 120 characters', () => {
    const events = collect(track(new TerminalDetector({ ignoreExitCodes: [] })));
    end(1, 'x'.repeat(500));
    const command = events[0].message.replace(/^\$ /, '').replace(/ → код 1$/, '');
    assert.equal(command.length, 120);
    assert.ok(command.endsWith('…'));
  });
});

describe('DebugDetector', () => {
  it('reports a stop on an exception, preferring text over description', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'stopped', body: { reason: 'exception', text: 'Error: boom', description: 'Paused' } }, 'node');
    assert.deepEqual(events, [{ source: 'debug', severity: 'error', message: 'node: Error: boom' }]);
  });

  it('falls back to the description, then to a generic word', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'stopped', body: { reason: 'exception', description: 'Paused on exception' } });
    sendDapMessage({ type: 'event', event: 'stopped', body: { reason: 'exception' } });
    assert.deepEqual(
      events.map((e) => e.message),
      ['session: Paused on exception', 'session: Исключение'],
    );
  });

  it('ignores a stop that is not an exception', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'stopped', body: { reason: 'breakpoint' } });
    assert.deepEqual(events, []);
  });

  it('reports a non-zero exit from the exited event', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'exited', body: { exitCode: 2 } }, 'run');
    assert.deepEqual(events, [
      { source: 'debug', severity: 'error', message: 'run: программа завершилась с кодом 2' },
    ]);
  });

  it('ignores a clean exit', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'exited', body: { exitCode: 0 } });
    assert.deepEqual(events, []);
  });

  it('parses the exit code js-debug only prints as output', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'output', body: { category: 'console', output: 'Process exited with code 1\n' } }, 'node');
    sendDapMessage({ type: 'event', event: 'output', body: { category: 'console', output: 'Process exited with code -1\n' } }, 'node');
    assert.deepEqual(
      events.map((e) => e.message),
      ['node: программа завершилась с кодом 1', 'node: программа завершилась с кодом -1'],
    );
  });

  it('ignores other output and unrelated messages', () => {
    const events = collect(track(new DebugDetector()));
    sendDapMessage({ type: 'event', event: 'output', body: { output: 'Process exited with code 0\n' } });
    sendDapMessage({ type: 'event', event: 'output', body: { output: 'hello from the program\n' } });
    sendDapMessage({ type: 'response', command: 'stackTrace' });
    sendDapMessage({ type: 'event', event: 'terminated' });
    sendDapMessage(undefined);
    assert.deepEqual(events, []);
  });

  it('unregisters its tracker factory on dispose', () => {
    const detector = new DebugDetector();
    assert.equal(vscodeState().trackerFactories.length, 1);
    detector.dispose();
    assert.equal(vscodeState().trackerFactories.length, 0);
  });
});
