import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import {
  runKnip,
  runKnipAudit,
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
  const knipBin = path.join('/repo', 'node_modules/knip/bin/knip.js');

  it('launches ESLint, Semgrep, and Knip Pass 1 concurrently, then Knip Pass 2 sequentially, returning 0 when all pass', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    // ESLint, Semgrep, and Knip Pass 1 must be spawned immediately (3 concurrent lanes)
    expect(fake.spawned).toHaveLength(3);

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

    const knipPass1Call = fake.spawned[2]!;
    expect(knipPass1Call.command).toBe('/usr/local/bin/node');
    expect(knipPass1Call.args).toEqual([knipBin, '--cache']);
    expect(knipPass1Call.options.shell).toBe(false);
    expect(knipPass1Call.options.cwd).toBe('/repo');

    // Close Semgrep first, then Knip Pass 1, then Knip Pass 2, then ESLint
    semgrepCall.stdout.end();
    semgrepCall.stderr.end();
    semgrepCall.child.emit('close', 0, null);

    knipPass1Call.stdout.end();
    knipPass1Call.stderr.end();
    knipPass1Call.child.emit('close', 0, null);

    await Promise.resolve();
    expect(fake.spawned).toHaveLength(4);
    const knipPass2Call = fake.spawned[3]!;
    expect(knipPass2Call.command).toBe('/usr/local/bin/node');
    expect(knipPass2Call.args).toEqual([
      knipBin,
      '--production',
      '--workspace',
      '.',
      '--include',
      'files,dependencies,unlisted,unresolved,binaries',
      '--cache',
    ]);
    expect(knipPass2Call.options.shell).toBe(false);

    knipPass2Call.stdout.end();
    knipPass2Call.stderr.end();
    knipPass2Call.child.emit('close', 0, null);

    eslintCall.stdout.end();
    eslintCall.stderr.end();
    eslintCall.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(0);
    expect(result.results.map((r) => ({ name: r.name, passed: r.passed }))).toEqual([
      { name: 'eslint', passed: true },
      { name: 'semgrep', passed: true },
      { name: 'knip:pass1', passed: true },
      { name: 'knip:pass2', passed: true },
    ]);
  });

  it('buffers output per tool without interleaving and emits per-tool status and timing', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
    // Interleave writes while all 3 lanes are running
    semgrepCall!.stderr.write('semgrep line 1\n');
    eslintCall!.stdout.write('eslint line 1\n');
    knipPass1Call!.stdout.write('knip pass1 line 1\n');
    semgrepCall!.stderr.write('semgrep line 2\n');
    eslintCall!.stdout.write('eslint line 2\n');

    // Nothing should be emitted before all lanes finish
    expect(fake.stdoutChunks).toEqual([]);
    expect(fake.stderrChunks).toEqual([]);

    semgrepCall!.stdout.end();
    semgrepCall!.stderr.end();
    semgrepCall!.child.emit('close', 0, null);

    knipPass1Call!.stdout.end();
    knipPass1Call!.stderr.end();
    knipPass1Call!.child.emit('close', 0, null);

    await Promise.resolve();
    const knipPass2Call = fake.spawned[3]!;
    knipPass2Call.stdout.write('knip pass2 line 1\n');
    expect(fake.stdoutChunks).toEqual([]);

    knipPass2Call.stdout.end();
    knipPass2Call.stderr.end();
    knipPass2Call.child.emit('close', 0, null);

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
    expect(fullStdout).toContain('[knip:pass1] PASS');
    expect(fullStdout).toContain('knip pass1 line 1\n');
    expect(fullStdout).toContain('[knip:pass2] PASS');
    expect(fullStdout).toContain('knip pass2 line 1\n');

    // Deterministic section order: eslint -> semgrep -> knip:pass1 -> knip:pass2
    expect(fullStdout.indexOf('[eslint]')).toBeLessThan(fullStdout.indexOf('[semgrep]'));
    expect(fullStdout.indexOf('[semgrep]')).toBeLessThan(fullStdout.indexOf('[knip:pass1]'));
    expect(fullStdout.indexOf('[knip:pass1]')).toBeLessThan(fullStdout.indexOf('[knip:pass2]'));
  });

  it('configures Semgrep with UTF-8 Python env vars and deduplicated PATH handling', async () => {
    const fake = createFakeAdapter({
      Path: `/usr/bin${path.delimiter}/usr/local/bin${path.delimiter}/usr/bin`,
      PATH: `/usr/local/bin${path.delimiter}/opt/semgrep/bin`,
      OTHER_VAR: 'keep-me',
    });
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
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
    knipPass1Call!.child.emit('close', 0, null);
    await Promise.resolve();
    fake.spawned[3]!.child.emit('close', 0, null);
    await runPromise;
  });

  it('fails on non-zero exit code while still reporting all tools and running Knip Pass 2', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
    eslintCall!.stdout.write('src/app.ts:1:1 error\n');
    eslintCall!.child.emit('close', 1, null);

    semgrepCall!.stderr.write('Semgrep OK\n');
    semgrepCall!.child.emit('close', 0, null);

    knipPass1Call!.stdout.write('Unused export foo\n');
    knipPass1Call!.child.emit('close', 1, null);

    await Promise.resolve();
    const knipPass2Call = fake.spawned[3]!;
    knipPass2Call.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results.map((r) => r.passed)).toEqual([false, true, false, true]);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] FAIL (exit 1,');
    expect(fullStdout).toContain('src/app.ts:1:1 error\n');
    expect(fullStdout).toContain('[semgrep] PASS');
    expect(fullStdout).toContain('[knip:pass1] FAIL (exit 1,');
    expect(fullStdout).toContain('[knip:pass2] PASS');
    expect(fake.stderrChunks.join('')).toContain('Semgrep OK\n');
  });

  it('fails on child spawn error (ENOENT) while still reporting all other tools', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
    const enoentError = Object.assign(new Error('spawn semgrep ENOENT'), { code: 'ENOENT' });
    semgrepCall!.child.emit('error', enoentError);
    eslintCall!.child.emit('close', 0, null);
    knipPass1Call!.child.emit('close', 0, null);
    await Promise.resolve();
    fake.spawned[3]!.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(true);
    expect(result.results[1]?.passed).toBe(false);
    expect(result.results[1]?.error?.message).toContain('ENOENT');
    expect(result.results[2]?.passed).toBe(true);
    expect(result.results[3]?.passed).toBe(true);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] PASS');
    expect(fullStdout).toContain('[semgrep] ERROR (spawn semgrep ENOENT,');
    expect(fullStdout).toContain('[knip:pass1] PASS');
    expect(fullStdout).toContain('[knip:pass2] PASS');
    expect(fake.stderrChunks.join('')).toContain('spawn semgrep ENOENT');
  });

  it('fails on signal termination (code === null, signal !== null) while still reporting all tools', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
    eslintCall!.child.emit('close', null, 'SIGKILL');
    semgrepCall!.child.emit('close', 0, null);
    knipPass1Call!.child.emit('close', 0, null);
    await Promise.resolve();
    fake.spawned[3]!.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(false);
    expect(result.results[0]?.signal).toBe('SIGKILL');
    expect(result.results[1]?.passed).toBe(true);
    expect(result.results[2]?.passed).toBe(true);
    expect(result.results[3]?.passed).toBe(true);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[eslint] KILLED (SIGKILL,');
    expect(fullStdout).toContain('[semgrep] PASS');
    expect(fullStdout).toContain('[knip:pass1] PASS');
    expect(fullStdout).toContain('[knip:pass2] PASS');
  });

  it('forwards SIGINT and SIGTERM to active children across all 3 lanes and unregisters signal handlers on completion', async () => {
    const fake = createFakeAdapter();
    const runPromise = runLint(fake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = fake.spawned;
    expect(fake.signalHandlers.get('SIGINT')?.size).toBe(1);
    expect(fake.signalHandlers.get('SIGTERM')?.size).toBe(1);

    // Emit SIGINT while eslint, semgrep, and knip:pass1 are active
    fake.emitSignal('SIGINT');
    expect(eslintCall!.killedWith).toEqual(['SIGINT']);
    expect(semgrepCall!.killedWith).toEqual(['SIGINT']);
    expect(knipPass1Call!.killedWith).toEqual(['SIGINT']);

    eslintCall!.child.emit('close', null, 'SIGINT');
    knipPass1Call!.child.emit('close', null, 'SIGINT');

    await Promise.resolve();
    const knipPass2Call = fake.spawned[3]!;

    fake.emitSignal('SIGTERM');
    expect(eslintCall!.killedWith).toEqual(['SIGINT']);
    expect(semgrepCall!.killedWith).toEqual(['SIGINT', 'SIGTERM']);
    expect(knipPass2Call.killedWith).toEqual(['SIGTERM']);

    semgrepCall!.child.emit('close', null, 'SIGTERM');
    knipPass2Call.child.emit('close', null, 'SIGTERM');

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(fake.signalHandlers.get('SIGINT')?.size).toBe(0);
    expect(fake.signalHandlers.get('SIGTERM')?.size).toBe(0);
  });

  it('propagates GITHUB_ACTIONS === "true" to both Knip passes inside runLint with unprefixed column-zero stdout', async () => {
    const ciFake = createFakeAdapter({ PATH: '/usr/bin', GITHUB_ACTIONS: 'true' });
    const ciPromise = runLint(ciFake.adapter);

    const [eslintCall, semgrepCall, knipPass1Call] = ciFake.spawned;
    expect(knipPass1Call!.args).toEqual([knipBin, '--reporter', 'github-actions']);
    knipPass1Call!.stdout.write('::error file=src/a.ts,line=1::Unused export\n');
    knipPass1Call!.child.emit('close', 1, null);

    await Promise.resolve();
    const knipPass2Call = ciFake.spawned[3]!;
    expect(knipPass2Call.args).toEqual([
      knipBin,
      '--production',
      '--workspace',
      '.',
      '--include',
      'files,dependencies,unlisted,unresolved,binaries',
      '--reporter',
      'github-actions',
    ]);
    knipPass2Call.child.emit('close', 0, null);
    eslintCall!.child.emit('close', 0, null);
    semgrepCall!.child.emit('close', 0, null);

    const ciResult = await ciPromise;
    expect(ciResult.exitCode).toBe(1);
    const ciLines = ciFake.stdoutChunks.join('').split('\n');
    expect(ciLines).toContain('::error file=src/a.ts,line=1::Unused export');
  });
});

describe('Two-Pass Knip Runner (infra/lint.ts)', () => {
  const knipBin = path.join('/repo', 'node_modules/knip/bin/knip.js');

  it('runs Pass 1 and Pass 2 sequentially via Node without a shell, emitting distinct section headers', async () => {
    const fake = createFakeAdapter({ PATH: '/usr/bin' });
    const runPromise = runKnip(fake.adapter);

    // Only Pass 1 is spawned initially (sequential, not concurrent)
    expect(fake.spawned).toHaveLength(1);
    const pass1 = fake.spawned[0]!;
    expect(pass1.command).toBe('/usr/local/bin/node');
    expect(pass1.args).toEqual([knipBin, '--cache']);
    expect(pass1.options.shell).toBe(false);
    expect(pass1.options.cwd).toBe('/repo');

    pass1.stdout.write('pass 1 clean\n');
    pass1.child.emit('close', 0, null);

    // Yield microtask so Pass 2 spawns
    await Promise.resolve();
    expect(fake.spawned).toHaveLength(2);
    const pass2 = fake.spawned[1]!;
    expect(pass2.command).toBe('/usr/local/bin/node');
    expect(pass2.args).toEqual([
      knipBin,
      '--production',
      '--workspace',
      '.',
      '--include',
      'files,dependencies,unlisted,unresolved,binaries',
      '--cache',
    ]);
    expect(pass2.options.shell).toBe(false);

    pass2.stdout.write('pass 2 clean\n');
    pass2.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(0);
    expect(result.results.map((r) => ({ name: r.name, passed: r.passed }))).toEqual([
      { name: 'knip:pass1', passed: true },
      { name: 'knip:pass2', passed: true },
    ]);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[knip:pass1] PASS');
    expect(fullStdout).toContain('[knip:pass2] PASS');
    expect(fullStdout.indexOf('[knip:pass1]')).toBeLessThan(fullStdout.indexOf('[knip:pass2]'));
  });

  it('does not short-circuit Pass 2 when Pass 1 fails', async () => {
    const fake = createFakeAdapter({ PATH: '/usr/bin' });
    const runPromise = runKnip(fake.adapter);

    const pass1 = fake.spawned[0]!;
    pass1.stdout.write('Unused export foo\n');
    pass1.child.emit('close', 1, null);

    await Promise.resolve();
    expect(fake.spawned).toHaveLength(2);
    const pass2 = fake.spawned[1]!;
    pass2.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.passed).toBe(false);
    expect(result.results[1]?.passed).toBe(true);

    const fullStdout = fake.stdoutChunks.join('');
    expect(fullStdout).toContain('[knip:pass1] FAIL (exit 1,');
    expect(fullStdout).toContain('[knip:pass2] PASS');
  });

  it('uses uncached github-actions reporter with unprefixed column-zero stdout only when GITHUB_ACTIONS === "true"', async () => {
    const ciFake = createFakeAdapter({ PATH: '/usr/bin', GITHUB_ACTIONS: 'true' });
    const ciPromise = runKnip(ciFake.adapter);

    const ciPass1 = ciFake.spawned[0]!;
    expect(ciPass1.args).toEqual([knipBin, '--reporter', 'github-actions']);
    ciPass1.stdout.write('::error file=src/a.ts,line=1::Unused export\n');
    ciPass1.child.emit('close', 1, null);

    await Promise.resolve();
    const ciPass2 = ciFake.spawned[1]!;
    expect(ciPass2.args).toEqual([
      knipBin,
      '--production',
      '--workspace',
      '.',
      '--include',
      'files,dependencies,unlisted,unresolved,binaries',
      '--reporter',
      'github-actions',
    ]);
    ciPass2.child.emit('close', 0, null);

    const ciResult = await ciPromise;
    expect(ciResult.exitCode).toBe(1);
    const ciLines = ciFake.stdoutChunks.join('').split('\n');
    expect(ciLines).toContain('::error file=src/a.ts,line=1::Unused export');

    // Non-'true' values must use local mode
    const nonTrueFake = createFakeAdapter({ PATH: '/usr/bin', GITHUB_ACTIONS: '1' });
    const nonTruePromise = runKnip(nonTrueFake.adapter);
    expect(nonTrueFake.spawned[0]!.args).toEqual([knipBin, '--cache']);
    nonTrueFake.spawned[0]!.child.emit('close', 0, null);
    await Promise.resolve();
    expect(nonTrueFake.spawned[1]!.args).toContain('--cache');
    expect(nonTrueFake.spawned[1]!.args).not.toContain('github-actions');
    nonTrueFake.spawned[1]!.child.emit('close', 0, null);
    await nonTruePromise;
  });

  it('forwards SIGINT to the active Knip child and cleans up signal handlers', async () => {
    const fake = createFakeAdapter({ PATH: '/usr/bin' });
    const runPromise = runKnip(fake.adapter);

    const pass1 = fake.spawned[0]!;
    fake.emitSignal('SIGINT');
    expect(pass1.killedWith).toEqual(['SIGINT']);
    pass1.child.emit('close', null, 'SIGINT');

    await Promise.resolve();
    const pass2 = fake.spawned[1]!;
    pass2.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(1);
    expect(fake.signalHandlers.get('SIGINT')?.size).toBe(0);
    expect(fake.signalHandlers.get('SIGTERM')?.size).toBe(0);
  });

  it('runs knip:audit cycles and production-strict checks sequentially with --no-exit-code', async () => {
    const fake = createFakeAdapter({ PATH: '/usr/bin' });
    const runPromise = runKnipAudit(fake.adapter);

    expect(fake.spawned).toHaveLength(1);
    const cyclesCall = fake.spawned[0]!;
    expect(cyclesCall.args).toEqual([knipBin, '--cycles', '--no-exit-code']);
    cyclesCall.child.emit('close', 0, null);

    await Promise.resolve();
    expect(fake.spawned).toHaveLength(2);
    const strictCall = fake.spawned[1]!;
    expect(strictCall.args).toEqual([
      knipBin,
      '--production',
      '--strict',
      '--workspace',
      '.',
      '--no-exit-code',
    ]);
    strictCall.child.emit('close', 0, null);

    const result = await runPromise;
    expect(result.exitCode).toBe(0);
    expect(result.results.map((r) => r.name)).toEqual([
      'knip:audit:cycles',
      'knip:audit:production-strict',
    ]);
  });
});
