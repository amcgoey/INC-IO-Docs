import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore, LIVE_API_CACHE_MAX_ENTRY_BYTES } from './cache-store';
import { CacheSession, type CacheBatchTarget } from './cache-session';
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

  it('races each caller AbortSignal locally without cancelling shared single-flight load for other callers', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    let resolveLoader!: (value: string[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const controller1 = new AbortController();
    const controller2 = new AbortController();

    const p1 = session.getOrLoad('lookup:folders:space-1', loader, {
      ttlMs: 120_000,
      signal: controller1.signal,
    });
    const p2 = session.getOrLoad('lookup:folders:space-1', loader, {
      ttlMs: 120_000,
      signal: controller2.signal,
    });

    expect(loader).toHaveBeenCalledTimes(1);

    controller1.abort(new Error('caller 1 aborted'));
    await expect(p1).rejects.toThrow('caller 1 aborted');

    resolveLoader(['Folder A']);
    await expect(p2).resolves.toEqual(['Folder A']);
    expect(store.get('user:alice:lookup:folders:space-1')).toEqual(['Folder A']);
  });

  it('rejects immediately when caller signal is already aborted without invoking loader', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const loader = vi.fn().mockResolvedValue(['Folder A']);

    const controller = new AbortController();
    controller.abort(new Error('already aborted'));

    await expect(
      session.getOrLoad('lookup:folders:space-1', loader, {
        ttlMs: 120_000,
        signal: controller.signal,
      })
    ).rejects.toThrow('already aborted');
    expect(loader).not.toHaveBeenCalled();
  });

  it('supports dynamic ttlMs callback based on loaded value', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });

      const loader = vi
        .fn<() => Promise<{ status: 'empty' | 'ready' }>>()
        .mockResolvedValue({ status: 'empty' });
      await session.getOrLoad('lookup:folders:space-1', loader, {
        ttlMs: (val) => (val.status === 'empty' ? 30_000 : 120_000),
      });

      expect(store.get('user:alice:lookup:folders:space-1')).toEqual({ status: 'empty' });
      vi.advanceTimersByTime(30_000);
      expect(store.get('user:alice:lookup:folders:space-1')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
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

  it('defaults bypassRead to false and skips CacheStore.get once per key when bypassRead is true, writing through on success', async () => {
    const store = new CacheStore();
    const normalSession = new CacheSession({ store, principalKey: 'user:alice' });
    expect(normalSession.bypassRead).toBe(false);

    store.set('user:alice:document-space:projects', [{ id: 'stale-space' }], {
      ttlMs: 300_000,
    });

    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });
    expect(refreshSession.bypassRead).toBe(true);

    const loader = vi.fn().mockResolvedValue([{ id: 'fresh-space' }]);

    const first = await refreshSession.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });
    const second = await refreshSession.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });

    expect(first).toEqual([{ id: 'fresh-space' }]);
    expect(second).toEqual([{ id: 'fresh-space' }]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'fresh-space' }]);
  });

  it('coalesces concurrent same-request callers during bypassRead via inFlightRefreshes', async () => {
    const store = new CacheStore();
    store.set('user:alice:document-space:projects', [{ id: 'stale-space' }], {
      ttlMs: 300_000,
    });

    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });

    let resolveLoader!: (value: Array<{ id: string }>) => void;
    const loader = vi.fn(
      () =>
        new Promise<Array<{ id: string }>>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const p1 = refreshSession.getOrLoad('document-space:projects', loader, { ttlMs: 300_000 });
    const p2 = refreshSession.getOrLoad('document-space:projects', loader, { ttlMs: 300_000 });

    expect(loader).toHaveBeenCalledTimes(1);
    resolveLoader([{ id: 'fresh-space' }]);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual([{ id: 'fresh-space' }]);
    expect(r2).toEqual([{ id: 'fresh-space' }]);
  });

  it('deletes stale entry without recording refreshedKeys when shouldCache is false or entry exceeds 2 MiB', async () => {
    const store = new CacheStore();
    store.set('user:alice:non-cacheable', { id: 'stale-1' }, { ttlMs: 300_000 });
    store.set('user:alice:oversized', { id: 'stale-2' }, { ttlMs: 300_000 });
    store.set('user:bob:non-cacheable', { id: 'bob-warm' }, { ttlMs: 300_000 });

    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });

    const nonCacheableLoader = vi
      .fn<() => Promise<{ id: string }>>()
      .mockResolvedValueOnce({ id: 'skip-me' })
      .mockResolvedValueOnce({ id: 'now-cacheable' });

    const r1 = await refreshSession.getOrLoad('non-cacheable', nonCacheableLoader, {
      ttlMs: 300_000,
      shouldCache: (v) => v.id !== 'skip-me',
    });
    expect(r1).toEqual({ id: 'skip-me' });
    expect(store.get('user:alice:non-cacheable')).toBeUndefined();
    expect(store.get('user:bob:non-cacheable')).toEqual({ id: 'bob-warm' });

    // Because key was not added to refreshedKeys, a second call in the same session still calls loader
    const r2 = await refreshSession.getOrLoad('non-cacheable', nonCacheableLoader, {
      ttlMs: 300_000,
      shouldCache: (v) => v.id !== 'skip-me',
    });
    expect(r2).toEqual({ id: 'now-cacheable' });
    expect(nonCacheableLoader).toHaveBeenCalledTimes(2);
    expect(store.get('user:alice:non-cacheable')).toEqual({ id: 'now-cacheable' });

    const oversizedPayload = { data: 'x'.repeat(2 * 1024 * 1024 + 64) };
    const oversizedLoader = vi
      .fn()
      .mockResolvedValueOnce(oversizedPayload)
      .mockResolvedValueOnce({ data: 'small-recovery' });

    const bigResult = await refreshSession.getOrLoad('oversized', oversizedLoader, {
      ttlMs: 300_000,
    });
    expect(bigResult).toEqual(oversizedPayload);
    expect(store.get('user:alice:oversized')).toBeUndefined();

    const recoveryResult = await refreshSession.getOrLoad('oversized', oversizedLoader, {
      ttlMs: 300_000,
    });
    expect(recoveryResult).toEqual({ data: 'small-recovery' });
    expect(oversizedLoader).toHaveBeenCalledTimes(2);
  });

  it('preserves existing warm entry during bypassRead when shouldCache is false and preserveOnBypassSkip is true', async () => {
    const store = new CacheStore();
    store.set('user:alice:source-parser:form:pdf-1', { status: 'ok', fields: { a: '1' } }, {
      ttlMs: 120_000,
    });

    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });

    const loader = vi
      .fn<() => Promise<{ status: string; fields?: Record<string, string> }>>()
      .mockResolvedValueOnce({ status: 'source_error' })
      .mockResolvedValueOnce({ status: 'ok', fields: { a: '2' } });

    const r1 = await refreshSession.getOrLoad('source-parser:form:pdf-1', loader, {
      ttlMs: 120_000,
      shouldCache: (v) => v.status !== 'source_error',
      preserveOnBypassSkip: true,
    });
    expect(r1).toEqual({ status: 'source_error' });
    expect(store.get('user:alice:source-parser:form:pdf-1')).toEqual({
      status: 'ok',
      fields: { a: '1' },
    });

    // Because refreshedKeys was not recorded, a second call in the same session still bypasses read
    const r2 = await refreshSession.getOrLoad('source-parser:form:pdf-1', loader, {
      ttlMs: 120_000,
      shouldCache: (v) => v.status !== 'source_error',
      preserveOnBypassSkip: true,
    });
    expect(r2).toEqual({ status: 'ok', fields: { a: '2' } });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.get('user:alice:source-parser:form:pdf-1')).toEqual({
      status: 'ok',
      fields: { a: '2' },
    });
  });

  it('preserves prior cached entry and does not record refreshedKeys when loader throws', async () => {
    const store = new CacheStore();
    store.set('user:alice:document-space:projects', [{ id: 'warm-space' }], {
      ttlMs: 300_000,
    });
    store.set('user:bob:document-space:projects', [{ id: 'bob-warm-space' }], {
      ttlMs: 300_000,
    });

    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });

    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValueOnce([{ id: 'recovered-space' }]);

    await expect(
      refreshSession.getOrLoad('document-space:projects', loader, { ttlMs: 300_000 })
    ).rejects.toThrow('503 Service Unavailable');

    // Prior warm entry for alice (and bob) is preserved
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'warm-space' }]);
    expect(store.get('user:bob:document-space:projects')).toEqual([{ id: 'bob-warm-space' }]);

    // Because key was not added to refreshedKeys, a retry in the same session still bypasses read
    const retried = await refreshSession.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
    });
    expect(retried).toEqual([{ id: 'recovered-space' }]);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'recovered-space' }]);
  });

  it('skips CacheStore.set and refreshedKeys recording on Refresh when invalidateByTags advances epoch for entry tags during load', async () => {
    const store = new CacheStore();
    const refreshSession = new CacheSession({
      store,
      principalKey: 'user:alice',
      bypassRead: true,
    });

    let resolveFirst!: (value: Array<{ id: string }>) => void;
    const loader = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Array<{ id: string }>>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce([{ id: 'fresh-after-invalidation' }]);

    const firstPending = refreshSession.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });

    store.invalidateByTags(['space-type:projects']);
    resolveFirst([{ id: 'stale-before-invalidation' }]);

    const first = await firstPending;
    expect(first).toEqual([{ id: 'stale-before-invalidation' }]);
    expect(store.get('user:alice:document-space:projects')).toBeUndefined();

    // Because refreshedKeys was not recorded, a second read in the same Refresh session still calls loader
    const second = await refreshSession.getOrLoad('document-space:projects', loader, {
      ttlMs: 300_000,
      tags: ['space-type:projects'],
    });
    expect(second).toEqual([{ id: 'fresh-after-invalidation' }]);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.get('user:alice:document-space:projects')).toEqual([
      { id: 'fresh-after-invalidation' },
    ]);
  });

  it('still stores entry when invalidateByTags only touches unrelated tags during in-flight load', async () => {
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

    store.invalidateByTags(['space:unrelated-space']);
    resolveLoader(['fresh-projects']);

    const result = await pending;
    expect(result).toEqual(['fresh-projects']);
    expect(store.get('user:alice:document-space:projects')).toEqual(['fresh-projects']);
  });

  describe('getOrLoadMany', () => {
    it('short-circuits on empty targets without calling batchLoader', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });
      const batchLoader = vi.fn();

      const result = await session.getOrLoadMany([], batchLoader);

      expect(result.size).toBe(0);
      expect(batchLoader).not.toHaveBeenCalled();
    });

    it('returns cached hits and fetches only missed targets in a single batchLoader call', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });

      await session.getOrLoad('ns:item-1', async () => ({ v: 1 }), { ttlMs: 60_000 });

      const batchLoader = vi.fn(
        async (missed: readonly CacheBatchTarget<{ v: number }, { id: string }>[]) => {
          const out = new Map<string, { v: number }>();
          for (const item of missed) {
            out.set(item.key, { v: Number(item.target.id) });
          }
          return out;
        }
      );

      const result = await session.getOrLoadMany<{ v: number }, { id: string }>(
        [
          { key: 'ns:item-1', target: { id: '1' }, ttlMs: 60_000 },
          { key: 'ns:item-2', target: { id: '2' }, ttlMs: 60_000 },
          { key: 'ns:item-3', target: { id: '3' }, ttlMs: 60_000 },
        ],
        batchLoader
      );

      expect(batchLoader).toHaveBeenCalledTimes(1);
      expect(batchLoader.mock.calls[0]?.[0].map((t) => t.key)).toEqual(['ns:item-2', 'ns:item-3']);
      expect(result.get('ns:item-1')).toEqual({ v: 1 });
      expect(result.get('ns:item-2')).toEqual({ v: 2 });
      expect(result.get('ns:item-3')).toEqual({ v: 3 });
      expect(store.get('user:alice:ns:item-2')).toEqual({ v: 2 });
      expect(store.get('user:alice:ns:item-3')).toEqual({ v: 3 });
    });

    it('deduplicates duplicate keys within a call and across concurrent callers with fan-out', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });

      let resolveBatch!: (value: Map<string, string>) => void;
      const batchLoader = vi.fn<
        (missed: readonly CacheBatchTarget<string, string>[]) => Promise<Map<string, string>>
      >(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveBatch = resolve;
          })
      );

      const p1 = session.getOrLoadMany<string, string>(
        [
          { key: 'ns:a', target: 'a', ttlMs: 60_000 },
          { key: 'ns:a', target: 'a-dup', ttlMs: 60_000 },
          { key: 'ns:b', target: 'b', ttlMs: 60_000 },
        ],
        batchLoader
      );
      const p2 = session.getOrLoadMany<string, string>(
        [{ key: 'ns:b', target: 'b-other', ttlMs: 60_000 }],
        batchLoader
      );

      expect(batchLoader).toHaveBeenCalledTimes(1);
      expect(batchLoader.mock.calls[0]?.[0].map((t) => t.key)).toEqual(['ns:a', 'ns:b']);

      resolveBatch(
        new Map([
          ['ns:a', 'val-a'],
          ['ns:b', 'val-b'],
        ])
      );

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.get('ns:a')).toBe('val-a');
      expect(r1.get('ns:b')).toBe('val-b');
      expect(r2.get('ns:b')).toBe('val-b');
    });

    it('skips store.set and shouldCache when batchLoader omits a target key', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });
      const shouldCache = vi.fn(() => true);

      const batchLoader = vi.fn(async () => new Map([['ns:present', 'ok']]));

      const result = await session.getOrLoadMany(
        [
          { key: 'ns:present', target: 'present', ttlMs: 60_000, shouldCache },
          { key: 'ns:omitted', target: 'omitted', ttlMs: 60_000, shouldCache },
        ],
        batchLoader
      );

      expect(result.has('ns:present')).toBe(true);
      expect(result.has('ns:omitted')).toBe(false);
      expect(shouldCache).toHaveBeenCalledTimes(1);
      expect(store.get('user:alice:ns:omitted')).toBeUndefined();
    });

    it('supports per-target ttlMs, shouldCache, isNegative, tags, namespace, and CacheTelemetryLogger parity', async () => {
      vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
      const entries: CacheTelemetryLogEntry[] = [];
      const telemetryLogger = new CacheTelemetryLogger({
        sink: (entry) => entries.push(entry),
      });
      const store = new CacheStore();
      const session = new CacheSession({
        store,
        principalKey: 'user:alice',
        telemetryLogger,
      });

      const batchLoader = vi.fn(async () => ({
        'ns:pos': { status: 'found' as const },
        'ns:neg': { status: 'missing' as const },
        'ns:err': { status: 'error' as const },
      }));

      const result = await session.getOrLoadMany<
        { status: 'found' | 'missing' | 'error' },
        string
      >(
        [
          {
            key: 'ns:pos',
            target: 'pos',
            namespace: 'document-log',
            ttlMs: (v) => (v.status === 'found' ? 120_000 : 30_000),
            tags: ['log:sheet-1'],
            isNegative: (v) => v.status === 'missing',
            shouldCache: (v) => v.status !== 'error',
          },
          {
            key: 'ns:neg',
            target: 'neg',
            namespace: 'document-log',
            ttlMs: (v) => (v.status === 'found' ? 120_000 : 30_000),
            tags: ['log:sheet-1'],
            isNegative: (v) => v.status === 'missing',
            shouldCache: (v) => v.status !== 'error',
          },
          {
            key: 'ns:err',
            target: 'err',
            namespace: 'document-log',
            ttlMs: 60_000,
            tags: ['log:sheet-1'],
            shouldCache: (v) => v.status !== 'error',
          },
        ],
        batchLoader
      );

      expect(result.get('ns:pos')).toEqual({ status: 'found' });
      expect(result.get('ns:neg')).toEqual({ status: 'missing' });
      expect(result.get('ns:err')).toEqual({ status: 'error' });
      expect(store.get('user:alice:ns:pos')).toEqual({ status: 'found' });
      expect(store.get('user:alice:ns:neg')).toEqual({ status: 'missing' });
      expect(store.get('user:alice:ns:err')).toBeUndefined();

      const outcomes = entries
        .filter((e) => e.event === 'cache_operation')
        .map((e) => ({ namespace: e.namespace, outcome: e.outcome }));
      expect(outcomes).toEqual([
        { namespace: 'document-log', outcome: 'miss' },
        { namespace: 'document-log', outcome: 'negative' },
        { namespace: 'document-log', outcome: 'miss' },
      ]);

      store.invalidateByTags(['log:sheet-1']);
      expect(store.get('user:alice:ns:pos')).toBeUndefined();
      expect(store.get('user:alice:ns:neg')).toBeUndefined();
    });

    it('supports bypassRead coalescing and preserveOnBypassSkip', async () => {
      const store = new CacheStore();
      const warmSession = new CacheSession({ store, principalKey: 'user:alice' });
      await warmSession.getOrLoad('ns:k1', async () => ({ status: 'ok', v: 1 }), {
        ttlMs: 60_000,
      });

      const refreshSession = new CacheSession({
        store,
        principalKey: 'user:alice',
        bypassRead: true,
      });

      let resolveBatch!: (value: Map<string, { status: string; v: number }>) => void;
      const batchLoader = vi.fn(
        () =>
          new Promise<Map<string, { status: string; v: number }>>((resolve) => {
            resolveBatch = resolve;
          })
      );

      const p1 = refreshSession.getOrLoadMany(
        [
          {
            key: 'ns:k1',
            target: 'k1',
            ttlMs: 60_000,
            shouldCache: (v) => v.status === 'ok',
            preserveOnBypassSkip: true,
          },
        ],
        batchLoader
      );
      const p2 = refreshSession.getOrLoadMany(
        [
          {
            key: 'ns:k1',
            target: 'k1',
            ttlMs: 60_000,
            shouldCache: (v) => v.status === 'ok',
            preserveOnBypassSkip: true,
          },
        ],
        batchLoader
      );

      expect(batchLoader).toHaveBeenCalledTimes(1);
      resolveBatch(new Map([['ns:k1', { status: 'source_error', v: 0 }]]));

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.get('ns:k1')).toEqual({ status: 'source_error', v: 0 });
      expect(r2.get('ns:k1')).toEqual({ status: 'source_error', v: 0 });
      // Warm entry is preserved because preserveOnBypassSkip is true
      expect(store.get('user:alice:ns:k1')).toEqual({ status: 'ok', v: 1 });
    });

    it('races caller AbortSignal locally without cancelling shared batchLoader for other callers', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });

      let resolveBatch!: (value: Map<string, string>) => void;
      const batchLoader = vi.fn<
        (missed: readonly CacheBatchTarget<string, string>[]) => Promise<Map<string, string>>
      >(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveBatch = resolve;
          })
      );

      const controller1 = new AbortController();
      const controller2 = new AbortController();

      const p1 = session.getOrLoadMany(
        [{ key: 'ns:k1', target: 'k1', ttlMs: 60_000 }],
        batchLoader,
        { signal: controller1.signal }
      );
      const p2 = session.getOrLoadMany(
        [{ key: 'ns:k1', target: 'k1', ttlMs: 60_000 }],
        batchLoader,
        { signal: controller2.signal }
      );

      controller1.abort(new Error('caller 1 aborted'));
      await expect(p1).rejects.toThrow('caller 1 aborted');

      resolveBatch(new Map([['ns:k1', 'value-1']]));
      const r2 = await p2;
      expect(r2.get('ns:k1')).toBe('value-1');
      expect(store.get('user:alice:ns:k1')).toBe('value-1');
    });

    it('skips storing invalidated targets when epoch changes during in-flight batchLoader', async () => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });

      let resolveBatch!: (value: Map<string, string>) => void;
      const batchLoader = vi.fn<
        (missed: readonly CacheBatchTarget<string, string>[]) => Promise<Map<string, string>>
      >(
        () =>
          new Promise<Map<string, string>>((resolve) => {
            resolveBatch = resolve;
          })
      );

      const pending = session.getOrLoadMany(
        [
          { key: 'ns:k1', target: 'k1', ttlMs: 60_000, tags: ['log:s1'] },
          { key: 'ns:k2', target: 'k2', ttlMs: 60_000, tags: ['log:s2'] },
        ],
        batchLoader
      );

      store.invalidateByTags(['log:s1']);
      resolveBatch(
        new Map([
          ['ns:k1', 'stale'],
          ['ns:k2', 'fresh'],
        ])
      );

      const result = await pending;
      expect(result.get('ns:k1')).toBe('stale');
      expect(result.get('ns:k2')).toBe('fresh');
      expect(store.get('user:alice:ns:k1')).toBeUndefined();
      expect(store.get('user:alice:ns:k2')).toBe('fresh');
    });

    it('runs in disabled pass-through mode when principalKey is undefined or LIVE_API_CACHE_ENABLED=false', async () => {
      const store = new CacheStore();
      const noPrincipalSession = new CacheSession({ store, principalKey: undefined });
      const batchLoader = vi.fn(async () => new Map([['ns:k1', 'v1']]));

      const res1 = await noPrincipalSession.getOrLoadMany(
        [{ key: 'ns:k1', target: 'k1', ttlMs: 60_000 }],
        batchLoader
      );
      expect(res1.get('ns:k1')).toBe('v1');
      expect(store.getStats().size).toBe(0);

      vi.stubEnv('LIVE_API_CACHE_ENABLED', 'false');
      const disabledSession = new CacheSession({ store, principalKey: 'user:alice' });
      await disabledSession.getOrLoadMany(
        [{ key: 'ns:k1', target: 'k1', ttlMs: 60_000 }],
        batchLoader
      );
      expect(batchLoader).toHaveBeenCalledTimes(2);
      expect(store.getStats().size).toBe(0);
    });
  });
});
