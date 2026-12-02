import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { DriveSourceContextClientPort } from '../ports';
import { CachingDriveSourceContextClientAdapter } from './caching-drive-source-context-client.adapter';

describe('CachingDriveSourceContextClientAdapter', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('caches getFile for 2 minutes with file:<fileId> tag per principal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const inner: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'file-1',
        name: 'Submittal.pdf',
        parents: ['folder-1'],
        driveId: 'drive-1',
      }),
    };

    const adapter = new CachingDriveSourceContextClientAdapter(inner, session);

    const first = await adapter.getFile('file-1');
    const second = await adapter.getFile('file-1');

    expect(first).toEqual({
      id: 'file-1',
      name: 'Submittal.pdf',
      parents: ['folder-1'],
      driveId: 'drive-1',
    });
    expect(second).toEqual(first);
    expect(inner.getFile).toHaveBeenCalledTimes(1);

    // Still cached before 2 minutes (120_000 ms)
    vi.advanceTimersByTime(119_999);
    await adapter.getFile('file-1');
    expect(inner.getFile).toHaveBeenCalledTimes(1);

    // Expires at 2 minutes (120_000 ms)
    vi.advanceTimersByTime(1);
    await adapter.getFile('file-1');
    expect(inner.getFile).toHaveBeenCalledTimes(2);
  });

  it('evicts cached getFile when file:<fileId> tag is invalidated', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const inner: DriveSourceContextClientPort = {
      getFile: vi
        .fn()
        .mockResolvedValueOnce({ id: 'file-1', name: 'Old.pdf' })
        .mockResolvedValueOnce({ id: 'file-1', name: 'New.pdf' }),
    };

    const adapter = new CachingDriveSourceContextClientAdapter(inner, session);

    await adapter.getFile('file-1');
    const evicted = store.invalidateByTags(['file:file-1']);
    expect(evicted).toBe(1);

    const refreshed = await adapter.getFile('file-1');
    expect(refreshed.name).toBe('New.pdf');
    expect(inner.getFile).toHaveBeenCalledTimes(2);
  });

  it('defines listSharedDrives only when the inner port defines it', () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });

    const withoutSharedDrives: DriveSourceContextClientPort = {
      getFile: vi.fn(),
    };
    const adapterWithout = new CachingDriveSourceContextClientAdapter(
      withoutSharedDrives,
      session
    );
    expect(adapterWithout.listSharedDrives).toBeUndefined();

    const withSharedDrives: DriveSourceContextClientPort = {
      getFile: vi.fn(),
      listSharedDrives: vi.fn(),
    };
    const adapterWith = new CachingDriveSourceContextClientAdapter(
      withSharedDrives,
      session
    );
    expect(typeof adapterWith.listSharedDrives).toBe('function');
  });

  it('caches listSharedDrives for 5 minutes without mutation tags and keys by options', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const listSharedDrives = vi.fn().mockResolvedValue({
      drives: [{ id: 'drive-1', name: 'Project 1' }],
    });
    const inner: DriveSourceContextClientPort = {
      getFile: vi.fn(),
      listSharedDrives,
    };

    const adapter = new CachingDriveSourceContextClientAdapter(inner, session);

    const first = await adapter.listSharedDrives!();
    const second = await adapter.listSharedDrives!();
    expect(first).toEqual({ drives: [{ id: 'drive-1', name: 'Project 1' }] });
    expect(second).toEqual(first);
    expect(listSharedDrives).toHaveBeenCalledTimes(1);

    // Distinct options produce a distinct cache entry
    await adapter.listSharedDrives!({ pageSize: 50, pageToken: 'next-1' });
    expect(listSharedDrives).toHaveBeenCalledTimes(2);

    // Still cached before 5 minutes (300_000 ms)
    vi.advanceTimersByTime(299_999);
    await adapter.listSharedDrives!();
    expect(listSharedDrives).toHaveBeenCalledTimes(2);

    // Expires at 5 minutes (300_000 ms)
    vi.advanceTimersByTime(1);
    await adapter.listSharedDrives!();
    expect(listSharedDrives).toHaveBeenCalledTimes(3);
  });

  it('does not cache getFile errors across sessions', async () => {
    const store = new CacheStore();
    const err404 = Object.assign(new Error('Not Found'), { statusCode: 404 });
    const inner: DriveSourceContextClientPort = {
      getFile: vi
        .fn()
        .mockRejectedValueOnce(err404)
        .mockResolvedValueOnce({ id: 'file-1', name: 'Recovered.pdf' }),
    };

    const session1 = new CacheSession({ store, principalKey: 'user:u1' });
    const adapter1 = new CachingDriveSourceContextClientAdapter(inner, session1);
    await expect(adapter1.getFile('file-1')).rejects.toThrow('Not Found');

    const session2 = new CacheSession({ store, principalKey: 'user:u1' });
    const adapter2 = new CachingDriveSourceContextClientAdapter(inner, session2);
    const recovered = await adapter2.getFile('file-1');
    expect(recovered.name).toBe('Recovered.pdf');
    expect(inner.getFile).toHaveBeenCalledTimes(2);
  });
});
