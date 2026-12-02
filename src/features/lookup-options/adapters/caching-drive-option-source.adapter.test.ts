import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import {
  CacheTelemetryLogger,
  type CacheTelemetryLogEntry,
} from '../../../infrastructure/cache/cache-telemetry';
import type { DriveOptionSourcePort, LookupValidationStatus } from '../ports';
import { CachingDriveOptionSourceAdapter } from './caching-drive-option-source.adapter';

describe('CachingDriveOptionSourceAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('defines validateFolderExistence only when inner port defines it', () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const innerWithoutValidate: DriveOptionSourcePort = {
      listFoldersAtPath: vi.fn(),
    };
    const adapterWithout = new CachingDriveOptionSourceAdapter(innerWithoutValidate, session);
    expect(adapterWithout.validateFolderExistence).toBeUndefined();

    const innerWithValidate: DriveOptionSourcePort = {
      listFoldersAtPath: vi.fn(),
      validateFolderExistence: vi.fn(),
    };
    const adapterWith = new CachingDriveOptionSourceAdapter(innerWithValidate, session);
    expect(typeof adapterWith.validateFolderExistence).toBe('function');
  });

  it('caches listFoldersAtPath positive results for 120s with space:<spaceStorageId> tag and omits signal', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const listFoldersAtPath = vi.fn().mockResolvedValue({
      status: 'ready' as const,
      items: [{ key: 'Submittals', name: 'Submittals' }],
      targetPath: '01 Docs',
    });

    const adapter = new CachingDriveOptionSourceAdapter({ listFoldersAtPath }, session);
    const controller = new AbortController();

    const first = await adapter.listFoldersAtPath({
      spaceStorageId: 'space-folder-1',
      relativePath: '01 Docs',
      maxItems: 50,
      signal: controller.signal,
    });
    const second = await adapter.listFoldersAtPath({
      spaceStorageId: 'space-folder-1',
      relativePath: '01 Docs',
      maxItems: 50,
    });

    expect(first).toEqual(second);
    expect(listFoldersAtPath).toHaveBeenCalledTimes(1);
    expect(listFoldersAtPath).toHaveBeenCalledWith({
      spaceStorageId: 'space-folder-1',
      relativePath: '01 Docs',
      maxItems: 50,
    });
    expect(listFoldersAtPath.mock.calls[0]?.[0]).not.toHaveProperty('signal');

    vi.advanceTimersByTime(119_999);
    await adapter.listFoldersAtPath({
      spaceStorageId: 'space-folder-1',
      relativePath: '01 Docs',
      maxItems: 50,
    });
    expect(listFoldersAtPath).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await adapter.listFoldersAtPath({
      spaceStorageId: 'space-folder-1',
      relativePath: '01 Docs',
      maxItems: 50,
    });
    expect(listFoldersAtPath).toHaveBeenCalledTimes(2);
  });

  it.each(['empty', 'path_not_found', 'ambiguous_path'] as const)(
    'caches listFoldersAtPath negative status "%s" for 30s',
    async (status) => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });
      const listFoldersAtPath = vi.fn().mockResolvedValue({
        status,
        items: [],
        targetPath: '01 Docs',
      });

      const adapter = new CachingDriveOptionSourceAdapter({ listFoldersAtPath }, session);

      await adapter.listFoldersAtPath({ spaceStorageId: 'space-1', relativePath: '01 Docs' });
      await adapter.listFoldersAtPath({ spaceStorageId: 'space-1', relativePath: '01 Docs' });
      expect(listFoldersAtPath).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(29_999);
      await adapter.listFoldersAtPath({ spaceStorageId: 'space-1', relativePath: '01 Docs' });
      expect(listFoldersAtPath).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      await adapter.listFoldersAtPath({ spaceStorageId: 'space-1', relativePath: '01 Docs' });
      expect(listFoldersAtPath).toHaveBeenCalledTimes(2);
    }
  );

  it('never caches thrown errors from listFoldersAtPath', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const listFoldersAtPath = vi
      .fn()
      .mockRejectedValueOnce(new Error('Drive 503'))
      .mockResolvedValueOnce({
        status: 'ready' as const,
        items: [{ key: 'A', name: 'A' }],
        targetPath: 'root',
      });

    const adapter = new CachingDriveOptionSourceAdapter({ listFoldersAtPath }, session);

    await expect(adapter.listFoldersAtPath({ spaceStorageId: 'space-1' })).rejects.toThrow(
      'Drive 503'
    );
    const recovered = await adapter.listFoldersAtPath({ spaceStorageId: 'space-1' });
    expect(recovered.status).toBe('ready');
    expect(listFoldersAtPath).toHaveBeenCalledTimes(2);
  });

  it('caches validateFolderExistence valid result for 120s and omits signal', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const validateFolderExistence = vi.fn().mockResolvedValue({
      isValid: true,
      status: 'valid' as const,
      targetPath: '01 Docs',
      matchedTuple: { key: 'Submittals', name: 'Submittals' },
    });

    const adapter = new CachingDriveOptionSourceAdapter(
      { listFoldersAtPath: vi.fn(), validateFolderExistence },
      session
    );
    const controller = new AbortController();

    const first = await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      relativePath: '01 Docs',
      value: 'Submittals',
      allowUserInput: false,
      signal: controller.signal,
    });
    const second = await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      relativePath: '01 Docs',
      value: 'Submittals',
      allowUserInput: false,
    });

    expect(first).toEqual(second);
    expect(validateFolderExistence).toHaveBeenCalledTimes(1);
    expect(validateFolderExistence.mock.calls[0]?.[0]).not.toHaveProperty('signal');

    vi.advanceTimersByTime(120_000);
    await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      relativePath: '01 Docs',
      value: 'Submittals',
      allowUserInput: false,
    });
    expect(validateFolderExistence).toHaveBeenCalledTimes(2);
  });

  it.each([
    'option_not_found',
    'path_not_found',
    'ambiguous_path',
    'ambiguous_option',
  ] as const)('caches validateFolderExistence negative status "%s" for 30s', async (status) => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const validateFolderExistence = vi.fn().mockResolvedValue({
      isValid: false,
      status,
      targetPath: '01 Docs',
    });

    const adapter = new CachingDriveOptionSourceAdapter(
      { listFoldersAtPath: vi.fn(), validateFolderExistence },
      session
    );

    await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      value: 'Missing',
    });
    await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      value: 'Missing',
    });
    expect(validateFolderExistence).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(30_000);
    await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      value: 'Missing',
    });
    expect(validateFolderExistence).toHaveBeenCalledTimes(2);
  });

  it.each([
    'timeout',
    'error',
    'missing_space',
    'missing_log',
    'ambiguous_log',
    'config_error',
  ] satisfies LookupValidationStatus[])(
    'never caches validateFolderExistence transient/non-drive status "%s"',
    async (status) => {
      const store = new CacheStore();
      const session = new CacheSession({ store, principalKey: 'user:alice' });
      const validateFolderExistence = vi.fn().mockResolvedValue({
        isValid: false,
        status,
        targetPath: '01 Docs',
      });

      const adapter = new CachingDriveOptionSourceAdapter(
        { listFoldersAtPath: vi.fn(), validateFolderExistence },
        session
      );

      await adapter.validateFolderExistence!({ spaceStorageId: 'space-1', value: 'X' });
      await adapter.validateFolderExistence!({ spaceStorageId: 'space-1', value: 'X' });
      expect(validateFolderExistence).toHaveBeenCalledTimes(2);
    }
  );

  it('evicts both listFoldersAtPath and validateFolderExistence entries via space:<spaceStorageId> tag', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const listFoldersAtPath = vi.fn().mockResolvedValue({
      status: 'ready' as const,
      items: [{ key: 'A', name: 'A' }],
      targetPath: 'root',
    });
    const validateFolderExistence = vi.fn().mockResolvedValue({
      isValid: true,
      status: 'valid' as const,
      targetPath: 'root',
    });

    const adapter = new CachingDriveOptionSourceAdapter(
      { listFoldersAtPath, validateFolderExistence },
      session
    );

    await adapter.listFoldersAtPath({ spaceStorageId: 'space-42' });
    await adapter.validateFolderExistence!({ spaceStorageId: 'space-42', value: 'A' });
    expect(listFoldersAtPath).toHaveBeenCalledTimes(1);
    expect(validateFolderExistence).toHaveBeenCalledTimes(1);

    store.invalidateByTags(['space:space-42']);

    await adapter.listFoldersAtPath({ spaceStorageId: 'space-42' });
    await adapter.validateFolderExistence!({ spaceStorageId: 'space-42', value: 'A' });
    expect(listFoldersAtPath).toHaveBeenCalledTimes(2);
    expect(validateFolderExistence).toHaveBeenCalledTimes(2);
  });

  it('aborts waiting caller locally without cancelling shared single-flight Drive option load', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    let resolveLoad!: (value: {
      status: 'ready';
      items: Array<{ key: string; name: string }>;
      targetPath: string;
    }) => void;
    const listFoldersAtPath = vi.fn(
      () =>
        new Promise<{
          status: 'ready';
          items: Array<{ key: string; name: string }>;
          targetPath: string;
        }>((resolve) => {
          resolveLoad = resolve;
        })
    );

    const adapter = new CachingDriveOptionSourceAdapter({ listFoldersAtPath }, session);
    const controller1 = new AbortController();
    const controller2 = new AbortController();

    const p1 = adapter.listFoldersAtPath({
      spaceStorageId: 'space-1',
      signal: controller1.signal,
    });
    const p2 = adapter.listFoldersAtPath({
      spaceStorageId: 'space-1',
      signal: controller2.signal,
    });

    expect(listFoldersAtPath).toHaveBeenCalledTimes(1);
    controller1.abort(new Error('caller 1 timeout'));
    await expect(p1).rejects.toThrow('caller 1 timeout');

    resolveLoad({
      status: 'ready',
      items: [{ key: 'Submittals', name: 'Submittals' }],
      targetPath: 'root',
    });
    await expect(p2).resolves.toEqual({
      status: 'ready',
      items: [{ key: 'Submittals', name: 'Submittals' }],
      targetPath: 'root',
    });
  });

  it('emits outcome "negative" for negative cache writes when debug logs are enabled and uses drive-folder-exists namespace', async () => {
    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    const captured: CacheTelemetryLogEntry[] = [];
    const telemetryLogger = new CacheTelemetryLogger({
      sink: (entry) => captured.push(entry),
    });
    const store = new CacheStore();
    const session = new CacheSession({
      store,
      principalKey: 'user:alice',
      telemetryLogger,
    });

    const listFoldersAtPath = vi.fn().mockResolvedValue({
      status: 'empty' as const,
      items: [],
      targetPath: '01 Docs',
    });
    const validateFolderExistence = vi.fn().mockResolvedValue({
      isValid: false,
      status: 'option_not_found' as const,
      targetPath: '01 Docs',
    });

    const adapter = new CachingDriveOptionSourceAdapter(
      { listFoldersAtPath, validateFolderExistence },
      session
    );

    await adapter.listFoldersAtPath({
      spaceStorageId: 'space-1',
      relativePath: '01 Docs',
    });
    await adapter.validateFolderExistence!({
      spaceStorageId: 'space-1',
      relativePath: '01 Docs',
      value: 'Missing',
      allowUserInput: false,
    });

    expect(captured).toEqual([
      expect.objectContaining({
        severity: 'DEBUG',
        event: 'cache_operation',
        namespace: 'lookup-options:drive-folders',
        outcome: 'negative',
      }),
      expect.objectContaining({
        severity: 'DEBUG',
        event: 'cache_operation',
        namespace: 'lookup-options:drive-folder-exists',
        outcome: 'negative',
      }),
    ]);

    expect(
      store.get(
        `user:alice:${buildCacheKey('lookup-options:drive-folder-exists', ['space-1', '01 Docs', 'Missing', false])}`
      )
    ).toEqual({
      isValid: false,
      status: 'option_not_found',
      targetPath: '01 Docs',
    });
  });
});
