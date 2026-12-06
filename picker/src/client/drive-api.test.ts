import { describe, expect, it, vi } from 'vitest';
import {
  classifyPickerDocOrigin,
  ensureStagingFolder,
  writeHandoffFile,
} from './drive-api.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ensureStagingFolder', () => {
  it('queries My Drive root with createdTime asc and returns files[0].id when present', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        files: [
          { id: 'folder-oldest', name: 'INC-IO Docs (Temp Staging - Dev)' },
          { id: 'folder-newer', name: 'INC-IO Docs (Temp Staging - Dev)' },
        ],
      }),
    );

    const folderId = await ensureStagingFolder(fetchMock, 'tok-123', 'dev');

    expect(folderId).toBe('folder-oldest');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [urlStr, init] = fetchMock.mock.calls[0]!;
    const url = new URL(String(urlStr));
    expect(url.origin + url.pathname).toBe('https://www.googleapis.com/drive/v3/files');
    expect(url.searchParams.get('spaces')).toBe('drive');
    expect(url.searchParams.get('corpora')).toBe('user');
    expect(url.searchParams.get('orderBy')).toBe('createdTime asc');
    expect(url.searchParams.get('pageSize')).toBe('10');
    const q = url.searchParams.get('q') ?? '';
    expect(q).toContain("'root' in parents");
    expect(q).toContain("incIoRole' and value='picker-staging");
    expect(q).toContain("incIoEnv' and value='dev");
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok-123');
  });

  it('creates dev staging folder in My Drive root when absent', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(jsonResponse({ id: 'created-dev-folder' }));

    const folderId = await ensureStagingFolder(fetchMock, 'tok-123', 'dev');

    expect(folderId).toBe('created-dev-folder');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [createUrl, createInit] = fetchMock.mock.calls[1]!;
    expect(String(createUrl)).toContain('https://www.googleapis.com/drive/v3/files');
    expect(createInit?.method).toBe('POST');
    const body = JSON.parse(String(createInit?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      name: 'INC-IO Docs (Temp Staging - Dev)',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
      appProperties: {
        incIoRole: 'picker-staging',
        incIoEnv: 'dev',
      },
    });
  });

  it('creates prod staging folder with prod name when absent', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(jsonResponse({ id: 'created-prod-folder' }));

    const folderId = await ensureStagingFolder(fetchMock, 'tok-123', 'prod');

    expect(folderId).toBe('created-prod-folder');
    const [, createInit] = fetchMock.mock.calls[1]!;
    const body = JSON.parse(String(createInit?.body)) as Record<string, unknown>;
    expect(body['name']).toBe('INC-IO Docs (Temp Staging)');
    expect(body['appProperties']).toEqual({
      incIoRole: 'picker-staging',
      incIoEnv: 'prod',
    });
  });
});

describe('classifyPickerDocOrigin', () => {
  it('short-circuits items with driveId to drive without calling files.get', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    const origin = await classifyPickerDocOrigin(
      fetchMock,
      'tok-123',
      { id: 'f1', name: 'Spec.pdf', mimeType: 'application/pdf', driveId: 'sd-1', parentId: 'staging-1' },
      'staging-1',
    );

    expect(origin).toBe('drive');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies doc with parentId === stagingFolderId as uploaded without calling files.get', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    const origin = await classifyPickerDocOrigin(
      fetchMock,
      'tok-123',
      { id: 'f2', name: 'Upload.pdf', mimeType: 'application/pdf', parentId: 'staging-1' },
      'staging-1',
    );

    expect(origin).toBe('uploaded');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies doc with other parentId as drive without calling files.get', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    const origin = await classifyPickerDocOrigin(
      fetchMock,
      'tok-123',
      { id: 'f3', name: 'Existing.pdf', mimeType: 'application/pdf', parentId: 'other-folder' },
      'staging-1',
    );

    expect(origin).toBe('drive');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to files.get with supportsAllDrives=true when parentId is omitted', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ parents: ['staging-1'] }));

    const origin = await classifyPickerDocOrigin(
      fetchMock,
      'tok-123',
      { id: 'f4', name: 'UploadedNoParent.pdf', mimeType: 'application/pdf' },
      'staging-1',
    );

    expect(origin).toBe('uploaded');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [urlStr] = fetchMock.mock.calls[0]!;
    const url = new URL(String(urlStr));
    expect(url.pathname).toBe('/drive/v3/files/f4');
    expect(url.searchParams.get('fields')).toBe('parents');
    expect(url.searchParams.get('supportsAllDrives')).toBe('true');
  });

  it.each([403, 404])(
    'safely defaults to drive when files.get returns %i',
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ error: { code: status } }, status));

      const origin = await classifyPickerDocOrigin(
        fetchMock,
        'tok-123',
        { id: 'f5', name: 'Restricted.pdf', mimeType: 'application/pdf' },
        'staging-1',
      );

      expect(origin).toBe('drive');
    },
  );

  it('safely defaults to drive when files.get omits parents', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({}));

    const origin = await classifyPickerDocOrigin(
      fetchMock,
      'tok-123',
      { id: 'f6', name: 'NoParents.pdf', mimeType: 'application/pdf' },
      'staging-1',
    );

    expect(origin).toBe('drive');
  });
});

describe('writeHandoffFile', () => {
  it('writes atomic uploadType=multipart schemaVersion 1 JSON into stagingFolderId', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ id: 'handoff-file-1' }),
    );

    const payload = {
      schemaVersion: 1 as const,
      createdAt: '2026-12-06T03:00:00.000Z',
      contextKey: 'drive:homepage',
      files: [
        {
          id: 'f1',
          name: 'Upload.pdf',
          mimeType: 'application/pdf',
          origin: 'uploaded' as const,
        },
      ],
    };

    const resultId = await writeHandoffFile(
      fetchMock,
      'tok-123',
      'dev',
      'staging-1',
      payload,
      1733454000000,
      'abc123',
    );

    expect(resultId).toBe('handoff-file-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [urlStr, init] = fetchMock.mock.calls[0]!;
    expect(String(urlStr)).toBe(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    );
    expect(init?.method).toBe('POST');

    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer tok-123');
    const contentType = headers.get('Content-Type') ?? '';
    expect(contentType).toMatch(/^multipart\/related; boundary=/);

    const body = String(init?.body);
    expect(body).toContain('"name":"picker-handoff-1733454000000-abc123.json"');
    expect(body).toContain('"parents":["staging-1"]');
    expect(body).toContain('"appProperties":{"incIoRole":"picker-handoff","incIoEnv":"dev"}');
    expect(body).toContain(JSON.stringify(payload));
  });
});
