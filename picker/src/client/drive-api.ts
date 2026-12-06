import type {
  DriveHandoffPayload,
  FileOrigin,
  PickerDocumentInfo,
  PickerEnv,
} from './types.js';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

export class DriveApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

function stagingFolderNameForEnv(env: PickerEnv): string {
  return env === 'prod'
    ? 'INC-IO Docs (Temp Staging)'
    : 'INC-IO Docs (Temp Staging - Dev)';
}

function generateRandom6(): string {
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 6);
}

/**
 * Discovers the canonical My Drive staging folder for the environment,
 * creating it in My Drive root if none exists.
 */
export async function ensureStagingFolder(
  fetchFn: typeof fetch,
  accessToken: string,
  env: PickerEnv,
): Promise<string> {
  const query = [
    `mimeType = '${FOLDER_MIME_TYPE}'`,
    'trashed = false',
    "'root' in parents",
    `appProperties has { key='incIoRole' and value='picker-staging' }`,
    `appProperties has { key='incIoEnv' and value='${env}' }`,
  ].join(' and ');

  const searchUrl = new URL(DRIVE_FILES_API);
  searchUrl.searchParams.set('q', query);
  searchUrl.searchParams.set('spaces', 'drive');
  searchUrl.searchParams.set('corpora', 'user');
  searchUrl.searchParams.set('orderBy', 'createdTime asc');
  searchUrl.searchParams.set('pageSize', '10');
  searchUrl.searchParams.set('fields', 'files(id,name,createdTime)');

  const listRes = await fetchFn(searchUrl.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!listRes.ok) {
    throw new DriveApiError(`Failed to query staging folder (${listRes.status})`, listRes.status);
  }

  const listData = (await listRes.json()) as { files?: Array<{ id?: string }> };
  const existingId = listData.files?.[0]?.id;
  if (existingId) {
    return existingId;
  }

  const createRes = await fetchFn(`${DRIVE_FILES_API}?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: stagingFolderNameForEnv(env),
      mimeType: FOLDER_MIME_TYPE,
      parents: ['root'],
      appProperties: {
        incIoRole: 'picker-staging',
        incIoEnv: env,
      },
    }),
  });

  if (!createRes.ok) {
    throw new DriveApiError(`Failed to create staging folder (${createRes.status})`, createRes.status);
  }

  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new DriveApiError('Staging folder creation returned no id', 500);
  }

  return created.id;
}

/**
 * Classifies a picked item as 'uploaded' or 'drive', falling back to Drive files.get
 * when parentId is omitted and safely defaulting to 'drive' on 403/404 or missing parents.
 */
export async function classifyPickerDocOrigin(
  fetchFn: typeof fetch,
  accessToken: string,
  doc: PickerDocumentInfo,
  stagingFolderId: string,
): Promise<FileOrigin> {
  if (doc.driveId) {
    return 'drive';
  }
  if (doc.parentId) {
    return doc.parentId === stagingFolderId ? 'uploaded' : 'drive';
  }

  try {
    const fileUrl = `${DRIVE_FILES_API}/${encodeURIComponent(doc.id)}?fields=parents&supportsAllDrives=true`;
    const res = await fetchFn(fileUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) {
      return 'drive';
    }
    const data = (await res.json()) as { parents?: unknown };
    if (Array.isArray(data.parents) && data.parents.includes(stagingFolderId)) {
      return 'uploaded';
    }
    return 'drive';
  } catch {
    return 'drive';
  }
}

/**
 * Writes the schemaVersion: 1 handoff JSON file into the staging folder via
 * a single atomic uploadType=multipart request.
 */
export async function writeHandoffFile(
  fetchFn: typeof fetch,
  accessToken: string,
  env: PickerEnv,
  stagingFolderId: string,
  payload: DriveHandoffPayload,
  nowMs: number = Date.now(),
  randomSuffix: string = generateRandom6(),
): Promise<string> {
  const fileName = `picker-handoff-${nowMs}-${randomSuffix}.json`;
  const boundary = `inc_io_handoff_${nowMs}_${randomSuffix}`;
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    parents: [stagingFolderId],
    appProperties: {
      incIoRole: 'picker-handoff',
      incIoEnv: env,
    },
  };

  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(payload),
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetchFn(DRIVE_UPLOAD_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });

  if (!res.ok) {
    throw new DriveApiError(`Failed to write handoff file (${res.status})`, res.status);
  }

  const created = (await res.json()) as { id?: string };
  if (!created.id) {
    throw new DriveApiError('Handoff write returned no file id', 500);
  }

  return created.id;
}

const SWEEP_AGE_MS = 24 * 60 * 60 * 1000;
const SWEEP_MAX_ITEMS = 20;

/**
 * Best-effort async sweep that trashes up to 20 non-trashed children of
 * stagingFolderId created more than 24 hours ago. Swallows all errors.
 */
export async function sweepExpiredStagingFiles(
  fetchFn: typeof fetch,
  accessToken: string,
  stagingFolderId: string,
  nowMs: number = Date.now(),
): Promise<void> {
  try {
    const cutoffIso = new Date(nowMs - SWEEP_AGE_MS).toISOString();
    const safeFolderId = stagingFolderId.replace(/'/g, "\\'");
    const query = [
      `'${safeFolderId}' in parents`,
      'trashed = false',
      `createdTime < '${cutoffIso}'`,
    ].join(' and ');

    const searchUrl = new URL(DRIVE_FILES_API);
    searchUrl.searchParams.set('q', query);
    searchUrl.searchParams.set('spaces', 'drive');
    searchUrl.searchParams.set('corpora', 'user');
    searchUrl.searchParams.set('pageSize', String(SWEEP_MAX_ITEMS));
    searchUrl.searchParams.set('fields', 'files(id)');

    const listRes = await fetchFn(searchUrl.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!listRes.ok) {
      return;
    }

    const listData = (await listRes.json()) as { files?: Array<{ id?: unknown }> };
    const fileIds = (listData.files ?? [])
      .map((f) => (typeof f.id === 'string' ? f.id : ''))
      .filter((id) => id.length > 0)
      .slice(0, SWEEP_MAX_ITEMS);

    await Promise.allSettled(
      fileIds.map((fileId) =>
        fetchFn(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ trashed: true }),
        }),
      ),
    );
  } catch {
    // Best-effort sweep: swallow errors so Picker flow is never disrupted.
  }
}
