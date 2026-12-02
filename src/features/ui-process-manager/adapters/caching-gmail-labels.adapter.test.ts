import { describe, it, expect, vi, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { GmailLabelMapPort } from '../ports';
import { CachingGmailLabelMapAdapter } from './caching-gmail-labels.adapter';

describe('CachingGmailLabelMapAdapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('caches frozen label map for 5 minutes (300_000 ms) per principalKey under gmail namespace', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));

    const store = new CacheStore();
    const inner: GmailLabelMapPort = {
      getLabelMap: vi
        .fn()
        .mockResolvedValueOnce({ Label_1: 'Projects/123 Main St' })
        .mockResolvedValueOnce({ Label_1: 'Projects/123 Main St', Label_2: 'Submittals' })
        .mockResolvedValueOnce({ Label_B: 'Bob Label' }),
    };

    const aliceSession1 = new CacheSession({ store, principalKey: 'user:alice' });
    const aliceAdapter1 = new CachingGmailLabelMapAdapter(inner, aliceSession1);
    const res1 = await aliceAdapter1.getLabelMap('tok-alice');
    expect(res1).toEqual({ Label_1: 'Projects/123 Main St' });
    expect(Object.isFrozen(res1)).toBe(true);
    expect(inner.getLabelMap).toHaveBeenCalledTimes(1);
    expect(inner.getLabelMap).toHaveBeenCalledWith('tok-alice');

    // Warm hit within 5 min TTL
    vi.advanceTimersByTime(299_999);
    const aliceSession2 = new CacheSession({ store, principalKey: 'user:alice' });
    const aliceAdapter2 = new CachingGmailLabelMapAdapter(inner, aliceSession2);
    const res2 = await aliceAdapter2.getLabelMap('tok-alice');
    expect(res2).toEqual({ Label_1: 'Projects/123 Main St' });
    expect(inner.getLabelMap).toHaveBeenCalledTimes(1);
    expect(aliceSession2.getSummary().namespaces).toEqual({
      gmail: expect.objectContaining({ hits: 1, misses: 0 }),
    });

    // After 5 min TTL expires, re-fetches
    vi.advanceTimersByTime(2);
    const aliceSession3 = new CacheSession({ store, principalKey: 'user:alice' });
    const aliceAdapter3 = new CachingGmailLabelMapAdapter(inner, aliceSession3);
    const res3 = await aliceAdapter3.getLabelMap('tok-alice');
    expect(res3).toEqual({ Label_1: 'Projects/123 Main St', Label_2: 'Submittals' });
    expect(inner.getLabelMap).toHaveBeenCalledTimes(2);

    // Different principalKey is isolated
    const bobSession = new CacheSession({ store, principalKey: 'user:bob' });
    const bobAdapter = new CachingGmailLabelMapAdapter(inner, bobSession);
    const bobRes = await bobAdapter.getLabelMap('tok-bob');
    expect(bobRes).toEqual({ Label_B: 'Bob Label' });
    expect(inner.getLabelMap).toHaveBeenCalledTimes(3);
  });

  it('does not cache thrown errors and preserves warm entry on bypassRead failure', async () => {
    const store = new CacheStore();
    const inner: GmailLabelMapPort = {
      getLabelMap: vi
        .fn()
        .mockRejectedValueOnce(new Error('Transient 503'))
        .mockResolvedValueOnce({ Label_1: 'Warm Label' })
        .mockRejectedValueOnce(new Error('Refresh failed')),
    };

    const s1 = new CacheSession({ store, principalKey: 'user:alice' });
    await expect(new CachingGmailLabelMapAdapter(inner, s1).getLabelMap()).rejects.toThrow(
      'Transient 503'
    );

    // Next call retries because error was not cached
    const s2 = new CacheSession({ store, principalKey: 'user:alice' });
    const warm = await new CachingGmailLabelMapAdapter(inner, s2).getLabelMap();
    expect(warm).toEqual({ Label_1: 'Warm Label' });
    expect(inner.getLabelMap).toHaveBeenCalledTimes(2);

    // Refresh bypass fails -> error propagates, warm entry remains intact
    const s3 = new CacheSession({ store, principalKey: 'user:alice', bypassRead: true });
    await expect(new CachingGmailLabelMapAdapter(inner, s3).getLabelMap()).rejects.toThrow(
      'Refresh failed'
    );

    const s4 = new CacheSession({ store, principalKey: 'user:alice' });
    const stillWarm = await new CachingGmailLabelMapAdapter(inner, s4).getLabelMap();
    expect(stillWarm).toEqual({ Label_1: 'Warm Label' });
    expect(inner.getLabelMap).toHaveBeenCalledTimes(3);
  });

  it('passes through without caching when principalKey is undefined while still returning frozen map', async () => {
    const store = new CacheStore();
    const inner: GmailLabelMapPort = {
      getLabelMap: vi.fn().mockResolvedValue({ Label_1: 'Pass-through' }),
    };

    const s1 = new CacheSession({ store, principalKey: undefined });
    const s2 = new CacheSession({ store, principalKey: undefined });
    const res1 = await new CachingGmailLabelMapAdapter(inner, s1).getLabelMap();
    const res2 = await new CachingGmailLabelMapAdapter(inner, s2).getLabelMap();

    expect(res1).toEqual({ Label_1: 'Pass-through' });
    expect(res2).toEqual({ Label_1: 'Pass-through' });
    expect(Object.isFrozen(res1)).toBe(true);
    expect(inner.getLabelMap).toHaveBeenCalledTimes(2);
  });
});
