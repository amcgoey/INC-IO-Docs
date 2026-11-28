import type {
  DocumentLogPort,
  DocumentLogSpace,
  LogResolutionResult,
  ReadOptionTablesResult,
} from '../../../../../../../src/features/document-log/ports';
import type {
  DocumentLogTargetPort,
  TargetLogResolution,
  TargetOptionTuple,
  TargetSpaceSummary,
} from '../ports';

export interface TargetSpaceLookupPort {
  findSpace(spaceNameOrId: string): Promise<TargetSpaceSummary | undefined>;
}

export type TargetDocumentLogPort = Pick<DocumentLogPort, 'resolveLog' | 'readOptionTables'>;

export type AliasDictionaryLoader = (
  sourceKeys: readonly string[]
) => Promise<Record<string, Record<string, string[]>>>;

/**
 * Adapter bridging `DocumentSpaceService`, `DocumentLogPort`, and standalone `AliasDictionary` loading
 * into `DocumentLogTargetPort`.
 */
export class DocumentLogTargetAdapter implements DocumentLogTargetPort {
  constructor(
    private readonly spaceLookup: TargetSpaceLookupPort,
    private readonly documentLogPort: TargetDocumentLogPort,
    private readonly aliasLoader: AliasDictionaryLoader
  ) {}

  async resolveSpaceAndLog(request: {
    spaceNameOrId: string;
    documentTypeKey: string;
    selectedLogId?: string | undefined;
  }): Promise<TargetLogResolution> {
    const space = await this.spaceLookup.findSpace(request.spaceNameOrId);
    if (!space) {
      return {
        status: 'missing_space',
        message: `DocumentSpace "${request.spaceNameOrId}" not found.`,
      };
    }

    const logSpace: DocumentLogSpace = {
      id: space.id,
      typeId: space.typeId,
      name: space.name,
      abstractStorageId: space.abstractStorageId,
    };

    const resolution: LogResolutionResult = await this.documentLogPort.resolveLog(logSpace);

    if (resolution.status === 'missing') {
      return {
        status: 'missing_log',
        space,
        expectedFolderPath: resolution.expectedFolderPath,
        message: `No DocumentLog found in "${space.name}" (expected in "${resolution.expectedFolderPath}").`,
      };
    }

    if (resolution.status === 'ambiguous' && !request.selectedLogId) {
      return {
        status: 'ambiguous',
        space,
        candidates: resolution.candidates.map((c) => ({
          id: c.id,
          name: c.name,
          url: c.webViewLink ?? `https://docs.google.com/spreadsheets/d/${c.id}`,
        })),
        message: `Multiple DocumentLogs found in "${space.name}" (${resolution.candidates.length} candidates). Pass --log-id to select one.`,
      };
    }

    const selectedCandidate =
      resolution.status === 'resolved'
        ? resolution.candidate
        : resolution.candidates.find((c) => c.id === request.selectedLogId);

    if (!selectedCandidate) {
      return {
        status: 'error',
        message: `Selected log ID "${request.selectedLogId ?? ''}" not found among candidates in "${space.name}".`,
      };
    }

    if (!this.documentLogPort.readOptionTables) {
      return {
        status: 'error',
        message: 'DocumentLogPort.readOptionTables is not available.',
      };
    }

    const optionResult: ReadOptionTablesResult = await this.documentLogPort.readOptionTables({
      documentTypeKey: request.documentTypeKey,
      space: logSpace,
      selectedLogId: selectedCandidate.id,
    });

    if (optionResult.status !== 'ready') {
      return {
        status: 'error',
        message: `Failed to read target _Config option tables (status: ${optionResult.status}).`,
      };
    }

    const optionTables: Record<string, TargetOptionTuple[]> = {};
    for (const [sourceKey, tableRes] of Object.entries(optionResult.tables)) {
      if (tableRes.status === 'ready') {
        optionTables[sourceKey] = tableRes.tuples.map((t) => ({
          key: t.key ?? '',
          ...(t.name !== undefined ? { name: t.name } : {}),
          properties: Object.fromEntries(
            Object.entries(t.properties ?? {}).map(([k, v]) => [k, String(v ?? '')])
          ),
        }));
      } else {
        optionTables[sourceKey] = [];
      }
    }

    return {
      status: 'ready',
      space,
      spreadsheetId: selectedCandidate.id,
      logName: selectedCandidate.name,
      optionTables,
    };
  }

  async loadAliasDictionaries(
    sourceKeys: readonly string[]
  ): Promise<Record<string, Record<string, string[]>>> {
    return this.aliasLoader(sourceKeys);
  }
}
