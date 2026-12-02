import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { LogDiscoveryPort, LogResolutionCandidate } from '../ports';
import { CachingLogDiscoveryAdapter } from './caching-log-discovery.adapter';

describe('CachingLogDiscoveryAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('attaches optional methods only when defined on inner LogDiscoveryPort', () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const minimalInner: LogDiscoveryPort = {
      searchSpreadsheets: vi.fn(),
    };
    const minimalAdapter = new CachingLogDiscoveryAdapter(minimalInner, session);
    expect(minimalAdapter.getFile).toBeUndefined();
    expect(minimalAdapter.resolveFolderPath).toBeUndefined();
    expect(minimalAdapter.ensureFolderPath).toBeUndefined();
    expect(minimalAdapter.copyFile).toBeUndefined();

    const fullInner: LogDiscoveryPort = {
      searchSpreadsheets: vi.fn(),
      getFile: vi.fn(),
      resolveFolderPath: vi.fn(),
      ensureFolderPath: vi.fn(),
      copyFile: vi.fn(),
    };
    const fullAdapter = new CachingLogDiscoveryAdapter(fullInner, session);
    expect(typeof fullAdapter.getFile).toBe('function');
    expect(typeof fullAdapter.resolveFolderPath).toBe('function');
    expect(typeof fullAdapter.ensureFolderPath).toBe('function');
    expect(typeof fullAdapter.copyFile).toBe('function');
  });

  it('caches non-empty searchSpreadsheets results for 120s, decouples AbortSignal, and tags discovery:spreadsheets + space:<sharedDriveId>', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const candidates: LogResolutionCandidate[] = [
      { id: 'sheet-1', name: 'Submittal Log', parents: ['folder-1'] },
    ];
    const searchSpreadsheets = vi.fn().mockResolvedValue(candidates);

    const adapter = new CachingLogDiscoveryAdapter({ searchSpreadsheets }, session);
    const controller = new AbortController();

    const query = {
      targetName: 'Submittal Log',
      exactMatch: true,
      sharedDriveId: 'drive-1',
      mimeTypes: ['application/vnd.google-apps.spreadsheet'],
    };

    const first = await adapter.searchSpreadsheets(query, { signal: controller.signal });
    const second = await adapter.searchSpreadsheets(query);

    expect(first).toEqual(candidates);
    expect(second).toEqual(candidates);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(1);
    expect(searchSpreadsheets).toHaveBeenCalledWith(query);
    expect(searchSpreadsheets.mock.calls[0]?.[1]).toBeUndefined();

    vi.advanceTimersByTime(119_999);
    await adapter.searchSpreadsheets(query);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await adapter.searchSpreadsheets(query);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(2);
  });

  it('negative-caches empty searchSpreadsheets results for 30s and invalidates by discovery:spreadsheets or space:<sharedDriveId>', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const searchSpreadsheets = vi.fn().mockResolvedValue([]);

    const adapter = new CachingLogDiscoveryAdapter({ searchSpreadsheets }, session);
    const queryWithDrive = { targetName: 'Missing Log', sharedDriveId: 'drive-42' };

    expect(await adapter.searchSpreadsheets(queryWithDrive)).toEqual([]);
    expect(await adapter.searchSpreadsheets(queryWithDrive)).toEqual([]);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(29_999);
    await adapter.searchSpreadsheets(queryWithDrive);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await adapter.searchSpreadsheets(queryWithDrive);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(2);

    // Tag invalidation by space:<sharedDriveId>
    store.invalidateByTags(['space:drive-42']);
    await adapter.searchSpreadsheets(queryWithDrive);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(3);

    // Tag invalidation by discovery:spreadsheets
    store.invalidateByTags(['discovery:spreadsheets']);
    await adapter.searchSpreadsheets(queryWithDrive);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(4);
  });

  it('never caches thrown errors from searchSpreadsheets or getFile', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const searchSpreadsheets = vi.fn().mockRejectedValueOnce(new Error('Drive 500')).mockResolvedValueOnce([]);
    const getFile = vi.fn().mockRejectedValueOnce(new Error('Drive 503')).mockResolvedValueOnce({
      id: 'file-1',
      name: 'Log.xlsx',
    });

    const adapter = new CachingLogDiscoveryAdapter({ searchSpreadsheets, getFile }, session);

    await expect(adapter.searchSpreadsheets({ targetName: 'Log' })).rejects.toThrow('Drive 500');
    await expect(adapter.searchSpreadsheets({ targetName: 'Log' })).resolves.toEqual([]);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(2);

    await expect(adapter.getFile!('file-1')).rejects.toThrow('Drive 503');
    await expect(adapter.getFile!('file-1')).resolves.toEqual({ id: 'file-1', name: 'Log.xlsx' });
    expect(getFile).toHaveBeenCalledTimes(2);
  });

  it('caches getFile for 120s with log:<fileId> tag and decouples AbortSignal', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const metadata = { id: 'file-1', name: 'Submittal Log', driveId: 'drive-1' };
    const getFile = vi.fn().mockResolvedValue(metadata);

    const adapter = new CachingLogDiscoveryAdapter({ searchSpreadsheets: vi.fn(), getFile }, session);
    const controller = new AbortController();

    const first = await adapter.getFile!('file-1', { signal: controller.signal });
    const second = await adapter.getFile!('file-1');

    expect(first).toEqual(metadata);
    expect(second).toEqual(metadata);
    expect(getFile).toHaveBeenCalledTimes(1);
    expect(getFile).toHaveBeenCalledWith('file-1');

    vi.advanceTimersByTime(119_999);
    await adapter.getFile!('file-1');
    expect(getFile).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await adapter.getFile!('file-1');
    expect(getFile).toHaveBeenCalledTimes(2);

    store.invalidateByTags(['log:file-1']);
    await adapter.getFile!('file-1');
    expect(getFile).toHaveBeenCalledTimes(3);
  });

  it('caches resolveFolderPath for 120s with space:<rootFolderId> tag and decouples AbortSignal', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const folder = { id: 'folder-submittals', name: 'Submittals' };
    const resolveFolderPath = vi.fn().mockResolvedValue(folder);

    const adapter = new CachingLogDiscoveryAdapter(
      { searchSpreadsheets: vi.fn(), resolveFolderPath },
      session
    );
    const controller = new AbortController();

    const first = await adapter.resolveFolderPath!('root-1', ['02 Logs', 'Submittals'], {
      signal: controller.signal,
    });
    const second = await adapter.resolveFolderPath!('root-1', ['02 Logs', 'Submittals']);

    expect(first).toEqual(folder);
    expect(second).toEqual(folder);
    expect(resolveFolderPath).toHaveBeenCalledTimes(1);
    expect(resolveFolderPath).toHaveBeenCalledWith('root-1', ['02 Logs', 'Submittals']);

    vi.advanceTimersByTime(120_000);
    await adapter.resolveFolderPath!('root-1', ['02 Logs', 'Submittals']);
    expect(resolveFolderPath).toHaveBeenCalledTimes(2);

    store.invalidateByTags(['space:root-1']);
    await adapter.resolveFolderPath!('root-1', ['02 Logs', 'Submittals']);
    expect(resolveFolderPath).toHaveBeenCalledTimes(3);
  });

  it('passes ensureFolderPath and copyFile through uncached', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const ensureFolderPath = vi.fn().mockResolvedValue({ id: 'folder-1', name: 'Logs' });
    const copyFile = vi.fn().mockResolvedValue({ id: 'copy-1', name: 'New Log' });

    const adapter = new CachingLogDiscoveryAdapter(
      { searchSpreadsheets: vi.fn(), ensureFolderPath, copyFile },
      session
    );

    await adapter.ensureFolderPath!('root-1', ['Logs']);
    await adapter.ensureFolderPath!('root-1', ['Logs']);
    expect(ensureFolderPath).toHaveBeenCalledTimes(2);

    await adapter.copyFile!('tpl-1', { targetFolderId: 'folder-1', newName: 'New Log' });
    await adapter.copyFile!('tpl-1', { targetFolderId: 'folder-1', newName: 'New Log' });
    expect(copyFile).toHaveBeenCalledTimes(2);
  });

  it('isolates cache entries by principalKey, passes through when undefined, and supports bypassRead refresh', async () => {
    const store = new CacheStore();
    const searchSpreadsheets = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'alice-log', name: 'Log' }])
      .mockResolvedValueOnce([{ id: 'bob-log', name: 'Log' }])
      .mockResolvedValueOnce([{ id: 'alice-refreshed', name: 'Log' }])
      .mockResolvedValue([{ id: 'anon-log', name: 'Log' }]);

    const inner: LogDiscoveryPort = { searchSpreadsheets };
    const aliceAdapter = new CachingLogDiscoveryAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    const bobAdapter = new CachingLogDiscoveryAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:bob' })
    );

    expect(await aliceAdapter.searchSpreadsheets({ targetName: 'Log' })).toEqual([
      { id: 'alice-log', name: 'Log' },
    ]);
    expect(await bobAdapter.searchSpreadsheets({ targetName: 'Log' })).toEqual([
      { id: 'bob-log', name: 'Log' },
    ]);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(2);

    // Refresh bypasses warm cache and updates it
    const refreshAdapter = new CachingLogDiscoveryAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice', bypassRead: true })
    );
    expect(await refreshAdapter.searchSpreadsheets({ targetName: 'Log' })).toEqual([
      { id: 'alice-refreshed', name: 'Log' },
    ]);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(3);

    // Subsequent normal read for Alice sees refreshed value
    expect(await aliceAdapter.searchSpreadsheets({ targetName: 'Log' })).toEqual([
      { id: 'alice-refreshed', name: 'Log' },
    ]);
    expect(searchSpreadsheets).toHaveBeenCalledTimes(3);

    // Unauthenticated / principalKey undefined passes through
    const anonAdapter = new CachingLogDiscoveryAdapter(
      inner,
      new CacheSession({ store, principalKey: undefined })
    );
    await anonAdapter.searchSpreadsheets({ targetName: 'Log' });
    await anonAdapter.searchSpreadsheets({ targetName: 'Log' });
    expect(searchSpreadsheets).toHaveBeenCalledTimes(5);
  });
});
