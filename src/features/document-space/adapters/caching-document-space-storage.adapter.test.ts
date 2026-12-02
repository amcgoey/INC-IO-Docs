import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { DocumentSpaceStoragePort } from '../ports';
import { CachingDocumentSpaceStorageAdapter } from './caching-document-space-storage.adapter';

describe('CachingDocumentSpaceStorageAdapter', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('caches fetchSpaces for 5 minutes with space-type:<typeId> tag per principal', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const inner: DocumentSpaceStoragePort = {
      fetchSpaces: vi.fn().mockResolvedValue([
        { id: 's1', typeId: 'projects', name: 'Project 1', abstractStorageId: 's1' },
      ]),
      resolveStorageLocation: vi.fn(),
    };

    const adapter = new CachingDocumentSpaceStorageAdapter(inner, session);
    const config = { provider: 'google_drive', fetchMethod: 'shared_drives' };

    const first = await adapter.fetchSpaces(config, 'projects');
    const second = await adapter.fetchSpaces(config, 'projects');

    expect(first).toEqual([
      { id: 's1', typeId: 'projects', name: 'Project 1', abstractStorageId: 's1' },
    ]);
    expect(second).toEqual(first);
    expect(inner.fetchSpaces).toHaveBeenCalledTimes(1);

    // Still cached before 5 minutes
    vi.advanceTimersByTime(299_999);
    await adapter.fetchSpaces(config, 'projects');
    expect(inner.fetchSpaces).toHaveBeenCalledTimes(1);

    // Expires at 5 minutes (300_000 ms)
    vi.advanceTimersByTime(1);
    await adapter.fetchSpaces(config, 'projects');
    expect(inner.fetchSpaces).toHaveBeenCalledTimes(2);
  });

  it('evicts cached fetchSpaces when space-type:<typeId> tag is invalidated', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const inner: DocumentSpaceStoragePort = {
      fetchSpaces: vi
        .fn()
        .mockResolvedValueOnce([
          { id: 's1', typeId: 'projects', name: 'Project 1', abstractStorageId: 's1' },
        ])
        .mockResolvedValueOnce([
          { id: 's2', typeId: 'projects', name: 'Project 2', abstractStorageId: 's2' },
        ]),
      resolveStorageLocation: vi.fn(),
    };

    const adapter = new CachingDocumentSpaceStorageAdapter(inner, session);
    const config = { provider: 'google_drive', fetchMethod: 'shared_drives' };

    await adapter.fetchSpaces(config, 'projects');
    const evicted = store.invalidateByTags(['space-type:projects']);
    expect(evicted).toBe(1);

    const afterInvalidation = await adapter.fetchSpaces(config, 'projects');
    expect(afterInvalidation).toEqual([
      { id: 's2', typeId: 'projects', name: 'Project 2', abstractStorageId: 's2' },
    ]);
    expect(inner.fetchSpaces).toHaveBeenCalledTimes(2);
  });

  it('passes resolveStorageLocation straight through without caching', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:u1' });
    const inner: DocumentSpaceStoragePort = {
      fetchSpaces: vi.fn(),
      resolveStorageLocation: vi.fn().mockResolvedValue({
        provider: 'google_drive',
        locationId: 'folder-1',
        folderId: 'folder-1',
      }),
    };

    const adapter = new CachingDocumentSpaceStorageAdapter(inner, session);
    await adapter.resolveStorageLocation('folder-1');
    await adapter.resolveStorageLocation('folder-1');

    expect(inner.resolveStorageLocation).toHaveBeenCalledTimes(2);
    expect(store.getStats().size).toBe(0);
  });
});
