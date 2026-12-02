import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore, LIVE_API_CACHE_MAX_ENTRY_BYTES } from './cache-store';
import { CacheSession } from './cache-session';
import { CacheTelemetryLogger, type CacheTelemetryLogEntry } from './cache-telemetry';
import { buildCacheKey } from './cache-key';

describe('CacheSession', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('prefixes keys with principalKey and isolates entries across users', async () => {
    const store = new CacheStore();
    const sessionA = new CacheSession({ store, principalKey: 'user:alice' });
    const sessionB = new CacheSession({ store, principalKey: 'user:bob' });

    expect(sessionA.cacheMode).toBe('enabled');

    const loaderA = vi.fn().mockResolvedValue([{ id: 'space-a' }]);
    const loaderB = vi.fn().mockResolvedValue([{ id: 'space-b' }]);

    const firstA = await sessionA.getOrLoad('document-space:projects', loaderA, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });
    const secondA = await sessionA.getOrLoad('document-space:projects', loaderA, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });
    const firstB = await sessionB.getOrLoad('document-space:projects', loaderB, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });

    expect(firstA).toEqual([{ id: 'space-a' }]);
    expect(secondA).toEqual([{ id: 'space-a' }]);
    expect(firstB).toEqual([{ id: 'space-b' }]);
    expect(loaderA).toHaveBeenCalledTimes(1);
    expect(loaderB).toHaveBeenCalledTimes(1);
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'space-a' }]);
    expect(store.get('user:bob:document-space:projects')).toEqual([{ id: 'space-b' }]);
  });

  it('runs in disabled pass-through mode when principalKey is undefined', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: undefined });

    expect(session.cacheMode).toBe('disabled');

    const loader = vi
      .fn()
      .mockResolvedValueOnce([{ id: '1' }])
      .mockResolvedValueOnce([{ id: '2' }]);

    const first = await session.getOrLoad('k', loader, { ttlMs: 60_000 });
    const second = await session.getOrLoad('k', loader, { ttlMs: 60_000 });

    expect(first).toEqual([{ id: '1' }]);
    expect(second).toEqual([{ id: '2' }]);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.getStats().size).toBe(0);
  });

  it('runs in disabled pass-through mode when LIVE_API_CACHE_ENABLED=false', async () => {
    vi.stubEnv('LIVE_API_CACHE_ENABLED', 'false');
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    expect(session.cacheMode).toBe('disabled');

    const loader = vi.fn().mockResolvedValue({ ok: true });
    await session.getOrLoad('k', loader, { ttlMs: 60_000 });
    await session.getOrLoad('k', loader, { ttlMs: 60_000 });

    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.getStats().size).toBe(0);
  });

  it('coalesces concurrent callers for the same key via single-flight', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    let resolveLoader!: (value: string[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const p1 = session.getOrLoad('document-space:projects', loader, { ttlMs: 300_000 });
    const p2 = session.getOrLoad('document-space:projects', loader, { ttlMs: 300_000 });

    expect(loader).toHaveBeenCalledTimes(1);
    resolveLoader(['a', 'b']);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(['a', 'b']);
    expect(r2).toEqual(['a', 'b']);
    expect(store.get('user:alice:document-space:projects')).toEqual(['a', 'b']);
  });

  it('skips storing when store invalidation epoch changes during in-flight load', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    let resolveLoader!: (value: string[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const pending = session.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });

    store.invalidateByTags(['space-type:projects']);
    resolveLoader(['stale']);

    const result = await pending;
    expect(result).toEqual(['stale']);
    expect(store.get('user:alice:document-space:projects')).toBeUndefined();
  });

  it('tracks per-namespace hits, misses, bypasses, coalesced, errors, loaderMs, and tag prefixes in getSummary()', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const spacesKey = buildCacheKey('document-space:spaces', ['projects', 'cfg-1']);
    await session.getOrLoad(spacesKey, async () => [{ id: 's1' }], {
      ttlMs: 60_000,
      tags: ['space-type:projects'],
    });
    await session.getOrLoad(spacesKey, async () => [{ id: 's1' }], {
      ttlMs: 60_000,
      tags: ['space-type:projects'],
    });

    let resolveCoalesced!: (v: string[]) => void;
    const coalescedLoader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveCoalesced = resolve;
        })
    );
    const foldersKey = buildCacheKey('lookup-options:drive-folders', ['folder-123']);
    const p1 = session.getOrLoad(foldersKey, coalescedLoader, { ttlMs: 60_000 });
    const p2 = session.getOrLoad(foldersKey, coalescedLoader, { ttlMs: 60_000 });
    resolveCoalesced(['f1']);
    await Promise.all([p1, p2]);

    const errKey = buildCacheKey('source-parser:drive-file', ['file-999']);
    await expect(
      session.getOrLoad(
        errKey,
        async () => {
          throw new Error('Upstream 503');
        },
        { ttlMs: 60_000 }
      )
    ).rejects.toThrow('Upstream 503');

    session.recordInvalidation(['space:folder-123', 'file:file-999']);

    const summary = session.getSummary();
    expect(summary.cacheMode).toBe('enabled');
    expect(summary.namespaces['document-space:spaces']).toMatchObject({
      hits: 1,
      misses: 1,
      bypasses: 0,
      coalesced: 0,
      errors: 0,
    });
    expect(summary.namespaces['document-space:spaces']!.loaderMs).toBeGreaterThanOrEqual(0);
    expect(summary.namespaces['lookup-options:drive-folders']).toMatchObject({
      hits: 0,
      misses: 1,
      bypasses: 0,
      coalesced: 1,
      errors: 0,
    });
    expect(summary.namespaces['source-parser:drive-file']).toMatchObject({
      hits: 0,
      misses: 0,
      bypasses: 0,
      coalesced: 0,
      errors: 1,
    });
    expect(summary.invalidatedTagPrefixes).toEqual(['space:', 'file:']);
    expect(summary.invalidatedTagsCount).toBe(2);
    expect(JSON.stringify(summary)).not.toContain('folder-123');
    expect(JSON.stringify(summary)).not.toContain('file-999');
  });

  it('tracks bypass cacheMode and emits DEBUG operation logs for all outcomes without leaking keys', async () => {
    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    const captured: CacheTelemetryLogEntry[] = [];
    const telemetryLogger = new CacheTelemetryLogger({ sink: (entry) => captured.push(entry) });
    const store = new CacheStore();

    // Pre-populate store
    const normalSession = new CacheSession({
      store,
      principalKey: 'user:secret-alice-sub',
      telemetryLogger,
    });
    const spaceKey = buildCacheKey('document-space:spaces', ['projects', 'secret-space-id']);
    await normalSession.getOrLoad(spaceKey, async () => [{ id: 'old' }], { ttlMs: 60_000 });
    await normalSession.getOrLoad(spaceKey, async () => [{ id: 'old' }], { ttlMs: 60_000 });

    // Oversized entry
    const bigKey = buildCacheKey('source-parser:drive-file', ['big-file-id']);
    await normalSession.getOrLoad(
      bigKey,
      async () => ({ data: 'x'.repeat(LIVE_API_CACHE_MAX_ENTRY_BYTES + 1) }),
      { ttlMs: 60_000 }
    );

    // Negative outcome
    const negKey = buildCacheKey('lookup-options:drive-folders', ['missing-folder']);
    await normalSession.getOrLoad(
      negKey,
      async () => ({ status: 'path_not_found' }),
      { ttlMs: 30_000, isNegative: (v) => v.status === 'path_not_found' }
    );

    // Bypass session
    const bypassSession = new CacheSession({
      store,
      principalKey: 'user:secret-alice-sub',
      bypassRead: true,
      telemetryLogger,
    });
    expect(bypassSession.cacheMode).toBe('bypass');
    const refreshed = await bypassSession.getOrLoad(spaceKey, async () => [{ id: 'fresh' }], {
      ttlMs: 60_000,
    });
    expect(refreshed).toEqual([{ id: 'fresh' }]);
    expect(bypassSession.getSummary().namespaces['document-space:spaces']?.bypasses).toBe(1);

    const outcomes = captured.map((e) => (e.event === 'cache_operation' ? e.outcome : undefined));
    expect(outcomes).toContain('miss');
    expect(outcomes).toContain('hit');
    expect(outcomes).toContain('oversized');
    expect(outcomes).toContain('negative');
    expect(outcomes).toContain('bypass');

    const serialized = JSON.stringify(captured);
    expect(serialized).not.toContain('secret-alice-sub');
    expect(serialized).not.toContain('secret-space-id');
    expect(serialized).not.toContain('big-file-id');
    expect(serialized).not.toContain('missing-folder');
  });
});
