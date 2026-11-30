import { spawn } from 'node:child_process';
import * as path from 'node:path';

export interface SpawnedChild {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  shell: boolean;
  stdio: ['ignore', 'pipe', 'pipe'];
}

export interface LintRunnerAdapter {
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => SpawnedChild;
  cwd?: string | undefined;
  execPath?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  now?: (() => number) | undefined;
  writeStdout?: ((text: string) => void) | undefined;
  writeStderr?: ((text: string) => void) | undefined;
  registerSignalHandler?: ((signal: NodeJS.Signals, handler: () => void) => () => void) | undefined;
}

export interface LintToolResult {
  name: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
  error?: Error | undefined;
  durationMs: number;
  stdout: string;
  stderr: string;
  passed: boolean;
}

export interface LintRunResult {
  exitCode: number;
  results: LintToolResult[];
}

interface ToolSpec {
  name: string;
  command: string;
  args: readonly string[];
  env: Record<string, string | undefined>;
}

interface ResolvedLintRunnerAdapter {
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => SpawnedChild;
  cwd: string;
  execPath: string;
  env: Record<string, string | undefined>;
  now: () => number;
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
  registerSignalHandler: (signal: NodeJS.Signals, handler: () => void) => () => void;
}

function createNodeLintRunnerAdapter(): ResolvedLintRunnerAdapter {
  return {
    spawn: (command, args, options) =>
      spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        shell: options.shell,
        stdio: options.stdio,
      }),
    cwd: process.cwd(),
    execPath: process.execPath,
    env: process.env,
    now: () => Date.now(),
    writeStdout: (text: string) => {
      process.stdout.write(text);
    },
    writeStderr: (text: string) => {
      process.stderr.write(text);
    },
    registerSignalHandler: (signal, handler) => {
      process.on(signal, handler);
      return () => {
        process.off(signal, handler);
      };
    },
  };
}

function runTool(
  spec: ToolSpec,
  cwd: string,
  adapter: Pick<ResolvedLintRunnerAdapter, 'spawn' | 'now'>,
  activeChildren: Set<SpawnedChild>
): Promise<LintToolResult> {
  const startMs = adapter.now();

  return new Promise<LintToolResult>((resolve) => {
    const child = adapter.spawn(spec.command, spec.args, {
      cwd,
      env: spec.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });

    const finalize = (result: Omit<LintToolResult, 'name' | 'durationMs' | 'stdout' | 'stderr'>) => {
      if (settled) {
        return;
      }
      settled = true;
      activeChildren.delete(child);
      resolve({
        name: spec.name,
        ...result,
        durationMs: Math.max(0, adapter.now() - startMs),
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    };

    child.on('error', (error) => {
      finalize({ exitCode: 1, signal: null, error, passed: false });
    });

    child.on('close', (code, signal) => {
      const passed = code === 0 && signal === null;
      finalize({
        exitCode: passed ? 0 : (code ?? 1),
        signal,
        passed,
      });
    });
  });
}

function buildSemgrepEnv(
  baseEnv: Record<string, string | undefined>
): Record<string, string | undefined> {
  const cleanEnv: Record<string, string | undefined> = {};
  const pathSegments: string[] = [];
  const seenPaths = new Set<string>();

  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.toUpperCase() === 'PATH') {
      if (value) {
        for (const segment of value.split(path.delimiter)) {
          if (segment.length > 0 && !seenPaths.has(segment)) {
            seenPaths.add(segment);
            pathSegments.push(segment);
          }
        }
      }
      continue;
    }
    cleanEnv[key] = value;
  }

  if (pathSegments.length > 0) {
    cleanEnv.PATH = pathSegments.join(path.delimiter);
  }
  cleanEnv.PYTHONUTF8 = '1';
  cleanEnv.PYTHONIOENCODING = 'utf-8';
  return cleanEnv;
}

function formatToolHeader(result: LintToolResult): string {
  if (result.passed) {
    return `[${result.name}] PASS (${result.durationMs}ms)\n`;
  }
  if (result.error) {
    return `[${result.name}] ERROR (${result.error.message}, ${result.durationMs}ms)\n`;
  }
  if (result.signal !== null) {
    return `[${result.name}] KILLED (${result.signal}, ${result.durationMs}ms)\n`;
  }
  return `[${result.name}] FAIL (exit ${result.exitCode}, ${result.durationMs}ms)\n`;
}

function emitToolReport(
  result: LintToolResult,
  writeStdout: (text: string) => void,
  writeStderr: (text: string) => void
): void {
  writeStdout(formatToolHeader(result));
  if (result.stdout.length > 0) {
    writeStdout(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  }
  if (result.stderr.length > 0) {
    writeStderr(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  }
  if (result.error && result.stderr.length === 0) {
    writeStderr(`${result.error.message}\n`);
  }
}

export async function runLint(providedAdapter?: LintRunnerAdapter): Promise<LintRunResult> {
  const defaultAdapter = createNodeLintRunnerAdapter();
  const adapter: ResolvedLintRunnerAdapter = {
    spawn: providedAdapter?.spawn ?? defaultAdapter.spawn,
    cwd: providedAdapter?.cwd ?? defaultAdapter.cwd,
    execPath: providedAdapter?.execPath ?? defaultAdapter.execPath,
    env: providedAdapter?.env ?? defaultAdapter.env,
    now: providedAdapter?.now ?? defaultAdapter.now,
    writeStdout: providedAdapter?.writeStdout ?? defaultAdapter.writeStdout,
    writeStderr: providedAdapter?.writeStderr ?? defaultAdapter.writeStderr,
    registerSignalHandler:
      providedAdapter?.registerSignalHandler ?? defaultAdapter.registerSignalHandler,
  };

  const tools: ToolSpec[] = [
    {
      name: 'eslint',
      command: adapter.execPath,
      args: [path.join(adapter.cwd, 'node_modules/eslint/bin/eslint.js'), '.'],
      env: { ...adapter.env },
    },
    {
      name: 'semgrep',
      command: 'semgrep',
      args: ['scan', '--config', 'semgrep.yml', '--error'],
      env: buildSemgrepEnv(adapter.env),
    },
  ];

  const activeChildren = new Set<SpawnedChild>();
  const unregisterHandlers = (['SIGINT', 'SIGTERM'] as const).map((signal) =>
    adapter.registerSignalHandler(signal, () => {
      for (const child of activeChildren) {
        child.kill(signal);
      }
    })
  );

  let results: LintToolResult[];
  try {
    results = await Promise.all(
      tools.map((tool) => runTool(tool, adapter.cwd, adapter, activeChildren))
    );
  } finally {
    for (const unregister of unregisterHandlers) {
      unregister();
    }
  }

  for (const result of results) {
    emitToolReport(result, adapter.writeStdout, adapter.writeStderr);
  }

  const exitCode = results.every((r) => r.passed) ? 0 : 1;
  return { exitCode, results };
}

async function main(): Promise<void> {
  const result = await runLint();
  process.exit(result.exitCode);
}

const isDirectExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isDirectExecution) {
  void main();
}
