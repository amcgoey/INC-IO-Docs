import { describe, it, expect, vi } from 'vitest';
import { CacheStore } from '../infrastructure/cache/cache-store';
import { CacheSession } from '../infrastructure/cache/cache-session';
import type {
  CacheInvalidationLogInput,
  CacheTelemetryLoggerPort,
} from '../infrastructure/cache/cache-telemetry';
import type { DocumentServicePort, ProcessDocumentResult } from '../features/document/ports';
import { wrapDocumentServiceWithInvalidation } from './document-invalidation';

function seedDriveEntries(store: CacheStore) {
  store.set('user:alice:document-space:projects', [{ id: 'space-1' }], {
    ttlMs: 300_000,
    tags: ['space-type:projects'],
  });
  store.set('user:bob:document-space:projects', [{ id: 'space-1' }], {
    ttlMs: 300_000,
    tags: ['space-type:projects'],
  });
  store.set('user:alice:lookup:folders:storage-1', { folders: ['Submittal'] }, {
    ttlMs: 120_000,
    tags: ['space:storage-1'],
  });
  store.set('user:bob:lookup:folders:space-1', { folders: ['Submittal'] }, {
    ttlMs: 120_000,
    tags: ['space:space-1'],
  });
  store.set('user:alice:source-parser:drive-file:src-1', { id: 'src-1' }, {
    ttlMs: 300_000,
    tags: ['file:src-1'],
  });
  store.set('user:bob:source-parser:drive-file:step1-out', { id: 'step1-out' }, {
    ttlMs: 300_000,
    tags: ['file:step1-out'],
  });
  store.set('user:alice:source-parser:drive-file:final-out', { id: 'final-out' }, {
    ttlMs: 300_000,
    tags: ['file:final-out'],
  });
  store.set('user:alice:source-parser:drive-file:unrelated', { id: 'unrelated' }, {
    ttlMs: 300_000,
    tags: ['file:unrelated'],
  });
}

describe('wrapDocumentServiceWithInvalidation', () => {
  it('invalidates space-type, space, and file tags across all principals on workflow success and records on CacheSession', async () => {
    const store = new CacheStore();
    seedDriveEntries(store);
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const inner: DocumentServicePort & { initialize: ReturnType<typeof vi.fn<() => Promise<void>>> } = {
      initialize: vi.fn().mockResolvedValue(undefined),
      processDocument: vi.fn().mockResolvedValue({
        success: true,
        workflowName: 'file_document',
        data: {
          type: 'submittal',
          data: {},
          space: {
            id: 'space-1',
            name: 'Project One',
            typeId: 'projects',
            abstractStorageId: 'storage-1',
          },
          sourceFiles: [{ id: 'src-1', origin: 'drive' }],
        },
        activities: [],
        outputs: [],
        stepResults: [
          {
            stepId: 'step1',
            activityType: 'DUPLICATE_FILE',
            output: {
              success: true,
              files: [{ id: 'step1-out', name: 'Copy.pdf' }],
            },
          },
        ],
        files: [{ id: 'final-out', name: 'Final.pdf' }],
      } satisfies ProcessDocumentResult),
    };

    const wrapped = wrapDocumentServiceWithInvalidation(inner, {
      cacheStore: store,
      session,
    });

    await wrapped.initialize();
    expect(inner.initialize).toHaveBeenCalledTimes(1);

    const result = await wrapped.processDocument({
      type: 'submittal',
      data: {},
      space: {
        id: 'space-1',
        name: 'Project One',
        typeId: 'projects',
        abstractStorageId: 'storage-1',
      },
      sourceFiles: [{ id: 'src-1' }],
    });

    expect(result.success).toBe(true);
    expect(store.get('user:alice:document-space:projects')).toBeUndefined();
    expect(store.get('user:bob:document-space:projects')).toBeUndefined();
    expect(store.get('user:alice:lookup:folders:storage-1')).toBeUndefined();
    expect(store.get('user:bob:lookup:folders:space-1')).toBeUndefined();
    expect(store.get('user:alice:source-parser:drive-file:src-1')).toBeUndefined();
    expect(store.get('user:bob:source-parser:drive-file:step1-out')).toBeUndefined();
    expect(store.get('user:alice:source-parser:drive-file:final-out')).toBeUndefined();
    expect(store.get('user:alice:source-parser:drive-file:unrelated')).toEqual({ id: 'unrelated' });

    const summary = session.getSummary();
    expect(summary.invalidatedTagPrefixes).toEqual(
      expect.arrayContaining(['space-type:', 'space:', 'file:'])
    );
    expect(summary.invalidatedTagsCount).toBe(6);
  });

  it('invalidates on partial failure (success: false) when workflow executed and emits INFO log for POST /documents', async () => {
    const store = new CacheStore();
    seedDriveEntries(store);
    const invalidationLogs: CacheInvalidationLogInput[] = [];
    const telemetryLogger: CacheTelemetryLoggerPort = {
      logTurnSummary: vi.fn(),
      logInvalidation: (entry) => invalidationLogs.push(entry),
      logOperation: vi.fn(),
    };

    const inner: DocumentServicePort = {
      processDocument: vi.fn().mockResolvedValue({
        success: false,
        errors: ['Step 2 failed'],
        workflowName: 'file_document',
        stepResults: [
          {
            stepId: 'step1',
            activityType: 'MOVE_FILE',
            output: {
              success: true,
              files: [{ id: 'step1-out', name: 'Moved.pdf' }],
            },
          },
        ],
      } satisfies ProcessDocumentResult),
    };

    const wrapped = wrapDocumentServiceWithInvalidation(inner, {
      cacheStore: store,
      telemetryLogger,
      logSource: 'POST /documents',
    });

    const result = await wrapped.processDocument({
      type: 'submittal',
      data: {},
      space: {
        id: 'space-1',
        name: 'Project One',
        typeId: 'projects',
        abstractStorageId: 'storage-1',
      },
      sourceFiles: [{ id: 'src-1' }],
    });

    expect(result.success).toBe(false);
    expect(store.get('user:alice:document-space:projects')).toBeUndefined();
    expect(store.get('user:alice:lookup:folders:storage-1')).toBeUndefined();
    expect(store.get('user:alice:source-parser:drive-file:src-1')).toBeUndefined();
    expect(store.get('user:bob:source-parser:drive-file:step1-out')).toBeUndefined();

    expect(invalidationLogs).toHaveLength(1);
    expect(invalidationLogs[0]).toMatchObject({
      source: 'POST /documents',
      evictedEntries: 6,
      invalidatedTagsCount: 5,
    });
  });

  it('skips invalidation on pre-workflow validation no-op', async () => {
    const store = new CacheStore();
    seedDriveEntries(store);
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const logInvalidation = vi.fn();
    const telemetryLogger: CacheTelemetryLoggerPort = {
      logTurnSummary: vi.fn(),
      logInvalidation,
      logOperation: vi.fn(),
    };

    const inner: DocumentServicePort = {
      processDocument: vi.fn().mockResolvedValue({
        success: false,
        errors: ['Missing required field'],
      } satisfies ProcessDocumentResult),
    };

    const wrapped = wrapDocumentServiceWithInvalidation(inner, {
      cacheStore: store,
      session,
      telemetryLogger,
      logSource: 'POST /documents',
    });

    const result = await wrapped.processDocument({
      type: 'submittal',
      data: {},
      space: {
        id: 'space-1',
        name: 'Project One',
        typeId: 'projects',
        abstractStorageId: 'storage-1',
      },
      sourceFiles: [{ id: 'src-1' }],
    });

    expect(result.success).toBe(false);
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'space-1' }]);
    expect(store.get('user:alice:lookup:folders:storage-1')).toEqual({ folders: ['Submittal'] });
    expect(store.get('user:alice:source-parser:drive-file:src-1')).toEqual({ id: 'src-1' });
    expect(session.getSummary().invalidatedTagsCount).toBe(0);
    expect(logInvalidation).not.toHaveBeenCalled();
  });

  it('invalidates on post-dispatch throw and skips pre-dispatch throw when dispatch tracker is provided', async () => {
    const store = new CacheStore();
    seedDriveEntries(store);
    let dispatchCount = 0;

    const inner: DocumentServicePort = {
      processDocument: vi
        .fn()
        .mockImplementationOnce(async () => {
          // Pre-dispatch throw (dispatchCount unchanged)
          throw new Error('Schema lookup failed before dispatch');
        })
        .mockImplementationOnce(async () => {
          // Post-dispatch throw (dispatchCount incremented)
          dispatchCount += 1;
          throw new Error('Drive API failed mid-dispatch');
        }),
    };

    const wrapped = wrapDocumentServiceWithInvalidation(inner, {
      cacheStore: store,
      getDispatchCount: () => dispatchCount,
    });

    const payload = {
      type: 'submittal',
      data: {},
      space: {
        id: 'space-1',
        name: 'Project One',
        typeId: 'projects',
        abstractStorageId: 'storage-1',
      },
      sourceFiles: [{ id: 'src-1' }],
    };

    await expect(wrapped.processDocument(payload)).rejects.toThrow(
      'Schema lookup failed before dispatch'
    );
    expect(store.get('user:alice:document-space:projects')).toEqual([{ id: 'space-1' }]);

    await expect(wrapped.processDocument(payload)).rejects.toThrow(
      'Drive API failed mid-dispatch'
    );
    expect(store.get('user:alice:document-space:projects')).toBeUndefined();
    expect(store.get('user:alice:lookup:folders:storage-1')).toBeUndefined();
    expect(store.get('user:alice:source-parser:drive-file:src-1')).toBeUndefined();
  });
});
