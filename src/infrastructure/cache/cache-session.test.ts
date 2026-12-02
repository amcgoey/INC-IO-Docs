import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore } from './cache-store';
import { CacheSession } from './cache-session';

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
});
