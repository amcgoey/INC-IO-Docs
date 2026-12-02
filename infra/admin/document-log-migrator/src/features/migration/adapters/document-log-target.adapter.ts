import type {
  DocumentLogBulkAdminPort,
  DocumentLogPort,
  DocumentLogSpace,
  LogOptionWriteTarget,
  LogResolutionResult,
  LogSchemaRegistryPort,
  ReadOptionTablesResult,
} from '../../../../../../../src/features/document-log/ports';
import type {
  ConfigWriteMode,
  DocumentLogTargetPort,
  DocumentTypeSchemaSnapshot,
  RowHydrationWarningSummary,
  TargetLogEntrySummary,
  TargetLogResolution,
  TargetOptionTuple,
  TargetSpaceSummary,
} from '../ports';

export interface TargetSpaceLookupPort {
  findSpace(spaceNameOrId: string): Promise<TargetSpaceSummary | undefined>;
}

export type TargetDocumentLogPort = Pick<DocumentLogPort, 'resolveLog' | 'readOptionTables'> &
  Partial<Pick<DocumentLogPort, 'readLog' | 'copyLog'>>;

export type TargetLogSchemaRegistryPort = Pick<
  LogSchemaRegistryPort,
  'initialize' | 'getDocumentLogSchema' | 'getTargetSchema'
>;

export type AliasDictionaryLoader = (
  sourceKeys: readonly string[]
) => Promise<Record<string, Record<string, string[]>>>;

/**
 * Adapter bridging `DocumentSpaceService`, `DocumentLogPort`, `LogSchemaRegistryPort`,
 * and standalone `AliasDictionary` loading into `DocumentLogTargetPort`.
 */
export class DocumentLogTargetAdapter implements DocumentLogTargetPort {
  constructor(
    private readonly spaceLookup: TargetSpaceLookupPort,
    private readonly documentLogPort: TargetDocumentLogPort,
    private readonly aliasLoader: AliasDictionaryLoader,
    private readonly schemaRegistry?: TargetLogSchemaRegistryPort | undefined,
    private readonly bulkAdminPort?: DocumentLogBulkAdminPort | undefined
  ) {}

  private async ensureSchemaRegistryInitialized(): Promise<void> {
    if (this.schemaRegistry) {
      await this.schemaRegistry.initialize();
    }
  }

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

    await this.ensureSchemaRegistryInitialized();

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
        optionTables[sourceKey] = tableRes.tuples.map((t) => {
          const record = t as Record<string, unknown>;
          const nestedProps =
            record.properties &&
            typeof record.properties === 'object' &&
            !Array.isArray(record.properties)
              ? (record.properties as Record<string, unknown>)
              : {};
          const flatProps: Record<string, string> = {};
          for (const [k, v] of Object.entries(nestedProps)) {
            if (v !== undefined && v !== null) {
              flatProps[k] = String(v);
            }
          }
          for (const [k, v] of Object.entries(record)) {
            if (k === 'properties' || k === 'aliases' || v === undefined || v === null) {
              continue;
            }
            flatProps[k] = String(v);
          }
          return {
            key: typeof t.key === 'string' ? t.key : '',
            ...(typeof t.name === 'string' ? { name: t.name } : {}),
            properties: flatProps,
          };
        });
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

  async loadDocumentTypeSchema(
    documentTypeKey: string
  ): Promise<DocumentTypeSchemaSnapshot | undefined> {
    if (!this.schemaRegistry) {
      return undefined;
    }
    await this.ensureSchemaRegistryInitialized();
    const logSchema = this.schemaRegistry.getDocumentLogSchema(documentTypeKey);
    const targetSchema = this.schemaRegistry.getTargetSchema(documentTypeKey);
    if (!logSchema || !targetSchema) {
      return undefined;
    }

    const optionBindings: DocumentTypeSchemaSnapshot['optionBindings'] = logSchema.optionBindings
      ? Object.fromEntries(
          Object.entries(logSchema.optionBindings).map(([k, binding]) => [
            k,
            {
              sheetName: binding.sheetName,
              rangeName: binding.rangeName,
              columns: { ...binding.columns },
            },
          ])
        )
      : undefined;

    return {
      documentTypeKey,
      fields: targetSchema.fields.map((f) => ({
        key: f.key,
        ...(f.name !== undefined ? { name: f.name } : {}),
        ...(f.required !== undefined ? { required: f.required } : {}),
        ...(f.minLength !== undefined ? { minLength: f.minLength } : {}),
        ...(f.pattern !== undefined ? { pattern: f.pattern } : {}),
        ...(f.options !== undefined
          ? {
              options: {
                source: f.options.source,
                ...(f.options.key !== undefined ? { key: f.options.key } : {}),
                ...(f.options.name !== undefined ? { name: f.options.name } : {}),
                ...(f.options.allowUserInput !== undefined
                  ? { allowUserInput: f.options.allowUserInput }
                  : {}),
              },
            }
          : {}),
      })),
      ...(targetSchema.optionSources !== undefined
        ? {
            optionSources: Object.fromEntries(
              Object.entries(targetSchema.optionSources).map(([k, src]) => [
                k,
                {
                  provider: src.provider,
                  ...(src.properties !== undefined ? { properties: [...src.properties] } : {}),
                },
              ])
            ),
          }
        : {}),
      identity: { ...(targetSchema.identity ?? {}) },
      grouping: {
        groupBy: logSchema.grouping.groupBy,
        sortBy: logSchema.grouping.sortBy,
        groupSortOrder: logSchema.grouping.groupSortOrder,
        rowSortOrder: logSchema.grouping.rowSortOrder,
        duplicatePolicy: logSchema.grouping.duplicatePolicy,
      },
      ...(optionBindings !== undefined ? { optionBindings } : {}),
    };
  }

  async readTargetLogEntries(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
  }): Promise<TargetLogEntrySummary[]> {
    if (!this.documentLogPort.readLog) {
      throw new Error('DocumentLogPort.readLog is not available.');
    }
    await this.ensureSchemaRegistryInitialized();
    const result = await this.documentLogPort.readLog({
      documentTypeKey: request.documentTypeKey,
      space: {
        id: request.space.id,
        typeId: request.space.typeId,
        name: request.space.name,
        abstractStorageId: request.space.abstractStorageId,
      },
      selectedLogId: request.selectedLogId,
    });
    return result.entries.map((entry) => ({
      rowNumber: entry.rowNumber,
      identityId: entry.document.id ?? null,
      idGroup: entry.document.idGroup ?? null,
      ...(entry.document.data !== undefined ? { data: entry.document.data } : {}),
    }));
  }

  async provisionFreshLog(request: {
    space: TargetSpaceSummary;
  }): Promise<{ created: boolean; spreadsheetId: string; logName: string }> {
    if (!this.documentLogPort.copyLog) {
      throw new Error('DocumentLogPort.copyLog is not available.');
    }
    await this.ensureSchemaRegistryInitialized();
    const res = await this.documentLogPort.copyLog({
      id: request.space.id,
      typeId: request.space.typeId,
      name: request.space.name,
      abstractStorageId: request.space.abstractStorageId,
    });
    return {
      created: res.created,
      spreadsheetId: res.candidate.id,
      logName: res.candidate.name,
    };
  }

  async writeLogBatch(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
    items: Array<{
      document: {
        type: string;
        space: TargetSpaceSummary;
        data: Record<string, unknown>;
      };
      fileUri?: string | undefined;
    }>;
    allowNonEmpty?: boolean | undefined;
    writeMode?: 'fresh' | 'replace-tab' | 'merge' | undefined;
    optionWrites?: Array<{
      sourceKey: string;
      mode: ConfigWriteMode;
      items: TargetOptionTuple[];
    }> | undefined;
  }): Promise<{
    spreadsheetId: string;
    sheetName: string;
    writtenRows: number;
    skippedRows?: number | undefined;
    skippedIdentityIds?: string[] | undefined;
    groupCount: number;
  }> {
    if (!this.bulkAdminPort) {
      throw new Error('DocumentLogBulkAdminPort is not wired.');
    }

    await this.ensureSchemaRegistryInitialized();

    let mappedOptionWrites: LogOptionWriteTarget[] | undefined;
    if (request.optionWrites && request.optionWrites.length > 0 && this.schemaRegistry) {
      const logSchema = this.schemaRegistry.getDocumentLogSchema(request.documentTypeKey);
      const optionBindings = logSchema?.optionBindings;
      if (optionBindings) {
        const mapped: LogOptionWriteTarget[] = [];
        for (const ow of request.optionWrites) {
          const binding = optionBindings[ow.sourceKey];
          if (!binding) {
            continue;
          }
          mapped.push({
            sheetName: binding.sheetName,
            rangeName: binding.rangeName,
            ...(binding.validationRangeName !== undefined
              ? { validationRangeName: binding.validationRangeName }
              : {}),
            endMarker: binding.endMarker,
            columns: { ...binding.columns },
            mode: ow.mode,
            items: ow.items.map((tuple) => ({
              key: tuple.key,
              values: {
                ...tuple.properties,
                ...(tuple.name !== undefined ? { name: tuple.name } : {}),
              },
            })),
          });
        }
        if (mapped.length > 0) {
          mappedOptionWrites = mapped;
        }
      }
    }

    const res = await this.bulkAdminPort.writeLogBatch({
      documentTypeKey: request.documentTypeKey,
      space: {
        id: request.space.id,
        typeId: request.space.typeId,
        name: request.space.name,
        abstractStorageId: request.space.abstractStorageId,
      },
      selectedLogId: request.selectedLogId,
      items: request.items.map((item) => ({
        document: {
          type: item.document.type,
          space: {
            id: item.document.space.id,
            typeId: item.document.space.typeId,
            name: item.document.space.name,
            abstractStorageId: item.document.space.abstractStorageId,
          },
          data: item.document.data,
        },
        ...(item.fileUri !== undefined ? { fileUri: item.fileUri } : {}),
      })),
      ...(request.allowNonEmpty !== undefined ? { allowNonEmpty: request.allowNonEmpty } : {}),
      ...(request.writeMode !== undefined ? { writeMode: request.writeMode } : {}),
      ...(mappedOptionWrites !== undefined ? { optionWrites: mappedOptionWrites } : {}),
    });
    return {
      spreadsheetId: res.spreadsheetId,
      sheetName: res.sheetName,
      writtenRows: res.writtenRows,
      ...(res.skippedRows !== undefined ? { skippedRows: res.skippedRows } : {}),
      ...(res.skippedIdentityIds !== undefined
        ? { skippedIdentityIds: res.skippedIdentityIds }
        : {}),
      groupCount: res.groupCount,
    };
  }

  async verifyLiveHydration(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
  }): Promise<{
    spreadsheetId: string;
    sheetName: string;
    entriesCount: number;
    warnings: RowHydrationWarningSummary[];
    optionTableErrors: Array<{ sourceKey: string; errorMessage: string }>;
  }> {
    if (!this.documentLogPort.readOptionTables) {
      throw new Error('DocumentLogPort.readOptionTables is not available.');
    }
    if (!this.documentLogPort.readLog) {
      throw new Error('DocumentLogPort.readLog is not available.');
    }

    await this.ensureSchemaRegistryInitialized();

    const logSpace: DocumentLogSpace = {
      id: request.space.id,
      typeId: request.space.typeId,
      name: request.space.name,
      abstractStorageId: request.space.abstractStorageId,
    };

    const optionResult = await this.documentLogPort.readOptionTables({
      documentTypeKey: request.documentTypeKey,
      space: logSpace,
      selectedLogId: request.selectedLogId,
    });

    const optionTableErrors: Array<{ sourceKey: string; errorMessage: string }> = [];
    if (optionResult.status === 'ready') {
      for (const [sourceKey, tableRes] of Object.entries(optionResult.tables)) {
        if (tableRes.status === 'config_error') {
          optionTableErrors.push({
            sourceKey,
            errorMessage: tableRes.errorMessage,
          });
        }
      }
    } else {
      optionTableErrors.push({
        sourceKey: '*',
        errorMessage: `readOptionTables returned status "${optionResult.status}".`,
      });
    }

    const readResult = await this.documentLogPort.readLog({
      documentTypeKey: request.documentTypeKey,
      space: logSpace,
      selectedLogId: request.selectedLogId,
    });

    return {
      spreadsheetId: readResult.spreadsheetId,
      sheetName: readResult.sheetName,
      entriesCount: readResult.entries.length,
      warnings: readResult.warnings.map((w) => ({
        rowNumber: w.rowNumber,
        ...(w.field !== undefined ? { field: w.field } : {}),
        message: w.message,
      })),
      optionTableErrors,
    };
  }
}
