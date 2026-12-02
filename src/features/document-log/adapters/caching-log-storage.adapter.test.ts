import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { LogStoragePort, ReadLogRowsResult, ReadNamedRangeEntry } from '../ports';
import { CachingLogStorageAdapter } from './caching-log-storage.adapter';

const BASE_TARGET = {
  spreadsheetId: 'sheet-1',
  sheetName: 'Log',
  rangeName: 'LogTable',
  extentMarker: 'END_OF_LOG',
  groupDividerMarker: 'GROUP_DIVIDER',
};

describe('CachingLogStorageAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('attaches optional writeRowsBatch and readNamedRanges only when defined on inner LogStoragePort', () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const minimalInner: LogStoragePort = {
      insertRow: vi.fn(),
      readRows: vi.fn(),
    };
    const minimalAdapter = new CachingLogStorageAdapter(minimalInner, session);
    expect(minimalAdapter.writeRowsBatch).toBeUndefined();
    expect(minimalAdapter.readNamedRanges).toBeUndefined();

    const fullInner: LogStoragePort = {
      insertRow: vi.fn(),
      readRows: vi.fn(),
      writeRowsBatch: vi.fn(),
      readNamedRanges: vi.fn(),
    };
    const fullAdapter = new CachingLogStorageAdapter(fullInner, session);
    expect(typeof fullAdapter.writeRowsBatch).toBe('function');
    expect(typeof fullAdapter.readNamedRanges).toBe('function');
  });

  it('caches readRows for 60s and invalidates by log:<spreadsheetId>', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const rowsResult: ReadLogRowsResult = {
      headers: ['ID', 'Title'],
      formulaColumns: [],
      rows: [{ rowNumber: 2, values: { ID: '1', Title: 'Row 1' } }],
    };
    const readRows = vi.fn().mockResolvedValue(rowsResult);

    const adapter = new CachingLogStorageAdapter(
      { insertRow: vi.fn(), readRows },
      session
    );

    const request = { target: BASE_TARGET, linkColumns: ['ID'] };
    expect(await adapter.readRows(request)).toEqual(rowsResult);
    expect(await adapter.readRows(request)).toEqual(rowsResult);
    expect(readRows).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_999);
    await adapter.readRows(request);
    expect(readRows).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await adapter.readRows(request);
    expect(readRows).toHaveBeenCalledTimes(2);

    store.invalidateByTags(['log:sheet-1']);
    await adapter.readRows(request);
    expect(readRows).toHaveBeenCalledTimes(3);
  });

  it('caches readNamedRanges per target (120s found, 30s missing_range), batches only missed targets, and decouples AbortSignal', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const readNamedRanges = vi
      .fn()
      .mockResolvedValueOnce({
        statuses: { status: 'found', values: [['Open'], ['Closed']] },
        missing: { status: 'missing_range', errorMessage: 'Missing' },
      } satisfies Record<string, ReadNamedRangeEntry>)
      .mockResolvedValueOnce({
        missing: { status: 'found', values: [['Recovered']] },
        extra: { status: 'found', values: [['Extra']] },
      } satisfies Record<string, ReadNamedRangeEntry>)
      .mockResolvedValueOnce({
        statuses: { status: 'found', values: [['Reloaded']] },
      } satisfies Record<string, ReadNamedRangeEntry>);

    const adapter = new CachingLogStorageAdapter(
      { insertRow: vi.fn(), readRows: vi.fn(), readNamedRanges },
      session
    );

    const controller = new AbortController();
    const first = await adapter.readNamedRanges!(
      {
        spreadsheetId: 'sheet-1',
        targets: [
          { key: 'statuses', sheetName: '_Config', rangeName: 'Statuses' },
          { key: 'missing', sheetName: '_Config', rangeName: 'MissingRange' },
        ],
      },
      { signal: controller.signal }
    );

    expect(first).toEqual({
      statuses: { status: 'found', values: [['Open'], ['Closed']] },
      missing: { status: 'missing_range', errorMessage: 'Missing' },
    });
    expect(readNamedRanges).toHaveBeenCalledTimes(1);
    expect(readNamedRanges.mock.calls[0]?.[1]).toBeUndefined();
    expect(session.getSummary().namespaces['document-log']).toMatchObject({
      misses: 2,
      hits: 0,
    });

    // At 29s, both are still cached
    vi.advanceTimersByTime(29_999);
    await adapter.readNamedRanges!({
      spreadsheetId: 'sheet-1',
      targets: [
        { key: 'statuses', sheetName: '_Config', rangeName: 'Statuses' },
        { key: 'missing', sheetName: '_Config', rangeName: 'MissingRange' },
      ],
    });
    expect(readNamedRanges).toHaveBeenCalledTimes(1);

    // At 30s, negative 'missing_range' expires while 'found' stays warm; only missed + new target are fetched
    vi.advanceTimersByTime(1);
    const partial = await adapter.readNamedRanges!({
      spreadsheetId: 'sheet-1',
      targets: [
        { key: 'statuses', sheetName: '_Config', rangeName: 'Statuses' },
        { key: 'missing', sheetName: '_Config', rangeName: 'MissingRange' },
        { key: 'extra', sheetName: '_Config', rangeName: 'ExtraRange' },
      ],
    });

    expect(readNamedRanges).toHaveBeenCalledTimes(2);
    expect(readNamedRanges.mock.calls[1]?.[0].targets).toEqual([
      { key: 'missing', sheetName: '_Config', rangeName: 'MissingRange' },
      { key: 'extra', sheetName: '_Config', rangeName: 'ExtraRange' },
    ]);
    expect(partial).toEqual({
      statuses: { status: 'found', values: [['Open'], ['Closed']] },
      missing: { status: 'found', values: [['Recovered']] },
      extra: { status: 'found', values: [['Extra']] },
    });

    // Tag invalidation clears all targets for sheet-1
    store.invalidateByTags(['log:sheet-1']);
    await adapter.readNamedRanges!({
      spreadsheetId: 'sheet-1',
      targets: [{ key: 'statuses', sheetName: '_Config', rangeName: 'Statuses' }],
    });
    expect(readNamedRanges).toHaveBeenCalledTimes(3);
  });

  it('passes insertRow and writeRowsBatch through uncached', async () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });
    const insertRow = vi.fn().mockResolvedValue({ rowNumber: 3, action: 'inserted' as const });
    const writeRowsBatch = vi.fn().mockResolvedValue({ writtenRows: 2, groupCount: 1 });

    const adapter = new CachingLogStorageAdapter(
      { insertRow, readRows: vi.fn(), writeRowsBatch },
      session
    );

    const insertReq = { target: BASE_TARGET, rowData: { ID: '1' } };
    const batchReq = {
      target: BASE_TARGET,
      rows: [{ rowData: { ID: '1' }, targetKeys: { groupKey: 'G1', sortKey: '1' } }],
    };

    expect(await adapter.insertRow(insertReq)).toEqual({ rowNumber: 3, action: 'inserted' });
    expect(await adapter.insertRow(insertReq)).toEqual({ rowNumber: 3, action: 'inserted' });
    expect(insertRow).toHaveBeenCalledTimes(2);

    expect(await adapter.writeRowsBatch!(batchReq)).toEqual({ writtenRows: 2, groupCount: 1 });
    expect(await adapter.writeRowsBatch!(batchReq)).toEqual({ writtenRows: 2, groupCount: 1 });
    expect(writeRowsBatch).toHaveBeenCalledTimes(2);
  });
});
