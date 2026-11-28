import * as path from 'node:path';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { AppManifestProvider } from '../../../../../src/infrastructure/manifest/app-manifest-provider';
import { GoogleDriveClient } from '../../../../../src/infrastructure/drive/drive-client';
import { GoogleSheetsClient } from '../../../../../src/infrastructure/sheets/google-sheets-client';
import { createDocumentSpaceFeatureWiring } from '../../../../../src/app/document-space.wiring';
import { createDocumentLogWiring } from '../../../../../src/app/document-log.wiring';
import { LogMigrationService } from '../features/migration/domain';
import type { LogMigrationPort, TargetSpaceSummary } from '../features/migration/ports';
import { LegacySheetsReaderAdapter } from '../features/migration/adapters/legacy-sheets-reader.adapter';
import { DocumentLogTargetAdapter } from '../features/migration/adapters/document-log-target.adapter';
import { createAdcAuth } from '../infrastructure/adc-auth';
import { loadAliasDictionariesFromManifest } from '../infrastructure/alias-dictionary';

export const ManifestSpaceTypesSliceSchema = Type.Object({
  DocumentSpaceTypes: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.Optional(Type.String()),
      })
    )
  ),
});

export const ManifestAliasesSliceSchema = Type.Object({
  aliases: Type.Optional(Type.Record(Type.String(), Type.String())),
});

export function validateManifestSlice<T extends TSchema>(
  raw: unknown,
  schema: T,
  sliceName: string
): Static<T> {
  if (!Value.Check(schema, raw)) {
    const errors = [...Value.Errors(schema, raw)]
      .map((e) => `${e.path}: ${e.message}`)
      .join(', ');
    throw new Error(`Invalid manifest ${sliceName}: ${errors}`);
  }
  return raw;
}

export interface MigrationCliWiringOptions {
  manifestPath?: string | undefined;
}

export function resolveDefaultManifestPath(): string {
  return path.resolve(process.cwd(), 'assets/manifest.json');
}

/**
 * Per-feature composition root for the DocumentLog Migrator CLI.
 */
export function createMigrationCliWiring(
  options: MigrationCliWiringOptions = {}
): { logMigrationPort: LogMigrationPort } {
  const manifestPath = options.manifestPath ?? resolveDefaultManifestPath();
  const manifestProvider = new AppManifestProvider({ manifestPath });
  const auth = createAdcAuth();

  const driveClient = new GoogleDriveClient({
    auth,
    configProvider: manifestProvider,
  });
  const sheetsClient = new GoogleSheetsClient({
    auth,
    configProvider: manifestProvider,
  });

  const spaceWiring = createDocumentSpaceFeatureWiring({
    rawManifestProvider: manifestProvider,
    driveClient,
  });

  const logWiring = createDocumentLogWiring({
    manifestProvider,
    driveClient,
    sheetsClient,
    configProvider: manifestProvider,
  });

  const spaceLookup = {
    async findSpace(spaceNameOrId: string): Promise<TargetSpaceSummary | undefined> {
      await spaceWiring.documentSpaceService.initialize();
      const manifest = validateManifestSlice(
        await manifestProvider.getRawManifest(),
        ManifestSpaceTypesSliceSchema,
        'DocumentSpaceTypes'
      );
      const spaceTypes = manifest.DocumentSpaceTypes ?? [];
      const queryLower = spaceNameOrId.trim().toLowerCase();

      for (const spaceType of spaceTypes) {
        if (!spaceType.id) {
          continue;
        }
        const collection = await spaceWiring.documentSpaceService.getCollection(spaceType.id);
        const match = collection.spaces.find(
          (s) =>
            s.id.toLowerCase() === queryLower ||
            s.name.trim().toLowerCase() === queryLower ||
            s.name.trim().toLowerCase().startsWith(queryLower)
        );
        if (match) {
          return {
            id: match.id,
            typeId: match.typeId,
            name: match.name,
            abstractStorageId: match.abstractStorageId,
          };
        }
      }
      return undefined;
    },
  };

  const legacyReader = new LegacySheetsReaderAdapter(sheetsClient);
  const targetAdapter = new DocumentLogTargetAdapter(
    spaceLookup,
    logWiring.documentLogService,
    async (sourceKeys) => {
      const manifest = validateManifestSlice(
        await manifestProvider.getRawManifest(),
        ManifestAliasesSliceSchema,
        'aliases'
      );
      return loadAliasDictionariesFromManifest(manifestPath, manifest.aliases, sourceKeys);
    },
    logWiring.logSchemaRegistry,
    logWiring.documentLogBulkAdmin
  );

  const logMigrationPort = new LogMigrationService(legacyReader, targetAdapter);
  return { logMigrationPort };
}
