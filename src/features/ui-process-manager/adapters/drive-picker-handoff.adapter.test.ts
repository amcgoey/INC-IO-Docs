import { describe, it, expect, vi } from 'vitest';
import { DrivePickerHandoffAdapter } from './drive-picker-handoff.adapter';
import { PICKER_HANDOFF_LOAD_WARNING } from '../domain';
import type { GoogleDriveClient } from '../../../infrastructure/drive/drive-client';

function createMockDriveClient(overrides?: {
  listHandoffFiles?: ReturnType<typeof vi.fn>;
  downloadFileMedia?: ReturnType<typeof vi.fn>;
  trash?: ReturnType<typeof vi.fn>;
  findPickerStagingFolderId?: ReturnType<typeof vi.fn>;
  listStaleStagingChildren?: ReturnType<typeof vi.fn>;
}): GoogleDriveClient {
  return {
    listHandoffFiles: overrides?.listHandoffFiles ?? vi.fn().mockResolvedValue([]),
    downloadFileMedia: overrides?.downloadFileMedia ?? vi.fn(),
    trash: overrides?.trash ?? vi.fn().mockResolvedValue(undefined),
    findPickerStagingFolderId:
      overrides?.findPickerStagingFolderId ?? vi.fn().mockResolvedValue(undefined),
    listStaleStagingChildren:
      overrides?.listStaleStagingChildren ?? vi.fn().mockResolvedValue([]),
  } as unknown as GoogleDriveClient;
}

describe('DrivePickerHandoffAdapter', () => {
  const nowMs = Date.parse('2026-12-06T06:00:00.000Z');
  const freshCreatedTime = '2026-12-06T05:59:30.000Z';
  const expiredCreatedTime = '2026-12-06T05:57:59.000Z';

  it('consumes matching fresh handoff, validates schemaVersion 1, and trashes immediately', async () => {
    const payload = {
      schemaVersion: 1,
      createdAt: freshCreatedTime,
      contextKey: 'drive:items:file-1',
      files: [
        { id: 'up-1', name: 'Uploaded.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
        { id: 'drv-2', name: 'Picked.pdf', mimeType: 'application/pdf', origin: 'drive' },
      ],
    };
    const listHandoffFiles = vi.fn().mockResolvedValue([
      { id: 'handoff-1', name: 'picker-handoff-1.json', createdTime: freshCreatedTime, size: 256 },
    ]);
    const downloadFileMedia = vi
      .fn()
      .mockResolvedValue(new TextEncoder().encode(JSON.stringify(payload)));
    const trash = vi.fn().mockResolvedValue(undefined);

    const adapter = new DrivePickerHandoffAdapter({
      driveClient: createMockDriveClient({ listHandoffFiles, downloadFileMedia, trash }),
      env: 'dev',
    });

    const result = await adapter.consumeHandoff({ contextKey: 'drive:items:file-1', nowMs });

    expect(listHandoffFiles).toHaveBeenCalledWith('dev');
    expect(downloadFileMedia).toHaveBeenCalledWith('handoff-1', { knownSize: 256 });
    expect(trash).toHaveBeenCalledWith('handoff-1');
    expect(result).toEqual({
      files: payload.files,
      consumedHandoffId: 'handoff-1',
    });
  });

  it('trashes expired (> 2 min Drive server createdTime) handoffs without downloading media', async () => {
    const listHandoffFiles = vi.fn().mockResolvedValue([
      { id: 'handoff-old', name: 'old.json', createdTime: expiredCreatedTime, size: 100 },
    ]);
    const downloadFileMedia = vi.fn();
    const trash = vi.fn().mockResolvedValue(undefined);

    const adapter = new DrivePickerHandoffAdapter({
      driveClient: createMockDriveClient({ listHandoffFiles, downloadFileMedia, trash }),
      env: 'prod',
    });

    const result = await adapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });

    expect(downloadFileMedia).not.toHaveBeenCalled();
    expect(trash).toHaveBeenCalledWith('handoff-old');
    expect(result).toEqual({});
  });

  it('leaves non-matching contextKey handoffs untouched and trashes older same-contextKey duplicates', async () => {
    const otherTabPayload = {
      schemaVersion: 1,
      createdAt: freshCreatedTime,
      contextKey: 'gmail:message:other-msg',
      files: [{ id: 'x', name: 'Other.pdf', mimeType: 'application/pdf', origin: 'drive' }],
    };
    const newestMatchPayload = {
      schemaVersion: 1,
      createdAt: freshCreatedTime,
      contextKey: 'drive:homepage',
      files: [{ id: 'new-1', name: 'New.pdf', mimeType: 'application/pdf', origin: 'uploaded' }],
    };
    const olderMatchPayload = {
      schemaVersion: 1,
      createdAt: freshCreatedTime,
      contextKey: 'drive:homepage',
      files: [{ id: 'old-1', name: 'Old.pdf', mimeType: 'application/pdf', origin: 'uploaded' }],
    };

    const listHandoffFiles = vi.fn().mockResolvedValue([
      { id: 'h-other', name: 'other.json', createdTime: freshCreatedTime },
      { id: 'h-new', name: 'new.json', createdTime: freshCreatedTime },
      { id: 'h-old', name: 'old.json', createdTime: freshCreatedTime },
    ]);
    const downloadFileMedia = vi.fn(async (id: string) => {
      const map: Record<string, unknown> = {
        'h-other': otherTabPayload,
        'h-new': newestMatchPayload,
        'h-old': olderMatchPayload,
      };
      return new TextEncoder().encode(JSON.stringify(map[id]));
    });
    const trash = vi.fn().mockResolvedValue(undefined);

    const adapter = new DrivePickerHandoffAdapter({
      driveClient: createMockDriveClient({ listHandoffFiles, downloadFileMedia, trash }),
      env: 'dev',
    });

    const result = await adapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });

    expect(result.files).toEqual(newestMatchPayload.files);
    expect(trash).toHaveBeenCalledWith('h-new');
    expect(trash).toHaveBeenCalledWith('h-old');
    expect(trash).not.toHaveBeenCalledWith('h-other');
  });

  it('fails open with warning banner when listHandoffFiles or schema validation fails and swallows trash errors', async () => {
    const listHandoffFiles = vi.fn().mockRejectedValue(new Error('Drive 500'));
    const adapter = new DrivePickerHandoffAdapter({
      driveClient: createMockDriveClient({ listHandoffFiles }),
      env: 'dev',
    });

    const listErrResult = await adapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });
    expect(listErrResult).toEqual({ warning: PICKER_HANDOFF_LOAD_WARNING });

    const invalidPayload = { schemaVersion: 2, contextKey: 'drive:homepage', files: [] };
    const trashFailing = vi.fn().mockRejectedValue(new Error('trash failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const badAdapter = new DrivePickerHandoffAdapter({
        driveClient: createMockDriveClient({
          listHandoffFiles: vi.fn().mockResolvedValue([
            { id: 'h-bad', name: 'bad.json', createdTime: freshCreatedTime },
          ]),
          downloadFileMedia: vi
            .fn()
            .mockResolvedValue(new TextEncoder().encode(JSON.stringify(invalidPayload))),
          trash: trashFailing,
        }),
        env: 'dev',
      });

      const badResult = await badAdapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });
      expect(trashFailing).toHaveBeenCalledWith('h-bad');
      expect(badResult).toEqual({ warning: PICKER_HANDOFF_LOAD_WARNING });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('trashes oversized (> 1 MiB) handoff files without downloading media and fails open with warning', async () => {
    const listHandoffFiles = vi.fn().mockResolvedValue([
      {
        id: 'h-huge',
        name: 'huge.json',
        createdTime: freshCreatedTime,
        size: 1_048_577,
      },
    ]);
    const downloadFileMedia = vi.fn();
    const trash = vi.fn().mockResolvedValue(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const adapter = new DrivePickerHandoffAdapter({
        driveClient: createMockDriveClient({ listHandoffFiles, downloadFileMedia, trash }),
        env: 'dev',
      });

      const result = await adapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });

      expect(downloadFileMedia).not.toHaveBeenCalled();
      expect(trash).toHaveBeenCalledWith('h-huge');
      expect(result).toEqual({ warning: PICKER_HANDOFF_LOAD_WARNING });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('runs bounded 24h staging sweep on successful consume, excluding consumed files and handoff, and swallows sweep errors', async () => {
    const payload = {
      schemaVersion: 1,
      createdAt: freshCreatedTime,
      contextKey: 'drive:homepage',
      files: [
        { id: 'up-1', name: 'Uploaded.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
        { id: 'drv-2', name: 'Picked.pdf', mimeType: 'application/pdf', origin: 'drive' },
      ],
    };
    const listHandoffFiles = vi.fn().mockResolvedValue([
      { id: 'handoff-1', name: 'h.json', createdTime: freshCreatedTime, size: 200 },
    ]);
    const downloadFileMedia = vi
      .fn()
      .mockResolvedValue(new TextEncoder().encode(JSON.stringify(payload)));
    const trash = vi.fn().mockResolvedValue(undefined);
    const findPickerStagingFolderId = vi.fn().mockResolvedValue('staging-folder-1');
    const listStaleStagingChildren = vi
      .fn()
      .mockResolvedValue(['stale-1', 'up-1', 'drv-2', 'handoff-1', 'stale-2']);

    const adapter = new DrivePickerHandoffAdapter({
      driveClient: createMockDriveClient({
        listHandoffFiles,
        downloadFileMedia,
        trash,
        findPickerStagingFolderId,
        listStaleStagingChildren,
      }),
      env: 'prod',
    });

    const result = await adapter.consumeHandoff({ contextKey: 'drive:homepage', nowMs });

    expect(result).toEqual({
      files: payload.files,
      consumedHandoffId: 'handoff-1',
    });
    expect(findPickerStagingFolderId).toHaveBeenCalledWith('prod');
    expect(listStaleStagingChildren).toHaveBeenCalledWith(
      'staging-folder-1',
      new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()
    );
    expect(trash).toHaveBeenCalledWith('handoff-1');
    expect(trash).toHaveBeenCalledWith('stale-1');
    expect(trash).toHaveBeenCalledWith('stale-2');
    expect(trash).not.toHaveBeenCalledWith('up-1');
    expect(trash).not.toHaveBeenCalledWith('drv-2');
    expect(trash).toHaveBeenCalledTimes(3);

    // Sweep failure must still return consumed files cleanly
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const failingSweepAdapter = new DrivePickerHandoffAdapter({
        driveClient: createMockDriveClient({
          listHandoffFiles,
          downloadFileMedia,
          trash,
          findPickerStagingFolderId: vi.fn().mockRejectedValue(new Error('Sweep 500')),
        }),
        env: 'prod',
      });

      const sweepErrResult = await failingSweepAdapter.consumeHandoff({
        contextKey: 'drive:homepage',
        nowMs,
      });
      expect(sweepErrResult).toEqual({
        files: payload.files,
        consumedHandoffId: 'handoff-1',
      });
    } finally {
      warnSpy.mockRestore();
    }
  });
});
