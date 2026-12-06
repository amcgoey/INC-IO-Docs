import { Readable } from 'node:stream';
import { drive, type drive_v3 } from '@googleapis/drive';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { createMaxInMemoryFileBytesProvider } from '../manifest/app-manifest-provider';
import { KeyedAsyncLock } from '../sheets/keyed-lock';
import {
  executeWithRateLimitRetry,
  extractHttpStatusCode,
  formatErrorMessage,
  throwIfAborted,
  type GoogleApiRetryOptions,
} from '../google/retry';

const SHARED_DRIVE_FOLDER_LOCK = new KeyedAsyncLock();

export interface DriveShortcutDetails {
  targetId?: string | undefined;
  targetMimeType?: string | undefined;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  parents?: string[] | undefined;
  mimeType?: string | undefined;
  size?: number | undefined;
  webViewLink?: string | undefined;
  driveId?: string | undefined;
  createdTime?: string | undefined;
  modifiedTime?: string | undefined;
  shortcutDetails?: DriveShortcutDetails | undefined;
}

export interface DriveSearchParams {
  targetName: string;
  exactMatch?: boolean | undefined;
  sharedDriveId?: string | undefined;
  mimeTypes?: string[] | undefined;
  expectedParentPathNames?: string[] | undefined;
}

export interface DriveDuplicateOptions {
  newName?: string | undefined;
  targetFolderId?: string | undefined;
}

export interface DriveMoveOptions {
  newName?: string | undefined;
}

export interface DriveContentCreateOptions {
  action: 'create';
  targetFolderId: string;
  name: string;
  mimeType?: string | undefined;
}

export interface DriveContentUpdateOptions {
  action: 'update';
  fileId: string;
  mimeType?: string | undefined;
}

export type DriveContentSaveOptions = DriveContentCreateOptions | DriveContentUpdateOptions;

export interface DriveSharedDriveItem {
  id: string;
  name: string;
}

export interface DriveFolderItem {
  id: string;
  name: string;
}

export interface DriveListSharedDrivesOptions {
  pageSize?: number | undefined;
  pageToken?: string | undefined;
}

export interface DriveListSharedDrivesResult {
  drives: DriveSharedDriveItem[];
  nextPageToken?: string | undefined;
}

export interface DriveListFoldersOptions {
  parentFolderId?: string | undefined;
  sharedDriveId?: string | undefined;
  pageSize?: number | undefined;
  pageToken?: string | undefined;
  name?: string | undefined;
}

export interface DriveListFoldersResult {
  folders: DriveFolderItem[];
  nextPageToken?: string | undefined;
}

export class GoogleDriveApiError extends Error {
  readonly statusCode?: number | undefined;

  constructor(
    message: string,
    options?: { cause?: unknown; statusCode?: number | undefined }
  ) {
    super(message, { cause: options?.cause });
    this.name = 'GoogleDriveApiError';
    this.statusCode = options?.statusCode;
  }
}

export class GoogleDriveAmbiguousPathError extends GoogleDriveApiError {
  constructor(
    message: string,
    options?: { cause?: unknown; statusCode?: number | undefined }
  ) {
    super(message, options);
    this.name = 'GoogleDriveAmbiguousPathError';
  }
}

export class GoogleDriveNotFoundError extends GoogleDriveApiError {
  constructor(
    message: string,
    options?: { cause?: unknown; statusCode?: number | undefined }
  ) {
    super(message, { statusCode: 404, ...options });
    this.name = 'GoogleDriveNotFoundError';
  }
}

export class GoogleDriveFileTooLargeError extends GoogleDriveApiError {
  readonly fileSizeBytes?: number | undefined;
  readonly maxBytes: number;

  constructor(
    message: string,
    options: { fileSizeBytes?: number | undefined; maxBytes: number; cause?: unknown }
  ) {
    super(message, { cause: options.cause });
    this.name = 'GoogleDriveFileTooLargeError';
    this.fileSizeBytes = options.fileSizeBytes;
    this.maxBytes = options.maxBytes;
  }
}

export type DriveRetryOptions = GoogleApiRetryOptions;

export interface DriveConfigProvider {
  getDriveConfig(): Promise<{
    maxRetries?: number | undefined;
    initialDelayMs?: number | undefined;
    backoffFactor?: number | undefined;
  } | undefined>;
  getMaxInMemoryFileBytes?(): Promise<number | undefined>;
}

export interface DriveOperationOptions {
  auth?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface DriveDownloadOptions extends DriveOperationOptions {
  knownSize?: number | undefined;
}

export interface GoogleDriveClientOptions {
  auth?: OAuth2Client | GoogleAuth | string | undefined;
  drive?: drive_v3.Drive | undefined;
  retryOptions?: DriveRetryOptions | undefined;
  configProvider?: DriveConfigProvider | undefined;
  getMaxInMemoryFileBytes?:
    | (() => Promise<number | undefined> | number | undefined)
    | undefined;
  folderLock?: KeyedAsyncLock | undefined;
}

export function escapeDriveQuery(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function isGoogleWorkspaceDocument(mimeType?: string): boolean {
  return (
    typeof mimeType === 'string' &&
    mimeType.startsWith('application/vnd.google-apps.') &&
    mimeType !== 'application/vnd.google-apps.folder'
  );
}

function parseOptionalByteSize(rawSize: unknown): number | undefined {
  if (typeof rawSize === 'number') {
    return Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : undefined;
  }
  if (typeof rawSize === 'string') {
    const trimmed = rawSize.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : undefined;
    }
  }
  return undefined;
}

function isAsyncIterableStream(data: unknown): data is AsyncIterable<unknown> {
  return (
    typeof data === 'object' &&
    data !== null &&
    Symbol.asyncIterator in data &&
    typeof (data as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
  );
}

function destroyStreamSafely(stream: unknown): void {
  if (
    typeof stream === 'object' &&
    stream !== null &&
    'destroy' in stream &&
    typeof (stream as { destroy: unknown }).destroy === 'function'
  ) {
    (stream as { destroy: () => void }).destroy();
  }
}

function extractContentLength(headers: unknown): number | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === 'content-length') {
      return parseOptionalByteSize(value);
    }
  }
  return undefined;
}

function toUint8Array(data: unknown): Uint8Array {
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  if (!data) {
    return new Uint8Array();
  }
  throw new Error('Unexpected response data format for download');
}

export class GoogleDriveClient {
  static escapeDriveQuery(str: string): string {
    return escapeDriveQuery(str);
  }

  private readonly defaultDrive: drive_v3.Drive;
  private readonly retryOptions: DriveRetryOptions;
  private readonly configProvider?: DriveConfigProvider | undefined;
  private readonly maxInMemoryFileBytesProvider: () => Promise<number>;
  private readonly folderLock: KeyedAsyncLock;

  constructor(options: GoogleDriveClientOptions = {}) {
    this.retryOptions = options.retryOptions ?? {};
    this.configProvider = options.configProvider;
    this.maxInMemoryFileBytesProvider = createMaxInMemoryFileBytesProvider({
      configProvider: options.configProvider,
      getMaxInMemoryFileBytes: options.getMaxInMemoryFileBytes,
    });
    this.folderLock = options.folderLock ?? SHARED_DRIVE_FOLDER_LOCK;

    if (options.drive) {
      this.defaultDrive = options.drive;
    } else if (typeof options.auth === 'string') {
      this.defaultDrive = this.createDriveClientFromToken(options.auth);
    } else if (options.auth) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.defaultDrive = drive({ version: 'v3', auth: options.auth as any });
    } else {
      this.defaultDrive = drive({ version: 'v3' });
    }
  }

  private createDriveClientFromToken(token: string): drive_v3.Drive {
    const oauth2Client = new OAuth2Client();
    oauth2Client.setCredentials({ access_token: token });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return drive({ version: 'v3', auth: oauth2Client as any });
  }

  private getDrive(auth?: string): drive_v3.Drive {
    if (!auth) return this.defaultDrive;
    return this.createDriveClientFromToken(auth);
  }

  private wrapApiError(methodName: string, error: unknown): never {
    if (error instanceof GoogleDriveApiError) {
      throw error;
    }
    if (
      error instanceof Error &&
      error.message.startsWith('Failed to ')
    ) {
      throw error;
    }
    const statusCode = extractHttpStatusCode(error);

    throw new GoogleDriveApiError(
      `Google Drive API error in ${methodName}: ${formatErrorMessage(error)}`,
      { cause: error, statusCode }
    );
  }

  private async executeWithRetry<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    let dynamicConfig;
    if (this.configProvider) {
      try {
        dynamicConfig = await this.configProvider.getDriveConfig();
      } catch {
        dynamicConfig = undefined;
      }
    }
    const effectiveSignal = signal ?? this.retryOptions.signal;
    const mergedOptions: GoogleApiRetryOptions = {
      ...this.retryOptions,
      maxRetries: dynamicConfig?.maxRetries ?? this.retryOptions.maxRetries,
      initialDelayMs: dynamicConfig?.initialDelayMs ?? this.retryOptions.initialDelayMs,
      backoffFactor: dynamicConfig?.backoffFactor ?? this.retryOptions.backoffFactor,
      ...(effectiveSignal !== undefined ? { signal: effectiveSignal } : {}),
    };
    return executeWithRateLimitRetry(operation, mergedOptions);
  }

  private requireFileMetadata(
    file: { id?: string | null; name?: string | null } | undefined,
    errorMessage: string
  ): { id: string; name: string } {
    if (!file?.id || !file?.name) {
      throw new Error(errorMessage);
    }
    return { id: file.id, name: file.name };
  }

  private resolveMaxInMemoryFileBytes(): Promise<number> {
    if (typeof this.maxInMemoryFileBytesProvider === 'function') {
      return this.maxInMemoryFileBytesProvider();
    }
    return createMaxInMemoryFileBytesProvider()();
  }

  private assertFileSizeWithinLimit(
    fileId: string,
    sizeBytes: number | undefined,
    maxBytes: number
  ): void {
    if (sizeBytes !== undefined && sizeBytes > maxBytes) {
      throw new GoogleDriveFileTooLargeError(
        `Google Drive file '${fileId}' (${sizeBytes} bytes) exceeds maximum in-memory size limit of ${maxBytes} bytes`,
        { fileSizeBytes: sizeBytes, maxBytes }
      );
    }
  }

  private async readDownloadResponseWithinLimit(
    fileId: string,
    res: { data?: unknown; headers?: unknown },
    maxBytes: number
  ): Promise<Uint8Array> {
    const contentLength = extractContentLength(res.headers);
    if (contentLength !== undefined && contentLength > maxBytes) {
      destroyStreamSafely(res.data);
      throw new GoogleDriveFileTooLargeError(
        `Google Drive file '${fileId}' (${contentLength} bytes) exceeds maximum in-memory size limit of ${maxBytes} bytes`,
        { fileSizeBytes: contentLength, maxBytes }
      );
    }

    if (isAsyncIterableStream(res.data)) {
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      for await (const chunk of res.data) {
        const chunkBytes = toUint8Array(chunk);
        totalBytes += chunkBytes.byteLength;
        if (totalBytes > maxBytes) {
          destroyStreamSafely(res.data);
          throw new GoogleDriveFileTooLargeError(
            `Google Drive file '${fileId}' stream exceeded maximum in-memory size limit of ${maxBytes} bytes`,
            { fileSizeBytes: totalBytes, maxBytes }
          );
        }
        chunks.push(chunkBytes);
      }
      const combined = Buffer.concat(chunks);
      return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
    }

    const bytes = toUint8Array(res.data);
    this.assertFileSizeWithinLimit(fileId, bytes.byteLength, maxBytes);
    return bytes;
  }

  async getFile(fileId: string, options?: DriveOperationOptions): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    try {
      const res = await this.executeWithRetry(
        () =>
          drive.files.get(
            {
              fileId,
              fields:
                'id, name, parents, mimeType, size, webViewLink, driveId, createdTime, modifiedTime, shortcutDetails(targetId, targetMimeType)',
              supportsAllDrives: true,
            },
            ...(signal ? [{ signal }] : [])
          ),
        signal
      );

      const { id, name } = this.requireFileMetadata(
        res.data,
        `Failed to retrieve file metadata for fileId '${fileId}'`
      );

      const shortcutDetails = res.data.shortcutDetails
        ? {
            targetId: res.data.shortcutDetails.targetId ?? undefined,
            targetMimeType: res.data.shortcutDetails.targetMimeType ?? undefined,
          }
        : undefined;

      const size = parseOptionalByteSize(res.data.size);

      return {
        id,
        name,
        parents: res.data.parents ?? [],
        mimeType: res.data.mimeType ?? undefined,
        ...(size !== undefined ? { size } : {}),
        webViewLink: res.data.webViewLink ?? undefined,
        driveId: res.data.driveId ?? undefined,
        createdTime: res.data.createdTime ?? undefined,
        modifiedTime: res.data.modifiedTime ?? undefined,
        shortcutDetails,
      };
    } catch (error) {
      this.wrapApiError('getFile', error);
    }
  }

  async findOrCreateFolder(
    parentId: string,
    folderName: string,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    if (typeof folderName !== 'string' || folderName.trim().length === 0) {
      throw new Error('Folder name must be a non-empty string');
    }
    const drive = this.getDrive(options?.auth);
    const lockKey = JSON.stringify([parentId, folderName]);
    return this.folderLock.acquire(lockKey, async () => {
      try {
        const escapedName = escapeDriveQuery(folderName);
        const q = `'${parentId}' in parents and name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;

        const res = await this.executeWithRetry(() =>
          drive.files.list({
            q,
            fields: 'files(id, name, parents, mimeType, webViewLink)',
            spaces: 'drive',
            includeItemsFromAllDrives: true,
            supportsAllDrives: true,
          })
        );

        if (res.data.files && res.data.files.length > 1) {
          throw new GoogleDriveAmbiguousPathError(
            `Query for folder '${folderName}' in parent '${parentId}' returned ${res.data.files.length} results, exceeding unique match threshold.`
          );
        }

        const existingFolder = res.data.files?.[0];
        if (existingFolder?.id && existingFolder?.name) {
          return {
            id: existingFolder.id,
            name: existingFolder.name,
            parents: existingFolder.parents ?? [parentId],
            mimeType: existingFolder.mimeType ?? 'application/vnd.google-apps.folder',
            webViewLink: existingFolder.webViewLink ?? undefined,
          };
        }

        const createRes = await this.executeWithRetry(() =>
          drive.files.create({
            requestBody: {
              name: folderName,
              mimeType: 'application/vnd.google-apps.folder',
              parents: [parentId],
            },
            fields: 'id, name, parents, mimeType, webViewLink',
            supportsAllDrives: true,
          })
        );

        const { id, name } = this.requireFileMetadata(
          createRes.data,
          `Failed to create folder '${folderName}' in parent '${parentId}'`
        );

        return {
          id,
          name,
          parents: createRes.data.parents ?? [parentId],
          mimeType: createRes.data.mimeType ?? 'application/vnd.google-apps.folder',
          webViewLink: createRes.data.webViewLink ?? undefined,
        };
      } catch (error) {
        if (error instanceof GoogleDriveAmbiguousPathError) {
          throw error;
        }
        this.wrapApiError('findOrCreateFolder', error);
      }
    });
  }

  async resolveFolderPath(
    rootFolderId: string,
    pathSegments: string[],
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    try {
      throwIfAborted(signal);
      if (pathSegments.length === 0) {
        return await this.getFile(rootFolderId, options);
      }

      let currentFolderId = rootFolderId;
      let currentFolder: DriveFileMetadata | undefined = undefined;

      for (const segment of pathSegments) {
        throwIfAborted(signal);
        if (typeof segment !== 'string' || segment.trim().length === 0) {
          throw new Error('Folder path segment must be a non-empty string');
        }
        const escapedName = escapeDriveQuery(segment);
        const q = `'${currentFolderId}' in parents and name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;

        const res = await this.executeWithRetry(
          () =>
            drive.files.list(
              {
                q,
                fields: 'files(id, name, parents, mimeType, webViewLink)',
                spaces: 'drive',
                includeItemsFromAllDrives: true,
                supportsAllDrives: true,
              },
              ...(signal ? [{ signal }] : [])
            ),
          signal
        );
        throwIfAborted(signal);

        const files = res.data.files ?? [];
        if (files.length === 0) {
          throw new GoogleDriveNotFoundError(
            `FileNotFoundError: Folder segment '${segment}' not found under parent '${currentFolderId}'.`,
            { statusCode: 404 }
          );
        }

        if (files.length > 1) {
          throw new GoogleDriveAmbiguousPathError(
            `Query for folder segment '${segment}' under parent '${currentFolderId}' returned ${files.length} matches and could not be uniquely resolved.`
          );
        }

        const match = files[0];
        if (!match.id || !match.name) {
          throw new GoogleDriveNotFoundError(
            `FileNotFoundError: Folder segment '${segment}' under parent '${currentFolderId}' returned incomplete metadata.`,
            { statusCode: 404 }
          );
        }

        currentFolderId = match.id;
        currentFolder = {
          id: match.id,
          name: match.name,
          parents: match.parents ?? [currentFolderId],
          mimeType: match.mimeType ?? 'application/vnd.google-apps.folder',
          webViewLink: match.webViewLink ?? undefined,
        };
      }

      if (!currentFolder) {
        return await this.getFile(rootFolderId, options);
      }

      return currentFolder;
    } catch (error) {
      if (
        error instanceof GoogleDriveNotFoundError ||
        error instanceof GoogleDriveAmbiguousPathError
      ) {
        throw error;
      }
      this.wrapApiError('resolveFolderPath', error);
    }
  }

  /**
   * Ensures a nested folder path exists under rootFolderId, creating missing segments sequentially.
   */
  async ensureFolderPath(
    rootFolderId: string,
    pathSegments: string[],
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    if (pathSegments.length === 0) {
      return await this.getFile(rootFolderId, options);
    }

    let currentFolderId = rootFolderId;
    let currentFolder: DriveFileMetadata | undefined;

    for (const segment of pathSegments) {
      currentFolder = await this.findOrCreateFolder(currentFolderId, segment, options);
      currentFolderId = currentFolder.id;
    }

    if (!currentFolder) {
      return await this.getFile(rootFolderId, options);
    }

    return currentFolder;
  }

  async move(
    fileId: string,
    targetFolderId: string,
    moveOptions?: DriveMoveOptions & DriveOperationOptions,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    if (
      moveOptions?.newName !== undefined &&
      (typeof moveOptions.newName !== 'string' || moveOptions.newName.trim().length === 0)
    ) {
      throw new Error('New file name must be a non-empty string');
    }

    const effectiveOptions =
      options ?? (moveOptions?.auth !== undefined ? { auth: moveOptions.auth } : undefined);
    const drive = this.getDrive(effectiveOptions?.auth);
    try {
      const file = await this.getFile(fileId, effectiveOptions);
      const currentParents = file.parents ?? [];
      const alreadyInTargetFolder = currentParents.includes(targetFolderId);
      const trimmedNewName = moveOptions?.newName?.trim();
      const needsMove = !alreadyInTargetFolder;
      const needsRename = trimmedNewName !== undefined && trimmedNewName !== file.name;

      if (!needsMove && !needsRename) {
        return file;
      }

      const removeParentsList = needsMove
        ? currentParents.filter((parentId) => parentId !== targetFolderId)
        : [];
      const removeParents =
        removeParentsList.length > 0 ? removeParentsList.join(',') : undefined;

      const res = await this.executeWithRetry(() =>
        drive.files.update({
          fileId,
          ...(needsMove ? { addParents: targetFolderId } : {}),
          ...(removeParents ? { removeParents } : {}),
          ...(needsRename ? { requestBody: { name: trimmedNewName } } : {}),
          fields: 'id, name, parents, mimeType, webViewLink',
          supportsAllDrives: true,
        })
      );

      const { id, name } = this.requireFileMetadata(
        res.data,
        `Failed to move file '${fileId}' to folder '${targetFolderId}'`
      );

      return {
        id,
        name,
        parents: res.data.parents ?? (needsMove ? [targetFolderId] : file.parents ?? [targetFolderId]),
        mimeType: res.data.mimeType ?? undefined,
        webViewLink: res.data.webViewLink ?? undefined,
      };
    } catch (error) {
      this.wrapApiError('move', error);
    }
  }

  async rename(
    fileId: string,
    newName: string,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    try {
      const res = await this.executeWithRetry(() =>
        drive.files.update({
          fileId,
          requestBody: {
            name: newName,
          },
          fields: 'id, name, parents, mimeType, webViewLink',
          supportsAllDrives: true,
        })
      );

      const { id, name } = this.requireFileMetadata(
        res.data,
        `Failed to rename file '${fileId}' to '${newName}'`
      );

      return {
        id,
        name,
        parents: res.data.parents ?? undefined,
        mimeType: res.data.mimeType ?? undefined,
        webViewLink: res.data.webViewLink ?? undefined,
      };
    } catch (error) {
      this.wrapApiError('rename', error);
    }
  }

  async duplicate(
    fileId: string,
    duplicateOptions?: DriveDuplicateOptions,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    try {
      let targetParents: string[] | undefined;
      if (duplicateOptions?.targetFolderId) {
        targetParents = [duplicateOptions.targetFolderId];
      } else {
        const sourceFile = await this.getFile(fileId, options);
        if (sourceFile.parents && sourceFile.parents.length > 0) {
          targetParents = sourceFile.parents;
        }
      }

      const requestBody: drive_v3.Schema$File = {};
      if (duplicateOptions?.newName) {
        requestBody.name = duplicateOptions.newName;
      }
      if (targetParents && targetParents.length > 0) {
        requestBody.parents = targetParents;
      }

      const res = await this.executeWithRetry(() =>
        drive.files.copy({
          fileId,
          ...(Object.keys(requestBody).length > 0 ? { requestBody } : {}),
          fields: 'id, name, parents, mimeType, webViewLink',
          supportsAllDrives: true,
        })
      );

      const { id, name } = this.requireFileMetadata(
        res.data,
        `Failed to duplicate file '${fileId}'`
      );

      return {
        id,
        name,
        parents: res.data.parents ?? targetParents,
        mimeType: res.data.mimeType ?? undefined,
        webViewLink: res.data.webViewLink ?? undefined,
      };
    } catch (error) {
      this.wrapApiError('duplicate', error);
    }
  }

  async searchFiles(
    query: DriveSearchParams,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata[]> {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    try {
      throwIfAborted(signal);
      let parentIds: string[] | undefined = undefined;

      if (query.expectedParentPathNames && query.expectedParentPathNames.length > 0) {
        let currentParentIds: string[] | undefined = undefined;

        const baseParentListParams: drive_v3.Params$Resource$Files$List = {
          pageSize: 21,
          fields: 'files(id, name)',
          includeItemsFromAllDrives: true,
          supportsAllDrives: true,
          ...(query.sharedDriveId
            ? { corpora: 'drive', driveId: query.sharedDriveId }
            : { corpora: 'user', spaces: 'drive' }),
        };

        for (const parentFolderName of query.expectedParentPathNames) {
          throwIfAborted(signal);
          const escapedParent = escapeDriveQuery(parentFolderName);
          const queryClauses = [`name = '${escapedParent}'`];

          if (currentParentIds !== undefined && currentParentIds.length > 0) {
            const parentsClause =
              currentParentIds.length === 1
                ? `'${currentParentIds[0]}' in parents`
                : `(${currentParentIds.map((id) => `'${id}' in parents`).join(' or ')})`;
            queryClauses.push(parentsClause);
          }

          queryClauses.push("mimeType = 'application/vnd.google-apps.folder'");
          queryClauses.push('trashed = false');

          const parentQuery = queryClauses.join(' and ');

          const parentListParams: drive_v3.Params$Resource$Files$List = {
            ...baseParentListParams,
            q: parentQuery,
          };

          const parentRes = await this.executeWithRetry(
            () => drive.files.list(parentListParams, ...(signal ? [{ signal }] : [])),
            signal
          );
          throwIfAborted(signal);
          const parentFiles = parentRes.data.files ?? [];

          if (parentFiles.length > 20) {
            throw new GoogleDriveAmbiguousPathError(
              `Query for parent folder '${parentFolderName}' returned ${parentFiles.length} results, exceeding the threshold cap of 20 matches.`
            );
          }

          currentParentIds = parentFiles
            .map((f) => f.id)
            .filter((id): id is string => Boolean(id));

          if (currentParentIds.length === 0) {
            return [];
          }
        }

        parentIds = currentParentIds;
      }

      const escapedTarget = escapeDriveQuery(query.targetName);
      const targetMatchClause = query.exactMatch
        ? `name = '${escapedTarget}'`
        : `name contains '${escapedTarget}'`;

      const queryClauses = [targetMatchClause];

      if (parentIds !== undefined && parentIds.length > 0) {
        const parentsClause =
          parentIds.length === 1
            ? `'${parentIds[0]}' in parents`
            : `(${parentIds.map((id) => `'${id}' in parents`).join(' or ')})`;
        queryClauses.push(parentsClause);
      }

      queryClauses.push('trashed = false');

      if (query.mimeTypes && query.mimeTypes.length > 0) {
        const mimeClause =
          query.mimeTypes.length === 1
            ? `mimeType = '${query.mimeTypes[0]}'`
            : `(${query.mimeTypes.map((m) => `mimeType = '${m}'`).join(' or ')})`;
        queryClauses.push(mimeClause);
      }

      const q = queryClauses.join(' and ');

      const listParams: drive_v3.Params$Resource$Files$List = {
        q,
        fields: 'files(id, name, parents, mimeType, webViewLink, modifiedTime)',
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
      };

      if (query.sharedDriveId) {
        listParams.corpora = 'drive';
        listParams.driveId = query.sharedDriveId;
      } else {
        listParams.corpora = 'user';
        listParams.spaces = 'drive';
      }

      throwIfAborted(signal);
      const res = await this.executeWithRetry(
        () => drive.files.list(listParams, ...(signal ? [{ signal }] : [])),
        signal
      );

      const files = res.data.files ?? [];
      return files
        .filter((file): file is typeof file & { id: string; name: string } =>
          Boolean(file.id && file.name)
        )
        .map((file) => ({
          id: file.id,
          name: file.name,
          parents: file.parents ?? undefined,
          mimeType: file.mimeType ?? undefined,
          webViewLink: file.webViewLink ?? undefined,
          modifiedTime: file.modifiedTime ?? undefined,
        }));
    } catch (error) {
      this.wrapApiError('searchFiles', error);
    }
  }

  async downloadFileMedia(
    fileId: string,
    options?: DriveDownloadOptions
  ): Promise<Uint8Array> {
    const maxBytes = await this.resolveMaxInMemoryFileBytes();
    this.assertFileSizeWithinLimit(fileId, options?.knownSize, maxBytes);

    const drive = this.getDrive(options?.auth);
    try {
      const res = await this.executeWithRetry(() =>
        drive.files.get(
          {
            fileId,
            alt: 'media',
            supportsAllDrives: true,
          },
          { responseType: 'stream' }
        )
      );
      return await this.readDownloadResponseWithinLimit(fileId, res, maxBytes);
    } catch (error) {
      this.wrapApiError('downloadFileMedia', error);
    }
  }

  async downloadAsBuffer(
    fileId: string,
    options?: DriveOperationOptions
  ): Promise<Uint8Array> {
    const maxBytes = await this.resolveMaxInMemoryFileBytes();
    try {
      const file = await this.getFile(fileId, options);
      this.assertFileSizeWithinLimit(fileId, file.size, maxBytes);

      if (isGoogleWorkspaceDocument(file.mimeType)) {
        const drive = this.getDrive(options?.auth);
        const res = await this.executeWithRetry(() =>
          drive.files.export(
            {
              fileId,
              mimeType: 'application/pdf',
            },
            { responseType: 'stream' }
          )
        );
        return await this.readDownloadResponseWithinLimit(fileId, res, maxBytes);
      } else {
        try {
          return await this.downloadFileMedia(fileId, options);
        } catch (error) {
          if (error instanceof GoogleDriveFileTooLargeError) {
            throw error;
          }
          if (
            error instanceof GoogleDriveApiError &&
            error.message.startsWith('Google Drive API error in downloadFileMedia: ')
          ) {
            throw new GoogleDriveApiError(
              error.message.replace(
                'Google Drive API error in downloadFileMedia: ',
                'Google Drive API error in downloadAsBuffer: '
              ),
              { cause: error.cause ?? error, statusCode: error.statusCode }
            );
          }
          throw error;
        }
      }
    } catch (error) {
      this.wrapApiError('downloadAsBuffer', error);
    }
  }

  async saveBuffer(
    content: Uint8Array,
    saveOptions: DriveContentSaveOptions,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    const createMediaBody = () =>
      Readable.from(Buffer.from(content.buffer, content.byteOffset, content.byteLength));

    try {
      if (saveOptions.action === 'create') {
        const requestBody: drive_v3.Schema$File = {
          name: saveOptions.name,
          parents: [saveOptions.targetFolderId],
          ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
        };

        const res = await this.executeWithRetry(() =>
          drive.files.create({
            requestBody,
            media: {
              ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
              body: createMediaBody(),
            },
            fields: 'id, name, parents, mimeType, webViewLink',
            supportsAllDrives: true,
          })
        );

        const { id, name } = this.requireFileMetadata(
          res.data,
          `Failed to save file '${saveOptions.name}' in parent '${saveOptions.targetFolderId}'`
        );

        return {
          id,
          name,
          parents: res.data.parents ?? [saveOptions.targetFolderId],
          mimeType: res.data.mimeType ?? saveOptions.mimeType ?? undefined,
          webViewLink: res.data.webViewLink ?? undefined,
        };
      } else {
        const requestBody: drive_v3.Schema$File | undefined =
          saveOptions.mimeType !== undefined
            ? { mimeType: saveOptions.mimeType }
            : undefined;

        const res = await this.executeWithRetry(() =>
          drive.files.update({
            fileId: saveOptions.fileId,
            ...(requestBody ? { requestBody } : {}),
            media: {
              ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
              body: createMediaBody(),
            },
            fields: 'id, name, parents, mimeType, webViewLink',
            supportsAllDrives: true,
          })
        );

        const { id, name } = this.requireFileMetadata(
          res.data,
          `Failed to update file '${saveOptions.fileId}' with saved buffer`
        );

        return {
          id,
          name,
          parents: res.data.parents ?? undefined,
          mimeType: res.data.mimeType ?? saveOptions.mimeType ?? undefined,
          webViewLink: res.data.webViewLink ?? undefined,
        };
      }
    } catch (error) {
      this.wrapApiError('saveBuffer', error);
    }
  }

  async uploadStream(
    stream: ReadableStream<Uint8Array>,
    saveOptions: DriveContentSaveOptions,
    options?: DriveOperationOptions
  ): Promise<DriveFileMetadata> {
    const drive = this.getDrive(options?.auth);
    const mediaBody = Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]);

    try {
      if (saveOptions.action === 'create') {
        const requestBody: drive_v3.Schema$File = {
          name: saveOptions.name,
          parents: [saveOptions.targetFolderId],
          ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
        };

        const res = await this.executeWithRetry(() =>
          drive.files.create({
            requestBody,
            media: {
              ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
              body: mediaBody,
            },
            fields: 'id, name, parents, mimeType, webViewLink',
            supportsAllDrives: true,
          })
        );

        const { id, name } = this.requireFileMetadata(
          res.data,
          `Failed to upload stream for file '${saveOptions.name}' in parent '${saveOptions.targetFolderId}'`
        );

        return {
          id,
          name,
          parents: res.data.parents ?? [saveOptions.targetFolderId],
          mimeType: res.data.mimeType ?? saveOptions.mimeType ?? undefined,
          webViewLink: res.data.webViewLink ?? undefined,
        };
      } else {
        const requestBody: drive_v3.Schema$File | undefined =
          saveOptions.mimeType !== undefined
            ? { mimeType: saveOptions.mimeType }
            : undefined;

        const res = await this.executeWithRetry(() =>
          drive.files.update({
            fileId: saveOptions.fileId,
            ...(requestBody ? { requestBody } : {}),
            media: {
              ...(saveOptions.mimeType !== undefined ? { mimeType: saveOptions.mimeType } : {}),
              body: mediaBody,
            },
            fields: 'id, name, parents, mimeType, webViewLink',
            supportsAllDrives: true,
          })
        );

        const { id, name } = this.requireFileMetadata(
          res.data,
          `Failed to update file '${saveOptions.fileId}' with uploaded stream`
        );

        return {
          id,
          name,
          parents: res.data.parents ?? undefined,
          mimeType: res.data.mimeType ?? saveOptions.mimeType ?? undefined,
          webViewLink: res.data.webViewLink ?? undefined,
        };
      }
    } catch (error) {
      this.wrapApiError('uploadStream', error);
    }
  }

  async listSharedDrives(
    options?: DriveListSharedDrivesOptions,
    driveOptions?: DriveOperationOptions
  ): Promise<DriveListSharedDrivesResult> {
    const drive = this.getDrive(driveOptions?.auth);
    try {
      const pageSize =
        options?.pageSize !== undefined
          ? Math.min(Math.max(options.pageSize, 1), 100)
          : 100;

      const res = await this.executeWithRetry(() =>
        drive.drives.list({
          pageSize,
          ...(options?.pageToken ? { pageToken: options.pageToken } : {}),
          fields: 'nextPageToken, drives(id, name)',
        })
      );

      const rawDrives = res.data.drives ?? [];
      const drives: DriveSharedDriveItem[] = [];
      for (const d of rawDrives) {
        if (d.id && d.name) {
          drives.push({ id: d.id, name: d.name });
        }
      }

      return {
        drives,
        nextPageToken: res.data.nextPageToken ?? undefined,
      };
    } catch (error) {
      this.wrapApiError('listSharedDrives', error);
    }
  }

  async listFolders(
    options?: DriveListFoldersOptions,
    driveOptions?: DriveOperationOptions
  ): Promise<DriveListFoldersResult> {
    const drive = this.getDrive(driveOptions?.auth);
    try {
      const clauses = [
        "mimeType = 'application/vnd.google-apps.folder'",
        'trashed = false',
      ];

      if (options?.parentFolderId) {
        const escapedParent = escapeDriveQuery(options.parentFolderId);
        clauses.push(`'${escapedParent}' in parents`);
      }

      if (options?.name) {
        const escapedName = escapeDriveQuery(options.name);
        clauses.push(`name = '${escapedName}'`);
      }

      const q = clauses.join(' and ');
      const pageSize =
        options?.pageSize !== undefined
          ? Math.min(Math.max(options.pageSize, 1), 100)
          : 100;

      const listParams: drive_v3.Params$Resource$Files$List = {
        q,
        pageSize,
        ...(options?.pageToken ? { pageToken: options.pageToken } : {}),
        fields: 'nextPageToken, files(id, name)',
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
      };

      if (options?.sharedDriveId) {
        listParams.corpora = 'drive';
        listParams.driveId = options.sharedDriveId;
      } else {
        listParams.spaces = 'drive';
      }

      const signal = driveOptions?.signal;
      throwIfAborted(signal);
      const res = await this.executeWithRetry(
        () => drive.files.list(listParams, ...(signal ? [{ signal }] : [])),
        signal
      );

      const rawFiles = res.data.files ?? [];
      const folders: DriveFolderItem[] = [];
      for (const f of rawFiles) {
        if (f.id && f.name) {
          folders.push({ id: f.id, name: f.name });
        }
      }

      return {
        folders,
        nextPageToken: res.data.nextPageToken ?? undefined,
      };
    } catch (error) {
      this.wrapApiError('listFolders', error);
    }
  }

  /**
   * Moves a Drive file or folder to the trash.
   */
  async trash(fileId: string, options?: DriveOperationOptions): Promise<void> {
    const drive = this.getDrive(options?.auth);
    try {
      await this.executeWithRetry(() =>
        drive.files.update({
          fileId,
          requestBody: { trashed: true },
          supportsAllDrives: true,
        })
      );
    } catch (error) {
      this.wrapApiError('trash', error);
    }
  }

  /**
   * Lists non-trashed Picker handoff JSON files in the user's My Drive ordered newest-first.
   */
  async listHandoffFiles(
    env: 'dev' | 'prod',
    options?: DriveOperationOptions
  ): Promise<
    Array<{
      id: string;
      name: string;
      createdTime?: string | undefined;
      size?: number | undefined;
    }>
  > {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    const escapedEnv = escapeDriveQuery(env);
    const q = `trashed = false and appProperties has { key='incIoRole' and value='picker-handoff' } and appProperties has { key='incIoEnv' and value='${escapedEnv}' }`;

    try {
      throwIfAborted(signal);
      const res = await this.executeWithRetry(
        () =>
          drive.files.list(
            {
              q,
              spaces: 'drive',
              corpora: 'user',
              orderBy: 'createdTime desc',
              pageSize: 5,
              fields: 'files(id,name,createdTime,size)',
            },
            ...(signal ? [{ signal }] : [])
          ),
        signal
      );

      const files = res.data.files ?? [];
      return files
        .filter((file): file is typeof file & { id: string; name: string } =>
          Boolean(file.id && file.name)
        )
        .map((file) => {
          const parsedSize =
            typeof file.size === 'string' || typeof file.size === 'number'
              ? Number(file.size)
              : NaN;
          return {
            id: file.id,
            name: file.name,
            ...(file.createdTime ? { createdTime: file.createdTime } : {}),
            ...(Number.isFinite(parsedSize) ? { size: parsedSize } : {}),
          };
        });
    } catch (error) {
      this.wrapApiError('listHandoffFiles', error);
    }
  }

  /**
   * Discovers the canonical My Drive Picker staging folder for the given environment.
   */
  async findPickerStagingFolderId(
    env: 'dev' | 'prod',
    options?: DriveOperationOptions
  ): Promise<string | undefined> {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    const escapedEnv = escapeDriveQuery(env);
    const q = `mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'root' in parents and appProperties has { key='incIoRole' and value='picker-staging' } and appProperties has { key='incIoEnv' and value='${escapedEnv}' }`;

    try {
      throwIfAborted(signal);
      const res = await this.executeWithRetry(
        () =>
          drive.files.list(
            {
              q,
              spaces: 'drive',
              corpora: 'user',
              orderBy: 'createdTime asc',
              pageSize: 10,
              fields: 'files(id,name,createdTime)',
            },
            ...(signal ? [{ signal }] : [])
          ),
        signal
      );

      const first = res.data.files?.[0];
      return typeof first?.id === 'string' && first.id.length > 0 ? first.id : undefined;
    } catch (error) {
      this.wrapApiError('findPickerStagingFolderId', error);
    }
  }

  /**
   * Lists up to 10 non-trashed children of `stagingFolderId` created before `createdBeforeIso`.
   */
  async listStaleStagingChildren(
    stagingFolderId: string,
    createdBeforeIso: string,
    options?: DriveOperationOptions
  ): Promise<string[]> {
    const drive = this.getDrive(options?.auth);
    const signal = options?.signal;
    const escapedFolderId = escapeDriveQuery(stagingFolderId);
    const escapedCutoff = escapeDriveQuery(createdBeforeIso);
    const q = `'${escapedFolderId}' in parents and trashed = false and createdTime < '${escapedCutoff}'`;

    try {
      throwIfAborted(signal);
      const res = await this.executeWithRetry(
        () =>
          drive.files.list(
            {
              q,
              spaces: 'drive',
              corpora: 'user',
              pageSize: 10,
              fields: 'files(id)',
            },
            ...(signal ? [{ signal }] : [])
          ),
        signal
      );

      return (res.data.files ?? [])
        .map((file) => (typeof file.id === 'string' ? file.id : ''))
        .filter((id) => id.length > 0)
        .slice(0, 10);
    } catch (error) {
      this.wrapApiError('listStaleStagingChildren', error);
    }
  }
}


