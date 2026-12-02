import type { GoogleDriveClient } from '../../../infrastructure/drive/drive-client';
import type { LogDiscoveryPort } from '../ports';

/**
 * Adapts `GoogleDriveClient` to the `DocumentLog` `LogDiscoveryPort` seam.
 */
export function createDriveDiscoveryAdapter(driveClient: GoogleDriveClient): LogDiscoveryPort {
  return {
    searchSpreadsheets: async (query, options) => {
      const searchParams = {
        targetName: query.targetName,
        ...(query.exactMatch !== undefined ? { exactMatch: query.exactMatch } : {}),
        ...(query.sharedDriveId !== undefined ? { sharedDriveId: query.sharedDriveId } : {}),
        ...(query.mimeTypes !== undefined ? { mimeTypes: query.mimeTypes } : {}),
      };
      const files = options?.signal
        ? await driveClient.searchFiles(searchParams, { signal: options.signal })
        : await driveClient.searchFiles(searchParams);
      return files.map((file) => ({
        id: file.id,
        name: file.name,
        ...(file.parents !== undefined ? { parents: file.parents } : {}),
        ...(file.webViewLink !== undefined ? { webViewLink: file.webViewLink } : {}),
        ...(file.modifiedTime !== undefined ? { modifiedTime: file.modifiedTime } : {}),
      }));
    },
    ...(typeof driveClient.getFile === 'function'
      ? {
          getFile: async (fileId, options) => {
            const file = options?.signal
              ? await driveClient.getFile(fileId, { signal: options.signal })
              : await driveClient.getFile(fileId);
            return {
              id: file.id,
              name: file.name,
              ...(file.parents !== undefined ? { parents: file.parents } : {}),
              ...(file.driveId !== undefined ? { driveId: file.driveId } : {}),
              ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
              ...(file.webViewLink !== undefined ? { webViewLink: file.webViewLink } : {}),
              ...(file.modifiedTime !== undefined ? { modifiedTime: file.modifiedTime } : {}),
            };
          },
        }
      : {}),
    ...(typeof driveClient.resolveFolderPath === 'function'
      ? {
          resolveFolderPath: async (rootFolderId, pathSegments, options) => {
            const folder = options?.signal
              ? await driveClient.resolveFolderPath(rootFolderId, pathSegments, {
                  signal: options.signal,
                })
              : await driveClient.resolveFolderPath(rootFolderId, pathSegments);
            return {
              id: folder.id,
              name: folder.name,
            };
          },
        }
      : {}),
    ...(typeof driveClient.ensureFolderPath === 'function'
      ? {
          ensureFolderPath: async (rootFolderId, pathSegments) => {
            const folder = await driveClient.ensureFolderPath(rootFolderId, pathSegments);
            return {
              id: folder.id,
              name: folder.name,
            };
          },
        }
      : {}),
    ...(typeof driveClient.duplicate === 'function'
      ? {
          copyFile: async (templateFileId, options) => {
            const file = await driveClient.duplicate(templateFileId, {
              targetFolderId: options.targetFolderId,
              newName: options.newName,
            });
            return {
              id: file.id,
              name: file.name,
              ...(file.parents !== undefined ? { parents: file.parents } : {}),
              ...(file.webViewLink !== undefined ? { webViewLink: file.webViewLink } : {}),
              ...(file.modifiedTime !== undefined ? { modifiedTime: file.modifiedTime } : {}),
            };
          },
        }
      : {}),
  };
}
