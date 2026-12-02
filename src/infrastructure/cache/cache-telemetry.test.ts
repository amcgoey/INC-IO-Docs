import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CacheTelemetryLogger,
  type CacheTelemetryLogEntry,
} from './cache-telemetry';

describe('CacheTelemetryLogger', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('no-ops in tests by default, writes single-line Cloud Logging JSON to stdout when enabled, and emits to injected sink', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const defaultLogger = new CacheTelemetryLogger();
    defaultLogger.logTurnSummary({
      endpoint: '/workspace/homepage',
      turnDurationMs: 12,
      cacheMode: 'enabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 1, bytes: 128, evictionsDelta: 0 },
    });
    expect(stdoutSpy).not.toHaveBeenCalled();

    const enabledLogger = new CacheTelemetryLogger({ enabled: true });
    enabledLogger.logTurnSummary({
      endpoint: '/workspace/homepage',
      actionName: 'refresh',
      turnDurationMs: 15,
      cacheMode: 'bypass',
      namespaces: {
        'document-space:spaces': {
          hits: 0,
          misses: 0,
          bypasses: 1,
          coalesced: 0,
          errors: 0,
          loaderMs: 10,
        },
      },
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 2, bytes: 256, evictionsDelta: 1 },
    });

    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    const line = String(stdoutSpy.mock.calls[0]?.[0]);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1)).not.toContain('\n');
    const parsed = JSON.parse(line) as CacheTelemetryLogEntry;
    expect(parsed).toEqual({
      severity: 'INFO',
      event: 'cache_turn_summary',
      endpoint: '/workspace/homepage',
      actionName: 'refresh',
      turnDurationMs: 15,
      cacheMode: 'bypass',
      namespaces: {
        'document-space:spaces': {
          hits: 0,
          misses: 0,
          bypasses: 1,
          coalesced: 0,
          errors: 0,
          loaderMs: 10,
        },
      },
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 2, bytes: 256, evictionsDelta: 1 },
    });

    const captured: CacheTelemetryLogEntry[] = [];
    const sinkLogger = new CacheTelemetryLogger({ sink: (entry) => captured.push(entry) });
    sinkLogger.logTurnSummary({
      endpoint: '/workspace/action',
      turnDurationMs: 5,
      cacheMode: 'disabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 0, bytes: 0, evictionsDelta: 0 },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.event).toBe('cache_turn_summary');
  });

  it('correlates logging.googleapis.com/trace with GOOGLE_CLOUD_PROJECT and falls back to raw traceId when unset', () => {
    const captured: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({ sink: (entry) => captured.push(entry) });

    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'inc-io-prod');
    logger.logTurnSummary({
      traceHeader: '105445aa7843bc8bf206b12000100000/1;o=1',
      endpoint: '/workspace/drive-items-selected',
      turnDurationMs: 4,
      cacheMode: 'enabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 0, bytes: 0, evictionsDelta: 0 },
    });

    vi.stubEnv('GOOGLE_CLOUD_PROJECT', '');
    logger.logTurnSummary({
      traceHeader: 'abcdef1234567890/99;o=0',
      endpoint: '/workspace/drive-items-selected',
      turnDurationMs: 3,
      cacheMode: 'enabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 0, bytes: 0, evictionsDelta: 0 },
    });

    logger.logTurnSummary({
      endpoint: '/workspace/homepage',
      turnDurationMs: 2,
      cacheMode: 'enabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 0, bytes: 0, evictionsDelta: 0 },
    });

    expect(captured[0]).toMatchObject({
      'logging.googleapis.com/trace': 'projects/inc-io-prod/traces/105445aa7843bc8bf206b12000100000',
    });
    expect(captured[1]).toMatchObject({
      'logging.googleapis.com/trace': 'abcdef1234567890',
    });
    expect('logging.googleapis.com/trace' in captured[2]!).toBe(false);
  });

  it('gates DEBUG per-operation logs behind CACHE_DEBUG_LOGS=true with minimal allowed fields', () => {
    const captured: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({ sink: (entry) => captured.push(entry) });

    logger.logOperation({
      namespace: 'document-space:spaces',
      outcome: 'hit',
      loaderMs: 0,
      entryBytes: 512,
    });
    expect(captured).toHaveLength(0);

    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    logger.logOperation({
      namespace: 'document-space:spaces',
      outcome: 'hit',
      loaderMs: 0,
      entryBytes: 512,
    });
    logger.logOperation({
      namespace: 'lookup-options:drive-folders',
      outcome: 'negative',
      loaderMs: 42,
      entryBytes: 128,
    });

    expect(captured).toEqual([
      {
        severity: 'DEBUG',
        event: 'cache_operation',
        namespace: 'document-space:spaces',
        outcome: 'hit',
        loaderMs: 0,
        entryBytes: 512,
      },
      {
        severity: 'DEBUG',
        event: 'cache_operation',
        namespace: 'lookup-options:drive-folders',
        outcome: 'negative',
        loaderMs: 42,
        entryBytes: 128,
      },
    ]);
  });

  it('redacts PII, principalKeys, raw cache keys, raw tag resource IDs, file names, emails, and tokens at both INFO and DEBUG', () => {
    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    const captured: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({ sink: (entry) => captured.push(entry) });

    logger.logTurnSummary({
      endpoint: '/workspace/action?email=alice@example.com&token=ya29.secret-oauth-token',
      actionName: 'user:112233445566778899',
      turnDurationMs: 25,
      cacheMode: 'enabled',
      namespaces: {
        'user:112233445566778899:document-space:spaces:secret-folder-id': {
          hits: 1,
          misses: 0,
          bypasses: 0,
          coalesced: 0,
          errors: 0,
          loaderMs: 0,
        },
        'document-space%3Aspaces:projects:Secret_Budget_2026.pdf': {
          hits: 0,
          misses: 1,
          bypasses: 0,
          coalesced: 0,
          errors: 0,
          loaderMs: 12,
        },
      },
      invalidatedTagPrefixes: [
        'space:1AbCdEfGhIjKlMnOpQrStUvWxYz',
        'file:999888777666',
        'space-type:projects',
        'raw-resource-id-without-colon',
      ],
      invalidatedTagsCount: 4,
      store: { entries: 1, bytes: 100, evictionsDelta: 0 },
    });

    logger.logInvalidation({
      source: 'POST /documents',
      invalidatedTagPrefixes: ['space:secret-space-id', 'file:secret-file-id'],
      invalidatedTagsCount: 2,
      evictedEntries: 3,
      store: { entries: 0, bytes: 0, evictionsDelta: 3 },
    });

    logger.logOperation({
      namespace: 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signature',
      outcome: 'error',
      loaderMs: 9,
      entryBytes: 0,
    });

    logger.logTurnSummary({
      endpoint: '/workspace/action',
      actionName: 'Q4_Budget_2026.pdf',
      turnDurationMs: 4,
      cacheMode: 'enabled',
      namespaces: {},
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
      store: { entries: 0, bytes: 0, evictionsDelta: 0 },
    });

    const serialized = JSON.stringify(captured);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('ya29.secret-oauth-token');
    expect(serialized).not.toContain('112233445566778899');
    expect(serialized).not.toContain('secret-folder-id');
    expect(serialized).not.toContain('Secret_Budget_2026.pdf');
    expect(serialized).not.toContain('Q4_Budget_2026.pdf');
    expect(serialized).not.toContain('1AbCdEfGhIjKlMnOpQrStUvWxYz');
    expect(serialized).not.toContain('999888777666');
    expect(serialized).not.toContain('raw-resource-id-without-colon');
    expect(serialized).not.toContain('secret-space-id');
    expect(serialized).not.toContain('secret-file-id');
    expect(serialized).not.toContain('eyJhbGciOiJSUzI1NiJ9');

    const turnSummary = captured[0]!;
    expect(turnSummary.event).toBe('cache_turn_summary');
    if (turnSummary.event === 'cache_turn_summary') {
      expect(turnSummary.invalidatedTagPrefixes).toContain('space:');
      expect(turnSummary.invalidatedTagPrefixes).toContain('file:');
      expect(turnSummary.invalidatedTagPrefixes).toContain('space-type:');
      expect(turnSummary.namespaces['document-space:spaces']).toBeDefined();
    }
  });

  it('defaults to emitting stdout JSON in non-test environments', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    vi.stubEnv('VITEST_WORKER_ID', undefined as unknown as string);
    const originalWorkerId = process.env.VITEST_WORKER_ID;
    delete process.env.VITEST_WORKER_ID;

    try {
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const prodLogger = new CacheTelemetryLogger();
      prodLogger.logTurnSummary({
        endpoint: '/workspace/homepage',
        turnDurationMs: 7,
        cacheMode: 'enabled',
        namespaces: {},
        invalidatedTagPrefixes: [],
        invalidatedTagsCount: 0,
        store: { entries: 0, bytes: 0, evictionsDelta: 0 },
      });

      expect(stdoutSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (originalWorkerId !== undefined) {
        process.env.VITEST_WORKER_ID = originalWorkerId;
      }
    }
  });
});
