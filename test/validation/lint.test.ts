import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import {
  runLint,
  type LintRunnerAdapter,
  type SpawnOptions,
  type SpawnedChild,
} from '../../infra/lint.js';

interface FakeChildRecord {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
  child: EventEmitter & SpawnedChild;
  stdout: PassThrough;
  stderr: PassThrough;
  killedWith: Array<NodeJS.Signals | undefined>;
}

function createFakeAdapter(env: Record<string, string | undefined> = { PATH: '/usr/bin' }) {
  const spawned: FakeChildRecord[] = [];
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const signalHandlers = new Map<NodeJS.Signals, Set<() => void>>();
  let currentTime = 1000;

  const adapter: LintRunnerAdapter = {
    cwd: '/repo',
    execPath: '/usr/local/bin/node',
    env,
    now: () => {
      currentTime += 25;
      return currentTime;
    },
    writeStdout: (text: string) => {
      stdoutChunks.push(text);
    },
    writeStderr: (text: string) => {
      stderrChunks.push(text);
    },
    registerSignalHandler: (signal, handler) => {
      let handlers = signalHandlers.get(signal);
      if (!handlers) {
        handlers = new Set();
        signalHandlers.set(signal, handlers);
      }
      handlers.add(handler);
      return () => {
        handlers?.delete(handler);
      };
    },
    spawn: (command, args, options) => {
      const emitter = new EventEmitter();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const killedWith: Array<NodeJS.Signals | undefined> = [];

      const child = Object.assign(emitter, {
        stdout,
        stderr,
        kill: (signal?: NodeJS.Signals) => {
          killedWith.push(signal);
          return true;
        },
      }) as EventEmitter & SpawnedChild;

      spawned.push({ command, args, options, child, stdout, stderr, killedWith });
      return child;
    },
  };

  return {
    adapter,
    spawned,
    stdoutChunks,
    stderrChunks,
    signalHandlers,
    emitSignal: (signal: NodeJS.Signals) => {
      for (const handler of signalHandlers.get(signal) ?? []) {
        handler();
      }
    },
  };
}

describe('Parallel Lint Runner (infra/lint.ts)', () => {
  it('launches ESLint directly via Node without a shell and Semgrep concurrently, returning 0 when both pass', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    // Both tools must be spawned immediately before either closes (concurrent, not sequential)
    expect(fake.spawned).toHaveLength(2);

    const eslintCall = fake.spawned[0]!;
    expect(eslintCall.command).toBe('/usr/local/bin/node');
    expect(eslintCall.args).toEqual([path.join('/repo', 'node_modules/eslint/bin/eslint.js'), '.']);
    expect(eslintCall.options.shell).toBe(false);
    expect(eslintCall.options.cwd).toBe('/repo');

    const semgrepCall = fake.spawned[1]!;
    expect(semgrepCall.command).toBe('semgrep');
    expect(semgrepCall.args).toEqual(['scan', '--config', 'semgrep.yml', '--error']);
    expect(semgrepCall.options.shell).toBe(false);
    expect(semgrepCall.options.cwd).toBe('/repo');

    // Close Semgrep first, then ESLint
    semgrepCall.stdout.end();
    semgrepCall.stderr.end();
    semgrepCall.child.emit('close', 0, null);

    eslintCall.stdout.end();
    eslintCall.stderr.end();
    eslintCall.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(0);
    expect(result.results.map((r) => ({ name: r.name, passed: r.passed }))).toEqual([
      { name: 'eslint', passed: true },
      { name: 'semgrep', passed: true },
    ]);
  });

  it('buffers output per tool without interleaving and emits per-tool status and timing', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    // Interleave writes while both processes are running
    semgrepCall!.stderr.write('semgrep line 1\n');
    eslintCall!.stdout.write('eslint line 1\n');
    semgrepCall!.stderr.write('semgrep line 2\n');
    eslintCall!.stdout.write('eslint line 2\n');

    // Nothing should be emitted before both processes finish
    expect(fake.stdoutChunks).toEqual([]);
    expect(fake.stderrChunks).toEqual([]);

    semgrepCall!.stdout.end();
    semgrepCall!.stderr.end();
    semgrepCall!.child.emit('close', 0, null);

    eslintCall!.stdout.end();
    eslintCall!.stderr.end();
    eslintCall!.child.emit('close', 0, null);

    await runPromise;

    const fullStdout = fake.stdoutChunks.join('');
    const fullStderr = fake.stderrChunks.join('');

    expect(fullStdout).toContain('[eslint] PASS');
    expect(fullStdout).toMatch(/\[eslint\] PASS \(\d+ms\)/);
    expect(fullStdout).toContain('eslint line 1\neslint line 2\n');
    expect(fullStdout).toContain('[semgrep] PASS');
    expect(fullStdout).toMatch(/\[semgrep\] PASS \(\d+ms\)/);
    expect(fullStderr).toContain('semgrep line 1\nsemgrep line 2\n');

    // ESLint section header appears before Semgrep section header
    expect(fullStdout.indexOf('[eslint]')).toBeLessThan(fullStdout.indexOf('[semgrep]'));
  });

  it('configures Semgrep with UTF-8 Python env vars and deduplicated PATH handling', async () => {
    const fake = createFakeAdapter({
      Path: `/usr/bin${path.delimiter}/usr/local/bin${path.delimiter}/usr/bin`,
      PATH: `/usr/local/bin${path.delimiter}/opt/semgrep/bin`,
      OTHER_VAR: 'keep-me',
    });
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    const semgrepEnv = semgrepCall!.options.env;

    expect(semgrepEnv.PYTHONUTF8).toBe('1');
    expect(semgrepEnv.PYTHONIOENCODING).toBe('utf-8');
    expect(semgrepEnv.OTHER_VAR).toBe('keep-me');
    expect(Object.prototype.hasOwnProperty.call(semgrepEnv, 'Path')).toBe(false);
    expect(semgrepEnv.PATH).toBe(
      ['/usr/bin', '/usr/local/bin', '/opt/semgrep/bin'].join(path.delimiter)
    );

    eslintCall!.child.emit('close', 0, null);
    semgrepCall!.child.emit('close', 0, null);
    await runPromise;
  });

  it('fails on non-zero exit code while still reporting all tools', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    eslintCall!.stdout.write('src/app.ts:1:1 error\n');
    eslintCall!.child.emit('close', 1, null);

    semgrepCall!.stderr.write('Semgrep OK\n');
    semgrepCall!.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(false);
    expect(result.results[1]?.passed).toBe(true);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] FAIL (exit 1,');
    expect(fullStdout).toContain('src/app.ts:1:1 error\n');
    expect(fullStdout).toContain('[semgrep] PASS');
    expect(fake.stderrChunks.join('')).toContain('Semgrep OK\n');
  });

  it('fails on child spawn error (ENOENT) while still reporting the other tool', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    const enoentError = Object.assign(new Error('spawn semgrep ENOENT'), { code: 'ENOENT' });
    semgrepCall!.child.emit('error', enoentError);
    eslintCall!.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(true);
    expect(result.results[1]?.passed).toBe(false);
    expect(result.results[1]?.error?.message).toContain('ENOENT');

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] PASS');
    expect(fullStdout).toContain('[semgrep] ERROR (spawn semgrep ENOENT,');
    expect(fake.stderrChunks.join('')).toContain('spawn semgrep ENOENT');
  });

  it('fails on signal termination (code === null, signal !== null) while still reporting all tools', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    eslintCall!.child.emit('close', null, 'SIGKILL');
    semgrepCall!.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(false);
    expect(result.results[0]?.signal).toBe('SIGKILL');
    expect(result.results[1]?.passed).toBe(true);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] KILLED (SIGKILL,');
    expect(fullStdout).toContain('[semgrep] PASS');
  });

  it('forwards SIGINT and SIGTERM to active children and unregisters signal handlers on completion', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall] = fake.spawned;
    expect(fake.signalHandlers.get('SIGINT')?.size).toBe(1);
    expect(fake.signalHandlers.get('SIGTERM')?.size).toBe(1);

    // Finish eslint early so only semgrep is active for SIGTERM
    fake.emitSignal('SIGINT');
    expect(eslintCall!.killedWith).toEqual(['SIGINT']);
    expect(semgrepCall!.killedWith).toEqual(['SIGINT']);

    eslintCall!.child.emit('close', null, 'SIGINT');

    fake.emitSignal('SIGTERM');
    expect(eslintCall!.killedWith).toEqual(['SIGINT']);
    expect(semgrepCall!.killedWith).toEqual(['SIGINT', 'SIGTERM']);

    semgrepCall!.child.emit('close', null, 'SIGTERM');

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(fake.signalHandlers.get('SIGINT')?.size).toBe(0);
    expect(fake.signalHandlers.get('SIGTERM')?.size).toBe(0);
  });
});
