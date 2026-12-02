import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore, LIVE_API_CACHE_DEFAULT_MAX_BYTES, LIVE_API_CACHE_MAX_ENTRY_BYTES, LIVE_API_CACHE_MAX_TTL_MS } from './cache-store';

describe('CacheStore', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('defaults maxBytes to 128 MiB and reads LIVE_API_CACHE_MAX_BYTES', () => {
    const defaultStore = new CacheStore();
    expect(defaultStore.getStats().maxBytes).toBe(128 * 1024 * 1024);
    expect(LIVE_API_CACHE_DEFAULT_MAX_BYTES).toBe(128 * 1024 * 1024);

    vi.stubEnv('LIVE_API_CACHE_MAX_BYTES', '65536');
    const envStore = new CacheStore();
    expect(envStore.getStats().maxBytes).toBe(65536);
  });

  it.each(['0', '-100', '1.5', 'not-a-number', '', 'Infinity'])(
    'throws RangeError at startup when LIVE_API_CACHE_MAX_BYTES is invalid (%s)',
    (badValue) => {
      vi.stubEnv('LIVE_API_CACHE_MAX_BYTES', badValue);
      expect(() => new CacheStore()).toThrow(RangeError);
    }
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'throws RangeError when options.maxBytes is invalid (%s)',
    (badValue) => {
      expect(() => new CacheStore({ maxBytes: badValue })).toThrow(RangeError);
    }
  );

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY, LIVE_API_CACHE_MAX_TTL_MS + 1])(
    'throws RangeError on invalid ttlMs (%s) without silent clamping',
    (badTtl) => {
      const store = new CacheStore();
      expect(() => store.set('k', { a: 1 }, { ttlMs: badTtl })).toThrow(RangeError);
    }
  );

  it('deep-freezes values on set and does not call JSON.stringify on get hits', () => {
    const store = new CacheStore();
    const input = { nested: { items: [{ id: '1' }] } };

    store.set('k1', input, { ttlMs: 60_000 });

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const hit = store.get<typeof input>('k1');

    expect(hit).toEqual(input);
    expect(Object.isFrozen(hit)).toBe(true);
    expect(Object.isFrozen(hit?.nested)).toBe(true);
    expect(Object.isFrozen(hit?.nested.items)).toBe(true);
    expect(Object.isFrozen(hit?.nested.items[0])).toBe(true);
    expect(stringifySpy).not.toHaveBeenCalled();
    stringifySpy.mockRestore();
  });

  it('evicts entries after TTL expiration', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const store = new CacheStore();
    store.set('k1', { ok: true }, { ttlMs: 5_000 });
    expect(store.get('k1')).toEqual({ ok: true });

    vi.advanceTimersByTime(4_999);
    expect(store.get('k1')).toEqual({ ok: true });

    vi.advanceTimersByTime(1);
    expect(store.get('k1')).toBeUndefined();
    expect(store.getStats().size).toBe(0);
    expect(store.getStats().totalBytes).toBe(0);
  });

  it('evicts least-recently-used entries when maxBytes is exceeded', () => {
    const store = new CacheStore({ maxBytes: 75 });

    const storedA = store.set('a', { text: 'aaaaaaaaaaaaaaaaaaaa' }, { ttlMs: 60_000 });
    const storedB = store.set('b', { text: 'bbbbbbbbbbbbbbbbbbbb' }, { ttlMs: 60_000 });
    expect(storedA).toBe(true);
    expect(storedB).toBe(true);

    // Touch 'a' so 'b' becomes LRU
    expect(store.get('a')).toBeDefined();

    // Adding 'c' should evict 'b' while keeping 'a'
    const storedC = store.set('c', { text: 'cccccccccccccccccccc' }, { ttlMs: 60_000 });
    expect(storedC).toBe(true);
    expect(store.get('a')).toBeDefined();
    expect(store.get('b')).toBeUndefined();
    expect(store.get('c')).toBeDefined();
  });

  it('skips entries exceeding the 2 MiB per-entry cap without evicting warm entries', () => {
    const store = new CacheStore({ maxBytes: 4 * 1024 * 1024 });
    store.set('warm', { ok: true }, { ttlMs: 60_000 });

    const oversized = { payload: 'x'.repeat(LIVE_API_CACHE_MAX_ENTRY_BYTES + 1) };
    const stored = store.set('oversized', oversized, { ttlMs: 60_000 });

    expect(stored).toBe(false);
    expect(store.get('oversized')).toBeUndefined();
    expect(store.get('warm')).toEqual({ ok: true });
  });

  it('invalidates entries across all principals by tag and increments invalidationEpoch', () => {
    const store = new CacheStore();
    const initialEpoch = store.getInvalidationEpoch();

    store.set('user:u1:doc-space:projects', [{ id: 'p1' }], {
      ttlMs: 60_000,
      tags: ['space-type:projects', 'space:p1'],
    });
    store.set('user:u2:doc-space:projects', [{ id: 'p1' }], {
      ttlMs: 60_000,
      tags: ['space-type:projects', 'space:p1'],
    });
    store.set('user:u1:doc-space:proposals', [{ id: 'pr1' }], {
      ttlMs: 60_000,
      tags: ['space-type:proposals'],
    });

    const evicted = store.invalidateByTags(['space-type:projects']);
    expect(evicted).toBe(2);
    expect(store.getInvalidationEpoch()).toBe(initialEpoch + 1);
    expect(store.get('user:u1:doc-space:projects')).toBeUndefined();
    expect(store.get('user:u2:doc-space:projects')).toBeUndefined();
    expect(store.get('user:u1:doc-space:proposals')).toEqual([{ id: 'pr1' }]);
  });

  it('reports entries, bytes, and resetting evictionsDelta via getStats()', () => {
    const store = new CacheStore({ maxBytes: 75 });

    expect(store.getStats()).toMatchObject({
      entries: 0,
      bytes: 0,
      evictionsDelta: 0,
    });

    store.set('a', { text: 'aaaaaaaaaaaaaaaaaaaa' }, { ttlMs: 60_000, tags: ['space:s1'] });
    store.set('b', { text: 'bbbbbbbbbbbbbbbbbbbb' }, { ttlMs: 60_000, tags: ['space:s2'] });
    // Triggers LRU eviction of 'a'
    store.set('c', { text: 'cccccccccccccccccccc' }, { ttlMs: 60_000, tags: ['space:s1'] });

    const afterLru = store.getStats();
    expect(afterLru.entries).toBe(2);
    expect(afterLru.bytes).toBeGreaterThan(0);
    expect(afterLru.evictionsDelta).toBe(1);

    // Subsequent read with no new evictions resets evictionsDelta to 0
    expect(store.getStats().evictionsDelta).toBe(0);

    // Tag invalidation evictions are also reflected in evictionsDelta
    store.invalidateByTags(['space:s1']);
    const afterTagEvict = store.getStats();
    expect(afterTagEvict.entries).toBe(1);
    expect(afterTagEvict.evictionsDelta).toBe(1);
    expect(store.getStats().evictionsDelta).toBe(0);
  });
});
