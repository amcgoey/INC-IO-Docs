import { describe, it, expect, vi, afterEach } from 'vitest';
import { CacheStore } from '../infrastructure/cache/cache-store';
import { CacheTelemetryLogger, type CacheTelemetryLogEntry } from '../infrastructure/cache/cache-telemetry';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import { createAppCacheWiring } from './cache.wiring';

describe('createAppCacheWiring', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('memoizes CacheSession per original requestContext object identity', () => {
    const store = new CacheStore();
    const wiring = createAppCacheWiring({ store });

    const req1: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    const req2: WorkspaceExecutionContext = { principalKey: 'user:alice' };

    const session1a = wiring.getSession(req1);
    const session1b = wiring.getSession(req1);
    const session2 = wiring.getSession(req2);

    expect(session1a).toBe(session1b);
    expect(session1a).not.toBe(session2);
    expect(session1a.cacheMode).toBe('enabled');
    expect(wiring.store).toBe(store);
  });

  it('creates disabled pass-through CacheSession when principalKey is undefined', () => {
    const wiring = createAppCacheWiring();
    const req: WorkspaceExecutionContext = {};

    const session = wiring.getSession(req);
    expect(session.cacheMode).toBe('disabled');
  });

  it('sets cacheMode to bypass and bypassRead=true on refresh and startOver actions and forwards telemetryLogger', async () => {
    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    const captured: CacheTelemetryLogEntry[] = [];
    const telemetryLogger = new CacheTelemetryLogger({ sink: (e) => captured.push(e) });
    const wiring = createAppCacheWiring({ telemetryLogger });

    expect(wiring.getSession({ principalKey: 'user:alice' }).bypassRead).toBe(false);
    expect(
      wiring.getSession({ principalKey: 'user:alice', actionName: 'selectSpace' }).bypassRead
    ).toBe(false);

    const refreshSession = wiring.getSession({ principalKey: 'user:alice', actionName: 'refresh' });
    const startOverSession = wiring.getSession({ principalKey: 'user:alice', actionName: 'startOver' });

    expect(refreshSession.bypassRead).toBe(true);
    expect(startOverSession.bypassRead).toBe(true);
    expect(refreshSession.cacheMode).toBe('bypass');
    expect(startOverSession.cacheMode).toBe('bypass');
    expect(wiring.telemetryLogger).toBe(telemetryLogger);

    await refreshSession.getOrLoad('document-space%3Aspaces:projects', async () => [{ id: 's1' }], {
      ttlMs: 60_000,
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      severity: 'DEBUG',
      event: 'cache_operation',
      namespace: 'document-space:spaces',
      outcome: 'bypass',
    });
  });
});
