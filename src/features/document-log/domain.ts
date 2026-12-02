import {
  DocumentLogAmbiguousError,
  DocumentLogConfigurationError,
  DocumentLogMissingError,
  LogStorageInaccessibleError,
  type CopyDocumentLogResult,
  type DocumentLogBulkAdminPort,
  type DocumentLogEntry,
  type DocumentLogOperationOptions,
  type DocumentLogOptionBinding,
  type DocumentLogOptionTableSourceResult,
  type DocumentLogPort,
  type DeepReadonly,
  type DocumentLogSchema,
  type DocumentLogSpace,
  type DocumentLogUiCandidateOption,
  type DocumentLogUiContextResult,
  type DocumentLogUiHistoryEntry,
  type DocumentLogUiReadStatus,
  type LogCellPrimitive,
  type LogDiscoveryFileMetadata,
  type LogDiscoveryPort,
  type LogFilterBy,
  type LogOptionWriteItem,
  type LogOptionWriteTarget,
  type LogResolutionCandidate,
  type LogResolutionResult,
  type LogRowKey,
  type LogRowValues,
  type LogSchemaRegistryPort,
  type LogStoragePort,
  type LogTargetDocumentOptionTuple,
  type LogTargetDocumentSchema,
  type LogTemplateEvaluatorPort,
  type LogTemplateParserPort,
  type QueryDocumentLogUiContextRequest,
  type ReadDocumentLogRequest,
  type ReadDocumentLogResult,
  type ReadNamedRangeEntry,
  type ReadOptionTablesRequest,
  type ReadOptionTablesResult,
  type RowHydrationWarning,
  type WriteDocumentLogBatchRequest,
  type WriteDocumentLogBatchResult,
  type WriteDocumentLogRequest,
  type WriteDocumentLogResult,
  type WriteLogRowsBatchItem,
} from './ports';
import {
  buildLogRowHydrator,
  buildRowKeyExtractor,
  computeTargetRowKeys,
  enrichDocumentData,
  extractFormIdGroup,
  formatHistoryDisplayEntry,
  mapDocumentToLogRow,
} from './row-mapper';

const GOOGLE_SPREADSHEET_MIME_TYPE = 'application/vnd.google-apps.spreadsheet';
const GOOGLE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const MAX_PARENT_CHAIN_DEPTH = 10;

function splitFolderPath(preferredFolderPath: string): string[] {
  return preferredFolderPath
    .split(/[/\\]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function parseTimestampMs(modifiedTime?: string): number | undefined {
  if (!modifiedTime || modifiedTime.trim().length === 0) {
    return undefined;
  }
  const parsed = Date.parse(modifiedTime);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Ranks ambiguous DocumentLog candidates by:
 * 1) Membership in preferredFolderId,
 * 2) Case-insensitive exact match against rendered copyNameTemplate,
 * 3) Newest valid modifiedTime descending (missing/unparseable timestamps last),
 * 4) Deterministic candidate id.localeCompare tiebreak.
 */
function rankAmbiguousCandidates(params: {
  candidates: readonly LogResolutionCandidate[];
  preferredFolderId: string | undefined;
  expectedCopyName: string;
}): LogResolutionCandidate[] {
  const { candidates, preferredFolderId, expectedCopyName } = params;
  const expectedLower = expectedCopyName.toLowerCase();

  return [...candidates].sort((a, b) => {
    const aInPreferred = preferredFolderId !== undefined && (a.parents?.includes(preferredFolderId) ?? false);
    const bInPreferred = preferredFolderId !== undefined && (b.parents?.includes(preferredFolderId) ?? false);
    if (aInPreferred !== bInPreferred) {
      return aInPreferred ? -1 : 1;
    }

    const aExactName = a.name.toLowerCase() === expectedLower;
    const bExactName = b.name.toLowerCase() === expectedLower;
    if (aExactName !== bExactName) {
      return aExactName ? -1 : 1;
    }

    const aTime = parseTimestampMs(a.modifiedTime);
    const bTime = parseTimestampMs(b.modifiedTime);
    if (aTime !== undefined && bTime !== undefined) {
      if (aTime !== bTime) {
        return bTime - aTime;
      }
    } else if (aTime !== undefined) {
      return -1;
    } else if (bTime !== undefined) {
      return 1;
    }

    return a.id.localeCompare(b.id);
  });
}

function filterCandidatesByConfig(
  candidates: readonly LogResolutionCandidate[],
  fileNameContains: string,
  excludePrefixes: readonly string[],
  excludeSubstrings: readonly string[]
): LogResolutionCandidate[] {
  const normalizedContains = fileNameContains.toLowerCase();
  const normalizedPrefixes = excludePrefixes.map((p) => p.toLowerCase());
  const normalizedSubstrings = excludeSubstrings.map((s) => s.toLowerCase());

  return candidates.filter((candidate) => {
    const lowerName = candidate.name.toLowerCase();
    if (!lowerName.includes(normalizedContains)) {
      return false;
    }
    if (normalizedPrefixes.some((prefix) => lowerName.startsWith(prefix))) {
      return false;
    }
    if (normalizedSubstrings.some((substring) => lowerName.includes(substring))) {
      return false;
    }
    return true;
  });
}

/**
 * Throws the AbortSignal's reason (or an AbortError) when aborted.
 */
function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) {
    return;
  }
  if (signal.reason !== undefined) {
    throw signal.reason;
  }
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  throw err;
}

/**
 * Creates a per-resolveLog-call memoized metadata lookup that treats unreadable ancestors as null,
 * while rethrowing when the caller's AbortSignal has aborted.
 */
function createPerCallGetFileMemo(
  getFile: (
    fileId: string,
    options?: DocumentLogOperationOptions
  ) => Promise<LogDiscoveryFileMetadata>,
  signal?: AbortSignal
): (fileId: string) => Promise<LogDiscoveryFileMetadata | null> {
  const cache = new Map<string, Promise<LogDiscoveryFileMetadata | null>>();
  const forwardOptions = signal !== undefined ? { signal } : undefined;
  return (fileId: string): Promise<LogDiscoveryFileMetadata | null> => {
    throwIfAborted(signal);
    const existing = cache.get(fileId);
    if (existing) {
      return existing;
    }
    const pending = Promise.resolve()
      .then(() => (forwardOptions !== undefined ? getFile(fileId, forwardOptions) : getFile(fileId)))
      .catch((error) => {
        if (signal?.aborted) {
          throw error;
        }
        return null;
      });
    cache.set(fileId, pending);
    return pending;
  };
}

/**
 * Walks parent folder IDs via bounded BFS (up to MAX_PARENT_CHAIN_DEPTH intermediate folders)
 * to determine whether a candidate belongs under rootFolderId.
 */
async function isDescendantOfRoot(
  initialParents: readonly string[] | undefined,
  rootFolderId: string,
  getFile: (fileId: string) => Promise<LogDiscoveryFileMetadata | null>
): Promise<boolean> {
  if (!initialParents || initialParents.length === 0) {
    return false;
  }

  const visited = new Set<string>();
  const queue: Array<{ folderId: string; depth: number }> = [];

  for (const parentId of initialParents) {
    if (parentId === rootFolderId) {
      return true;
    }
    // 'root' is My Drive's terminal root and has no parents above it.
    if (parentId === 'root' || visited.has(parentId)) {
      continue;
    }
    visited.add(parentId);
    queue.push({ folderId: parentId, depth: 1 });
  }

  let head = 0;
  while (head < queue.length) {
    const { folderId, depth } = queue[head++];
    if (depth > MAX_PARENT_CHAIN_DEPTH) {
      continue;
    }

    const folderMeta = await getFile(folderId);
    if (!folderMeta?.parents || folderMeta.parents.length === 0) {
      continue;
    }

    for (const parentId of folderMeta.parents) {
      if (parentId === rootFolderId) {
        return true;
      }
      if (parentId === 'root' || visited.has(parentId) || depth >= MAX_PARENT_CHAIN_DEPTH) {
        continue;
      }
      visited.add(parentId);
      queue.push({ folderId: parentId, depth: depth + 1 });
    }
  }

  return false;
}

function buildCandidateUrl(candidate: LogResolutionCandidate): string {
  const link = candidate.webViewLink?.trim();
  return link && link.length > 0
    ? link
    : `https://docs.google.com/spreadsheets/d/${candidate.id}/edit`;
}

function formatCandidateDate(modifiedTime?: string): string | undefined {
  const ms = parseTimestampMs(modifiedTime);
  if (ms === undefined) {
    return undefined;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

function formatCandidateOptionLabel(candidate: LogResolutionCandidate): string {
  const folder = candidate.parentFolderName?.trim();
  const date = formatCandidateDate(candidate.modifiedTime);
  const metaParts: string[] = [];
  if (folder && folder.length > 0) {
    metaParts.push(folder);
  }
  if (date) {
    metaParts.push(date);
  }
  return metaParts.length > 0 ? `${candidate.name} (${metaParts.join(' · ')})` : candidate.name;
}

function formatReadErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message.trim() : String(error).trim();
  return raw.length > 0 ? raw : 'Unable to read Document Log history right now.';
}

function cellToTrimmedString(cell: LogCellPrimitive | undefined): string {
  if (cell === null || cell === undefined) {
    return '';
  }
  return String(cell).trim();
}

/**
 * Parses an optional `_Config` `aliasesColumn` cell as RFC 4180 CSV with `""` escaped quotes,
 * returning trimmed non-empty alias strings.
 */
function parseRfc4180CsvList(cell: LogCellPrimitive | undefined): string[] {
  const raw = cellToTrimmedString(cell);
  if (raw.length === 0) {
    return [];
  }

  const values: string[] = [];
  let current = '';
  let inQuotes = false;
  let atFieldStart = true;
  let afterClosingQuote = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < raw.length && raw[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === ',') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        values.push(trimmed);
      }
      current = '';
      atFieldStart = true;
      afterClosingQuote = false;
      continue;
    }

    if (atFieldStart && /\s/.test(ch)) {
      continue;
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (afterClosingQuote && /\s/.test(ch)) {
      continue;
    }

    atFieldStart = false;
    afterClosingQuote = false;
    current += ch;
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    values.push(trimmed);
  }

  return values;
}

/**
 * Appends trimmed, non-empty aliases to `targetTuple.aliases`, deduplicating
 * case-insensitively while preserving first-seen order and casing.
 */
function appendUniqueAliases(
  targetTuple: LogTargetDocumentOptionTuple,
  seenAliases: Set<string>,
  parsedAliases: readonly string[]
): void {
  for (const alias of parsedAliases) {
    const normalizedAlias = alias.trim().toLowerCase();
    if (normalizedAlias.length === 0 || seenAliases.has(normalizedAlias)) {
      continue;
    }
    seenAliases.add(normalizedAlias);
    targetTuple.aliases ??= [];
    targetTuple.aliases.push(alias.trim());
  }
}

function parseOptionTableEntry(
  sourceKey: string,
  binding: DocumentLogOptionBinding,
  entry: ReadNamedRangeEntry | undefined
): DocumentLogOptionTableSourceResult {
  if (!entry || entry.status === 'missing_range') {
    return {
      status: 'config_error',
      tuples: [],
      errorMessage:
        entry?.errorMessage ??
        `Named range "${binding.rangeName}" not found on sheet "${binding.sheetName}".`,
    };
  }

  const { values: rows } = entry;
  if (rows.length === 0) {
    return {
      status: 'config_error',
      tuples: [],
      errorMessage: `Option table "${binding.rangeName}" on sheet "${binding.sheetName}" is missing headers and endMarker "${binding.endMarker}".`,
    };
  }

  const headerRow = rows[0] ?? [];
  const headerIndexMap = new Map<string, number>();
  headerRow.forEach((cell, idx) => {
    const headerName = cellToTrimmedString(cell);
    if (headerName.length > 0 && !headerIndexMap.has(headerName)) {
      headerIndexMap.set(headerName, idx);
    }
  });

  const columnEntries: Array<{ colIdx: number; propName: string }> = [];
  for (const [sheetHeader, propName] of Object.entries(binding.columns)) {
    const colIdx = headerIndexMap.get(sheetHeader.trim());
    if (colIdx === undefined) {
      return {
        status: 'config_error',
        tuples: [],
        errorMessage: `Option table "${binding.rangeName}" (${sourceKey}) is missing required header "${sheetHeader}".`,
      };
    }
    columnEntries.push({ colIdx, propName });
  }

  const keyColumnEntry =
    columnEntries.find((c) => c.propName === 'key') ?? columnEntries[0];
  const keyColIdx = keyColumnEntry !== undefined ? keyColumnEntry.colIdx : undefined;
  const dedupProp = keyColumnEntry !== undefined ? keyColumnEntry.propName : 'key';
  const aliasesColIdx =
    binding.aliasesColumn !== undefined
      ? headerIndexMap.get(binding.aliasesColumn.trim())
      : undefined;

  let terminatorIndex = -1;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const col0Text = cellToTrimmedString(row[0]);
    const keyColText = keyColIdx !== undefined ? cellToTrimmedString(row[keyColIdx]) : '';
    if (col0Text === binding.endMarker || keyColText === binding.endMarker) {
      terminatorIndex = i;
      break;
    }
  }

  if (terminatorIndex === -1) {
    return {
      status: 'config_error',
      tuples: [],
      errorMessage: `Option table "${binding.rangeName}" on sheet "${binding.sheetName}" is missing endMarker "${binding.endMarker}".`,
    };
  }

  const tuples: LogTargetDocumentOptionTuple[] = [];
  const tuplesByNormalizedKey = new Map<string, LogTargetDocumentOptionTuple>();
  const seenAliasesByNormalizedKey = new Map<string, Set<string>>();

  for (let i = 1; i < terminatorIndex; i++) {
    const row = rows[i] ?? [];
    const isEntireRowBlank = row.every((cell) => cellToTrimmedString(cell) === '');
    if (isEntireRowBlank) {
      continue;
    }

    const tuple: LogTargetDocumentOptionTuple = {};
    let hasNonBlankMapped = false;
    for (const { colIdx, propName } of columnEntries) {
      const value = cellToTrimmedString(colIdx < row.length ? row[colIdx] : undefined);
      if (value.length > 0) {
        hasNonBlankMapped = true;
      }
      tuple[propName] = value;
    }

    if (!hasNonBlankMapped) {
      continue;
    }

    const rawKey = typeof tuple[dedupProp] === 'string' ? tuple[dedupProp].trim() : '';
    if (rawKey.length === 0) {
      continue;
    }

    const normalizedKey = rawKey.toLowerCase();
    let targetTuple = tuplesByNormalizedKey.get(normalizedKey);
    if (!targetTuple) {
      targetTuple = tuple;
      tuplesByNormalizedKey.set(normalizedKey, targetTuple);
      tuples.push(targetTuple);
    }

    if (aliasesColIdx !== undefined) {
      const parsedAliases = parseRfc4180CsvList(
        aliasesColIdx < row.length ? row[aliasesColIdx] : undefined
      );
      if (parsedAliases.length > 0) {
        let seenAliases = seenAliasesByNormalizedKey.get(normalizedKey);
        if (!seenAliases) {
          seenAliases = new Set<string>();
          seenAliasesByNormalizedKey.set(normalizedKey, seenAliases);
        }
        appendUniqueAliases(targetTuple, seenAliases, parsedAliases);
      }
    }
  }

  return {
    status: 'ready',
    tuples,
  };
}

export interface DocumentLogServiceOptions {
  memoizeResolvePerInstance?: boolean | undefined;
}

type StaleSelectedLogFallback =
  | { status: 'missing_log'; expectedFolderPath: string }
  | { status: 'same_id_inaccessible'; error: LogStorageInaccessibleError }
  | { status: 'resolved'; spreadsheetId: string };

/**
 * Core domain service managing live DocumentLog discovery and Document dehydration/write orchestration.
 */
export class DocumentLogService implements DocumentLogPort, DocumentLogBulkAdminPort {
  private readonly resolveLogMemo: Map<string, Promise<LogResolutionResult>> | undefined;
  private readonly optionTablesMemo:
    | Map<string, Promise<DocumentLogOptionTableSourceResult>>
    | undefined;
  private readonly staleSelectedLogFallbackMemo = new Map<
    string,
    Promise<StaleSelectedLogFallback>
  >();

  constructor(
    private readonly schemaRegistry: LogSchemaRegistryPort,
    private readonly logDiscovery: LogDiscoveryPort,
    private readonly logStorage: LogStoragePort,
    private readonly templateEvaluator: LogTemplateEvaluatorPort,
    private readonly templateParser?: LogTemplateParserPort,
    options?: DocumentLogServiceOptions
  ) {
    this.resolveLogMemo = options?.memoizeResolvePerInstance ? new Map() : undefined;
    this.optionTablesMemo = options?.memoizeResolvePerInstance ? new Map() : undefined;
  }

  private resolveTemplateParser(): LogTemplateParserPort {
    if (this.templateParser) {
      return this.templateParser;
    }
    const candidate = this.templateEvaluator as Partial<LogTemplateParserPort>;
    if (typeof candidate.parseMustacheTemplate === 'function') {
      return candidate as LogTemplateParserPort;
    }
    throw new DocumentLogConfigurationError(
      'DocumentLogService requires a LogTemplateParserPort to parse idGroup and historyDisplay templates.'
    );
  }

  private async loadUiHistoryContext(params: {
    documentTypeKey: string;
    activeCandidateId: string;
    formData?: Readonly<Record<string, unknown>> | undefined;
  }): Promise<{
    readStatus: DocumentLogUiReadStatus;
    idGroup?: string | undefined;
    missingIdFields?: string[] | undefined;
    readErrorMessage?: string | undefined;
    warningMessages?: string[] | undefined;
    entries?: DocumentLogUiHistoryEntry[] | undefined;
  }> {
    const { documentTypeKey, activeCandidateId, formData } = params;
    const { logSchema, targetSchema } = this.requireSchemasForDocumentType(documentTypeKey);
    const templateParser = this.resolveTemplateParser();

    const idGroupExtraction = extractFormIdGroup({
      documentTypeKey,
      formData,
      targetSchema,
      templateParser,
      templateEvaluator: this.templateEvaluator,
    });

    if (!idGroupExtraction.complete) {
      return {
        readStatus: 'idle_incomplete_id',
        missingIdFields: idGroupExtraction.missingIdFields,
      };
    }

    const { idGroup } = idGroupExtraction;
    try {
      const readResult = await this.readLog({
        documentTypeKey,
        selectedLogId: activeCandidateId,
        filterBy: 'idGroup',
        values: [idGroup],
      });

      const orderedEntries =
        logSchema.grouping.rowSortOrder === 'desc'
          ? [...readResult.entries]
          : [...readResult.entries].reverse();

      const entries = orderedEntries.map((entry) =>
        formatHistoryDisplayEntry({
          entry,
          logSchema,
          templateParser,
        })
      );

      if (readResult.warnings.length > 0) {
        return {
          readStatus: 'partial_hydration',
          idGroup,
          warningMessages: readResult.warnings.map((w) => `Row ${w.rowNumber}: ${w.message}`),
          entries,
        };
      }

      return {
        readStatus: 'ready',
        idGroup,
        entries,
      };
    } catch (error) {
      if (error instanceof DocumentLogConfigurationError) {
        throw error;
      }
      return {
        readStatus: 'read_error',
        idGroup,
        readErrorMessage: formatReadErrorMessage(error),
      };
    }
  }

  requiresDocumentLog(documentTypeKey: string): boolean {
    const trimmed = typeof documentTypeKey === 'string' ? documentTypeKey.trim() : '';
    if (trimmed.length === 0) {
      return false;
    }
    return this.schemaRegistry.getDocumentLogSchema(trimmed) !== undefined;
  }

  async queryUiContext(
    request: QueryDocumentLogUiContextRequest
  ): Promise<DocumentLogUiContextResult | undefined> {
    if (!request.documentTypeKey || !this.requiresDocumentLog(request.documentTypeKey)) {
      return undefined;
    }

    if (!request.space) {
      return { status: 'missing_space' };
    }

    let resolution: LogResolutionResult;
    try {
      resolution = await this.resolveLog(request.space);
    } catch (error) {
      if (error instanceof DocumentLogConfigurationError) {
        throw error;
      }
      return {
        status: 'discovery_error',
        spaceName: request.space.name,
        discoveryErrorMessage: error instanceof Error ? error.message : String(error),
      };
    }

    const discoveryConfig = this.schemaRegistry.getDiscoveryConfig(request.space.typeId);

    if (resolution.status === 'missing') {
      const targetFileName = discoveryConfig
        ? this.templateEvaluator.evaluate(discoveryConfig.copyNameTemplate, {
            DocumentSpace: request.space,
          })
        : undefined;
      return {
        status: 'missing',
        spaceName: request.space.name,
        targetFolderPath: resolution.expectedFolderPath,
        ...(targetFileName !== undefined ? { targetFileName } : {}),
      };
    }

    if (resolution.status === 'resolved') {
      const historyContext = await this.loadUiHistoryContext({
        documentTypeKey: request.documentTypeKey,
        activeCandidateId: resolution.candidate.id,
        formData: request.formData,
      });

      return {
        status: 'resolved',
        spaceName: request.space.name,
        activeCandidate: {
          name: resolution.candidate.name,
          url: buildCandidateUrl(resolution.candidate),
        },
        ...historyContext,
      };
    }

    const trimmedSelectedId = request.selectedLogId?.trim();
    const active =
      (trimmedSelectedId
        ? resolution.candidates.find((c) => c.id === trimmedSelectedId)
        : undefined) ?? resolution.candidates[0];

    const candidateOptions: DocumentLogUiCandidateOption[] = resolution.candidates.map(
      (candidate) => ({
        text: formatCandidateOptionLabel(candidate),
        value: candidate.id,
        selected: candidate.id === active.id,
      })
    );

    const historyContext = await this.loadUiHistoryContext({
      documentTypeKey: request.documentTypeKey,
      activeCandidateId: active.id,
      formData: request.formData,
    });

    return {
      status: 'ambiguous',
      spaceName: request.space.name,
      candidateOptions,
      activeCandidate: {
        name: active.name,
        url: buildCandidateUrl(active),
      },
      ...historyContext,
    };
  }

  private async resolveDiscoveryScope(
    space: DocumentLogSpace,
    signal?: AbortSignal
  ): Promise<{ searchSharedDriveId: string | undefined; useFolderDescendantWalk: boolean }> {
    throwIfAborted(signal);
    const fetchMethod = this.schemaRegistry.getSpaceFetchMethod?.(space.typeId);

    if (fetchMethod === 'shared_drives') {
      return {
        searchSharedDriveId: space.abstractStorageId,
        useFolderDescendantWalk: false,
      };
    }

    const forwardOptions = signal !== undefined ? { signal } : undefined;

    if (fetchMethod === 'folders') {
      if (!this.logDiscovery.getFile) {
        throw new DocumentLogConfigurationError(
          'Folder-backed DocumentLog discovery requires LogDiscoveryPort.getFile to be implemented.'
        );
      }
      const containerMeta =
        forwardOptions !== undefined
          ? await this.logDiscovery.getFile(space.abstractStorageId, forwardOptions)
          : await this.logDiscovery.getFile(space.abstractStorageId);
      throwIfAborted(signal);
      return {
        searchSharedDriveId: containerMeta.driveId,
        useFolderDescendantWalk: true,
      };
    }

    if (!this.logDiscovery.getFile) {
      return {
        searchSharedDriveId: space.abstractStorageId,
        useFolderDescendantWalk: false,
      };
    }

    const containerMeta =
      forwardOptions !== undefined
        ? await this.logDiscovery.getFile(space.abstractStorageId, forwardOptions)
        : await this.logDiscovery.getFile(space.abstractStorageId);
    throwIfAborted(signal);
    const isFolderContainer =
      (containerMeta.driveId !== undefined && containerMeta.driveId !== space.abstractStorageId) ||
      (containerMeta.driveId === undefined && containerMeta.mimeType === GOOGLE_FOLDER_MIME_TYPE);

    return {
      searchSharedDriveId: isFolderContainer ? containerMeta.driveId : space.abstractStorageId,
      useFolderDescendantWalk: isFolderContainer,
    };
  }

  private async resolvePreferredFolderId(
    rootFolderId: string,
    preferredFolderPath: string,
    signal?: AbortSignal
  ): Promise<string | undefined> {
    throwIfAborted(signal);
    const pathSegments = splitFolderPath(preferredFolderPath);
    if (!this.logDiscovery.resolveFolderPath || pathSegments.length === 0) {
      return undefined;
    }

    try {
      const { id } =
        signal !== undefined
          ? await this.logDiscovery.resolveFolderPath(rootFolderId, pathSegments, { signal })
          : await this.logDiscovery.resolveFolderPath(rootFolderId, pathSegments);
      return id;
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return undefined;
    }
  }

  private getResolveLogMemoKey(space: DocumentLogSpace): string {
    return `${space.typeId.trim()}::${space.abstractStorageId.trim()}`;
  }

  async resolveLog(
    space: DocumentLogSpace,
    options?: DocumentLogOperationOptions
  ): Promise<LogResolutionResult> {
    const { signal } = options ?? {};
    throwIfAborted(signal);
    if (!this.resolveLogMemo) {
      return this.executeResolveLog(space, signal);
    }

    const memoKey = this.getResolveLogMemoKey(space);
    const existing = this.resolveLogMemo.get(memoKey);
    if (existing) {
      return existing;
    }

    const pending = this.executeResolveLog(space, signal).catch((error) => {
      this.resolveLogMemo?.delete(memoKey);
      throw error;
    });
    this.resolveLogMemo.set(memoKey, pending);
    return pending;
  }

  private async executeResolveLog(
    space: DocumentLogSpace,
    signal?: AbortSignal
  ): Promise<LogResolutionResult> {
    throwIfAborted(signal);
    const discoveryConfig = this.schemaRegistry.getDiscoveryConfig(space.typeId);
    if (!discoveryConfig) {
      throw new DocumentLogConfigurationError(
        'DocumentLog discovery configuration (configuration.documentLog) is not initialized.'
      );
    }
    if (!space.abstractStorageId || space.abstractStorageId.trim().length === 0) {
      throw new DocumentLogConfigurationError(
        `DocumentSpace "${space.name}" is missing abstractStorageId for DocumentLog resolution.`
      );
    }

    const { searchSharedDriveId, useFolderDescendantWalk } = await this.resolveDiscoveryScope(
      space,
      signal
    );
    throwIfAborted(signal);

    const searchQuery = {
      targetName: discoveryConfig.fileNameContains,
      ...(searchSharedDriveId !== undefined ? { sharedDriveId: searchSharedDriveId } : {}),
      mimeTypes: [GOOGLE_SPREADSHEET_MIME_TYPE],
      exactMatch: false,
    };
    const rawMatches =
      signal !== undefined
        ? await this.logDiscovery.searchSpreadsheets(searchQuery, { signal })
        : await this.logDiscovery.searchSpreadsheets(searchQuery);
    throwIfAborted(signal);

    let filtered = filterCandidatesByConfig(
      rawMatches,
      discoveryConfig.fileNameContains,
      discoveryConfig.excludePrefixes,
      discoveryConfig.excludeSubstrings
    );

    let getFileMemo: ((fileId: string) => Promise<LogDiscoveryFileMetadata | null>) | undefined;
    if (useFolderDescendantWalk && filtered.length > 0) {
      getFileMemo = createPerCallGetFileMemo(this.logDiscovery.getFile!, signal);
      const checked = await Promise.all(
        filtered.map(async (candidate) => ({
          candidate,
          isDescendant: await isDescendantOfRoot(
            candidate.parents,
            space.abstractStorageId,
            getFileMemo!
          ),
        }))
      );
      throwIfAborted(signal);
      filtered = checked.filter((entry) => entry.isDescendant).map((entry) => entry.candidate);
    }

    if (filtered.length === 0) {
      return {
        status: 'missing',
        candidates: [],
        expectedFolderPath: discoveryConfig.preferredFolderPath,
      };
    }

    if (filtered.length === 1) {
      return {
        status: 'resolved',
        candidate: filtered[0],
        candidates: [filtered[0]],
      };
    }

    const preferredFolderId = await this.resolvePreferredFolderId(
      space.abstractStorageId,
      discoveryConfig.preferredFolderPath,
      signal
    );
    throwIfAborted(signal);

    const expectedCopyName = this.templateEvaluator.evaluate(discoveryConfig.copyNameTemplate, {
      DocumentSpace: space,
    });
    const ranked = rankAmbiguousCandidates({
      candidates: filtered,
      preferredFolderId,
      expectedCopyName,
    });

    const candidatesWithParents = this.logDiscovery.getFile
      ? await (async () => {
          const memo = getFileMemo ?? createPerCallGetFileMemo(this.logDiscovery.getFile!, signal);
          return Promise.all(
            ranked.map(async (candidate): Promise<LogResolutionCandidate> => {
              const parentId = candidate.parents?.[0]?.trim();
              if (!parentId || parentId === space.abstractStorageId) {
                return candidate;
              }
              const parentMeta = await memo(parentId);
              const folderName = parentMeta?.name?.trim();
              if (!folderName) {
                return candidate;
              }
              return {
                ...candidate,
                parentFolderName: folderName,
              };
            })
          );
        })()
      : ranked;

    throwIfAborted(signal);
    return {
      status: 'ambiguous',
      candidates: candidatesWithParents,
    };
  }

  async copyLog(space: DocumentLogSpace): Promise<CopyDocumentLogResult> {
    const discoveryConfig = this.schemaRegistry.getDiscoveryConfig(space.typeId);
    if (!discoveryConfig) {
      throw new DocumentLogConfigurationError(
        'DocumentLog discovery configuration (configuration.documentLog) is not initialized.'
      );
    }

    const { preferredFolderPath, copyNameTemplate, templateSpreadsheetId } = discoveryConfig;
    const resolution = await this.resolveLog(space);

    if (resolution.status === 'resolved') {
      return {
        created: false,
        candidate: resolution.candidate,
        folderPath: preferredFolderPath,
      };
    }

    if (resolution.status === 'ambiguous') {
      return {
        created: false,
        candidate: resolution.candidates[0],
        folderPath: preferredFolderPath,
      };
    }

    if (!this.logDiscovery.ensureFolderPath || !this.logDiscovery.copyFile) {
      throw new DocumentLogConfigurationError(
        'DocumentLog provisioning requires LogDiscoveryPort.ensureFolderPath and LogDiscoveryPort.copyFile to be implemented.'
      );
    }

    const preferredFolderSegments = splitFolderPath(preferredFolderPath);
    const targetFolder = await this.logDiscovery.ensureFolderPath(
      space.abstractStorageId,
      preferredFolderSegments
    );

    const newName = this.templateEvaluator
      .evaluate(copyNameTemplate, { DocumentSpace: space })
      .trim();
    if (newName.length === 0) {
      throw new DocumentLogConfigurationError(
        `Evaluated DocumentLog copyNameTemplate "${copyNameTemplate}" is empty for space "${space.name}".`
      );
    }

    const candidate = await this.logDiscovery.copyFile(templateSpreadsheetId, {
      targetFolderId: targetFolder.id,
      newName,
    });
    this.invalidateSpaceResolutionMemos(space);

    return {
      created: true,
      candidate,
      folderPath: preferredFolderPath,
    };
  }

  private invalidateSpaceResolutionMemos(space: DocumentLogSpace): void {
    const exactKey = this.getResolveLogMemoKey(space);
    const storageSuffix = `::${space.abstractStorageId.trim()}`;

    if (this.resolveLogMemo) {
      this.resolveLogMemo.delete(exactKey);
      for (const key of this.resolveLogMemo.keys()) {
        if (key.endsWith(storageSuffix)) {
          this.resolveLogMemo.delete(key);
        }
      }
    }

    for (const key of this.staleSelectedLogFallbackMemo.keys()) {
      if (key.endsWith(`::${exactKey}`) || key.endsWith(storageSuffix)) {
        this.staleSelectedLogFallbackMemo.delete(key);
      }
    }
  }

  private requireSchemasForDocumentType(documentTypeKey: string) {
    const logSchema = this.schemaRegistry.getDocumentLogSchema(documentTypeKey);
    if (!logSchema) {
      throw new DocumentLogConfigurationError(
        `No documentLogSchema configured for DocumentType "${documentTypeKey}".`
      );
    }

    const targetSchema = this.schemaRegistry.getTargetSchema(documentTypeKey);
    if (!targetSchema) {
      throw new DocumentLogConfigurationError(
        `No target DocumentSchema metadata found for DocumentType "${documentTypeKey}".`
      );
    }

    return { logSchema, targetSchema };
  }

  private async resolveSpreadsheetId(
    space: DocumentLogSpace | undefined,
    selectedLogId?: string
  ): Promise<string> {
    const trimmedSelectedLogId = selectedLogId?.trim();
    if (trimmedSelectedLogId && trimmedSelectedLogId.length > 0) {
      return trimmedSelectedLogId;
    }

    if (!space) {
      throw new DocumentLogConfigurationError(
        'Document.space is required to resolve a DocumentLog when selectedLogId is not provided.'
      );
    }

    const resolution = await this.resolveLog(space);
    if (resolution.status === 'missing') {
      throw new DocumentLogMissingError(space.name, resolution.expectedFolderPath);
    }
    if (resolution.status === 'ambiguous') {
      throw new DocumentLogAmbiguousError(space.name, resolution.candidates);
    }
    return resolution.candidate.id;
  }

  private parseReadFilter(
    filterBy: LogFilterBy | undefined,
    values: string | string[] | undefined
  ): { filterBy: LogFilterBy; normalizedTargets: Set<string> } | { shortCircuit: true } | undefined {
    if (
      filterBy !== undefined &&
      filterBy !== 'idGroup' &&
      filterBy !== 'idDocument' &&
      filterBy !== 'id'
    ) {
      throw new DocumentLogConfigurationError(
        `Unsupported readLog filterBy "${String(filterBy)}". Expected "idGroup", "idDocument", or "id".`
      );
    }

    const hasFilterBy = filterBy !== undefined;
    const hasValues = values !== undefined;
    if (hasFilterBy !== hasValues) {
      throw new DocumentLogConfigurationError(
        'readLog requires filterBy and values to either both be provided or both be omitted.'
      );
    }

    if (!hasFilterBy || !hasValues) {
      return undefined;
    }

    const rawList = Array.isArray(values) ? values : [values];
    const normalizedTargets = new Set<string>();
    for (const item of rawList) {
      if (typeof item !== 'string') {
        throw new DocumentLogConfigurationError('readLog values must be a string or string[].');
      }
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        normalizedTargets.add(trimmed.toLowerCase());
      }
    }

    if (normalizedTargets.size === 0) {
      return { shortCircuit: true };
    }

    return { filterBy, normalizedTargets };
  }

  async readLog(request: ReadDocumentLogRequest): Promise<ReadDocumentLogResult> {
    const { logSchema, targetSchema } = this.requireSchemasForDocumentType(request.documentTypeKey);
    const parsedFilter = this.parseReadFilter(request.filterBy, request.values);

    if (parsedFilter && 'shortCircuit' in parsedFilter) {
      return {
        spreadsheetId: '',
        sheetName: logSchema.target.sheetName,
        entries: [],
        warnings: [],
      };
    }

    const spreadsheetId = await this.resolveSpreadsheetId(request.space, request.selectedLogId);

    const linkColumns: string[] = [];
    for (const [header, binding] of Object.entries(logSchema.columns)) {
      if (!('template' in binding) && binding.source === 'fileLink') {
        linkColumns.push(header);
      }
    }

    const tableResult = await this.logStorage.readRows({
      target: {
        spreadsheetId,
        sheetName: logSchema.target.sheetName,
        rangeName: logSchema.target.rangeName,
        extentMarker: logSchema.target.extentMarker,
        groupDividerMarker: logSchema.target.groupDividerMarker,
      },
      ...(linkColumns.length > 0 ? { linkColumns } : {}),
    });

    if (tableResult.rows.length === 0) {
      return {
        spreadsheetId,
        sheetName: logSchema.target.sheetName,
        entries: [],
        warnings: [],
      };
    }

    const { dynamicOptions, dynamicTableErrors } = await this.readBoundOptionTablesForHydration(
      request.documentTypeKey,
      spreadsheetId,
      logSchema
    );

    const hydrateRow = buildLogRowHydrator({
      documentTypeKey: request.documentTypeKey,
      logSchema,
      targetSchema,
      templateEvaluator: this.templateEvaluator,
      dynamicOptions,
      dynamicTableErrors,
    });

    const allEntries: DocumentLogEntry[] = [];
    const allWarnings: RowHydrationWarning[] = [];
    for (const row of tableResult.rows) {
      const hydrated = hydrateRow(row);
      allEntries.push(hydrated.entry);
      allWarnings.push(...hydrated.warnings);
    }

    if (!parsedFilter) {
      return {
        spreadsheetId,
        sheetName: logSchema.target.sheetName,
        entries: allEntries,
        warnings: allWarnings,
      };
    }

    const matchedEntries = allEntries.filter((entry) => {
      const candidateKey = entry.document[parsedFilter.filterBy];
      return (
        typeof candidateKey === 'string' &&
        parsedFilter.normalizedTargets.has(candidateKey.trim().toLowerCase())
      );
    });
    const matchedRowNumbers = new Set(matchedEntries.map((entry) => entry.rowNumber));
    const scopedWarnings = allWarnings.filter((warning) =>
      matchedRowNumbers.has(warning.rowNumber)
    );

    return {
      spreadsheetId,
      sheetName: logSchema.target.sheetName,
      entries: matchedEntries,
      warnings: scopedWarnings,
    };
  }

  /**
   * Reads all requested `_Config` option tables, using `selectedLogId` directly against Google Sheets
   * with zero Drive discovery and falling back once to `resolveLog(space)` on `LogStorageInaccessibleError`.
   */
  async readOptionTables(
    request: ReadOptionTablesRequest,
    options?: DocumentLogOperationOptions
  ): Promise<ReadOptionTablesResult> {
    const { signal } = options ?? {};
    throwIfAborted(signal);
    const { logSchema } = this.requireSchemasForDocumentType(request.documentTypeKey);

    const trimmedSelectedId = request.selectedLogId?.trim();
    const hasSelectedLogId = trimmedSelectedId !== undefined && trimmedSelectedId.length > 0;
    const spaceStorageId = (request.space?.abstractStorageId ?? request.space?.id ?? '').trim();

    if (spaceStorageId.length === 0 && !hasSelectedLogId) {
      return {
        status: 'missing_space',
        tables: {},
      };
    }

    const optionBindings = logSchema.optionBindings ?? {};
    const requestedKeys =
      request.sourceKeys && request.sourceKeys.length > 0
        ? Array.from(new Set(request.sourceKeys))
        : Object.keys(optionBindings);

    const normalizedSpace: DocumentLogSpace | undefined =
      spaceStorageId.length > 0
        ? {
            id: request.space?.id?.trim() || spaceStorageId,
            typeId: request.space?.typeId?.trim() ?? '',
            name: request.space?.name?.trim() ?? '',
            abstractStorageId: spaceStorageId,
          }
        : undefined;

    if (!hasSelectedLogId) {
      const resolution =
        signal !== undefined
          ? await this.resolveLog(normalizedSpace!, { signal })
          : await this.resolveLog(normalizedSpace!);
      throwIfAborted(signal);
      if (resolution.status === 'missing') {
        return {
          status: 'missing_log',
          expectedFolderPath: resolution.expectedFolderPath,
          tables: {},
        };
      }
      const spreadsheetId =
        resolution.status === 'resolved'
          ? resolution.candidate.id.trim()
          : resolution.candidates[0].id.trim();
      return this.readOptionTablesForSpreadsheet({
        documentTypeKey: request.documentTypeKey,
        spreadsheetId,
        logSchema,
        requestedKeys,
        signal,
      });
    }

    const fallbackMemoKey = normalizedSpace
      ? `${trimmedSelectedId}::${this.getResolveLogMemoKey(normalizedSpace)}`
      : undefined;

    if (fallbackMemoKey) {
      const memoizedFallback = this.staleSelectedLogFallbackMemo.get(fallbackMemoKey);
      if (memoizedFallback) {
        return this.applyStaleSelectedLogFallback({
          fallback: await memoizedFallback,
          documentTypeKey: request.documentTypeKey,
          logSchema,
          requestedKeys,
          signal,
        });
      }
    }

    try {
      return await this.readOptionTablesForSpreadsheet({
        documentTypeKey: request.documentTypeKey,
        spreadsheetId: trimmedSelectedId,
        logSchema,
        requestedKeys,
        signal,
      });
    } catch (error) {
      throwIfAborted(signal);
      if (!(error instanceof LogStorageInaccessibleError)) {
        throw error;
      }
      if (!normalizedSpace || !fallbackMemoKey) {
        const discoveryConfig = this.schemaRegistry.getDiscoveryConfig(request.space?.typeId);
        return {
          status: 'missing_log',
          expectedFolderPath: discoveryConfig?.preferredFolderPath ?? '',
          tables: {},
        };
      }

      let fallbackPromise = this.staleSelectedLogFallbackMemo.get(fallbackMemoKey);
      if (!fallbackPromise) {
        fallbackPromise = this.resolveStaleSelectedLogFallback(
          trimmedSelectedId,
          normalizedSpace,
          error,
          signal
        ).catch((resolveError) => {
          this.staleSelectedLogFallbackMemo.delete(fallbackMemoKey);
          throw resolveError;
        });
        this.staleSelectedLogFallbackMemo.set(fallbackMemoKey, fallbackPromise);
      }

      const fallback = await fallbackPromise;
      throwIfAborted(signal);
      return this.applyStaleSelectedLogFallback({
        fallback,
        documentTypeKey: request.documentTypeKey,
        logSchema,
        requestedKeys,
        signal,
      });
    }
  }

  private async readOptionTablesForSpreadsheet(params: {
    documentTypeKey: string;
    spreadsheetId: string;
    logSchema: DeepReadonly<DocumentLogSchema>;
    requestedKeys: readonly string[];
    signal?: AbortSignal | undefined;
  }): Promise<ReadOptionTablesResult> {
    const { tableResults } = await this.loadOptionTableEntries({
      ...params,
      requireReadNamedRanges: true,
    });
    return {
      status: 'ready',
      spreadsheetId: params.spreadsheetId,
      tables: tableResults,
    };
  }

  private async resolveStaleSelectedLogFallback(
    staleSpreadsheetId: string,
    space: DocumentLogSpace,
    inaccessibleError: LogStorageInaccessibleError,
    signal?: AbortSignal
  ): Promise<StaleSelectedLogFallback> {
    throwIfAborted(signal);
    const resolution =
      signal !== undefined
        ? await this.resolveLog(space, { signal })
        : await this.resolveLog(space);
    throwIfAborted(signal);
    if (resolution.status === 'missing') {
      return {
        status: 'missing_log',
        expectedFolderPath: resolution.expectedFolderPath,
      };
    }
    const fallbackId =
      resolution.status === 'resolved'
        ? resolution.candidate.id.trim()
        : resolution.candidates[0].id.trim();
    if (fallbackId === staleSpreadsheetId) {
      return {
        status: 'same_id_inaccessible',
        error: inaccessibleError,
      };
    }
    return {
      status: 'resolved',
      spreadsheetId: fallbackId,
    };
  }

  private async applyStaleSelectedLogFallback(params: {
    fallback: StaleSelectedLogFallback;
    documentTypeKey: string;
    logSchema: DeepReadonly<DocumentLogSchema>;
    requestedKeys: readonly string[];
    signal?: AbortSignal | undefined;
  }): Promise<ReadOptionTablesResult> {
    const { fallback, documentTypeKey, logSchema, requestedKeys, signal } = params;
    throwIfAborted(signal);
    if (fallback.status === 'missing_log') {
      return {
        status: 'missing_log',
        expectedFolderPath: fallback.expectedFolderPath,
        tables: {},
      };
    }
    if (fallback.status === 'same_id_inaccessible') {
      throw fallback.error;
    }
    return this.readOptionTablesForSpreadsheet({
      documentTypeKey,
      spreadsheetId: fallback.spreadsheetId,
      logSchema,
      requestedKeys,
      signal,
    });
  }

  private async loadOptionTableEntries(params: {
    documentTypeKey: string;
    spreadsheetId: string;
    logSchema: DeepReadonly<DocumentLogSchema>;
    requestedKeys: readonly string[];
    requireReadNamedRanges: boolean;
    signal?: AbortSignal | undefined;
  }): Promise<{
    tuplesBySource: Record<string, readonly LogTargetDocumentOptionTuple[]>;
    tableResults: Record<string, DocumentLogOptionTableSourceResult>;
  }> {
    const {
      documentTypeKey,
      spreadsheetId,
      logSchema,
      requestedKeys,
      requireReadNamedRanges,
      signal,
    } = params;
    throwIfAborted(signal);
    const optionBindings = logSchema.optionBindings ?? {};
    const uniqueKeys = Array.from(new Set(requestedKeys));
    if (uniqueKeys.length === 0) {
      return { tuplesBySource: {}, tableResults: {} };
    }

    const pendingPromises = new Map<string, Promise<DocumentLogOptionTableSourceResult>>();
    const missingTargets: Array<{ key: string; sheetName: string; rangeName: string }> = [];

    for (const sourceKey of uniqueKeys) {
      const memoKey = `${documentTypeKey}::${spreadsheetId}::${sourceKey}`;
      const existing = this.optionTablesMemo?.get(memoKey);
      if (existing) {
        pendingPromises.set(sourceKey, existing);
        continue;
      }

      const binding = optionBindings[sourceKey];
      if (!binding) {
        pendingPromises.set(
          sourceKey,
          Promise.resolve({
            status: 'config_error',
            tuples: [],
            errorMessage: `Missing optionBinding for "${sourceKey}" on DocumentType "${documentTypeKey}".`,
          })
        );
        continue;
      }

      missingTargets.push({
        key: sourceKey,
        sheetName: binding.sheetName,
        rangeName: binding.rangeName,
      });
    }

    if (missingTargets.length > 0) {
      if (!this.logStorage.readNamedRanges) {
        if (requireReadNamedRanges) {
          throw new DocumentLogConfigurationError(
            'LogStoragePort.readNamedRanges is required to read DocumentLog option tables.'
          );
        }
      } else {
        const readRequest = {
          spreadsheetId,
          targets: missingTargets,
        };
        const batchPromise =
          signal !== undefined
            ? this.logStorage.readNamedRanges(readRequest, { signal })
            : this.logStorage.readNamedRanges(readRequest);

        for (const target of missingTargets) {
          const binding = optionBindings[target.key]!;
          const memoKey = `${documentTypeKey}::${spreadsheetId}::${target.key}`;
          const entryPromise = batchPromise
            .then((batchEntries) =>
              parseOptionTableEntry(target.key, binding, batchEntries[target.key])
            )
            .catch((error) => {
              this.optionTablesMemo?.delete(memoKey);
              throw error;
            });
          this.optionTablesMemo?.set(memoKey, entryPromise);
          pendingPromises.set(target.key, entryPromise);
        }
      }
    }

    const tableResults: Record<string, DocumentLogOptionTableSourceResult> = {};
    const tuplesBySource: Record<string, readonly LogTargetDocumentOptionTuple[]> = {};

    await Promise.all(
      Array.from(pendingPromises.entries()).map(async ([sourceKey, promise]) => {
        const result = await promise;
        tableResults[sourceKey] = result;
        if (result.status === 'ready') {
          const { tuples } = result;
          tuplesBySource[sourceKey] = tuples;
        }
      })
    );

    return { tuplesBySource, tableResults };
  }

  private async readBoundOptionTables(
    documentTypeKey: string,
    spreadsheetId: string,
    logSchema: DeepReadonly<DocumentLogSchema>
  ): Promise<{
    tuplesBySource: Record<string, readonly LogTargetDocumentOptionTuple[]>;
    tableResults: Record<string, DocumentLogOptionTableSourceResult>;
  }> {
    const keys = Object.keys(logSchema.optionBindings ?? {});
    return this.loadOptionTableEntries({
      documentTypeKey,
      spreadsheetId,
      logSchema,
      requestedKeys: keys,
      requireReadNamedRanges: false,
    });
  }

  private async readBoundOptionTablesForHydration(
    documentTypeKey: string,
    spreadsheetId: string,
    logSchema: DeepReadonly<DocumentLogSchema>
  ): Promise<{
    dynamicOptions: Record<string, readonly LogTargetDocumentOptionTuple[]>;
    dynamicTableErrors: Record<string, string>;
  }> {
    const keys = Object.keys(logSchema.optionBindings ?? {});
    if (keys.length === 0) {
      return { dynamicOptions: {}, dynamicTableErrors: {} };
    }

    const { tuplesBySource: dynamicOptions, tableResults } = await this.loadOptionTableEntries({
      documentTypeKey,
      spreadsheetId,
      logSchema,
      requestedKeys: keys,
      requireReadNamedRanges: false,
    });
    const dynamicTableErrors: Record<string, string> = {};
    for (const [sourceKey, entry] of Object.entries(tableResults)) {
      if (entry.status !== 'ready') {
        const { errorMessage } = entry;
        dynamicTableErrors[sourceKey] = errorMessage;
      }
    }
    return { dynamicOptions, dynamicTableErrors };
  }

  private buildOptionWriteTargets(params: {
    documentData: Readonly<Record<string, unknown>>;
    enrichedData: Readonly<Record<string, unknown>>;
    logSchema: DeepReadonly<DocumentLogSchema>;
    targetSchema: DeepReadonly<LogTargetDocumentSchema>;
    tableResults: Readonly<Record<string, DocumentLogOptionTableSourceResult>>;
  }): LogOptionWriteTarget[] {
    const { documentData, enrichedData, logSchema, targetSchema, tableResults } = params;
    const { optionBindings } = logSchema;
    if (!optionBindings) {
      return [];
    }

    interface PendingOptionWrite {
      item: LogOptionWriteItem;
      defaultNameProps: Set<string>;
    }

    const coalescedBySource = new Map<string, Map<string, PendingOptionWrite>>();
    const sourceOrder: string[] = [];

    for (const field of targetSchema.fields) {
      const { options: fieldOptions } = field;
      if (!fieldOptions?.allowUserInput) {
        continue;
      }
      const { source: sourceKey, key: keyProp, name: nameProp } = fieldOptions;
      const binding = optionBindings[sourceKey];
      if (!binding) {
        continue;
      }
      const rawInput = documentData[field.key];
      const enrichedVal = enrichedData[field.key];

      let keyStr = '';
      let suppliedName = '';
      if (enrichedVal !== null && typeof enrichedVal === 'object') {
        const obj = enrichedVal as Record<string, unknown>;
        if (obj[keyProp] !== undefined && obj[keyProp] !== null) {
          keyStr = String(obj[keyProp]).trim();
        }
        if (nameProp && obj[nameProp] !== undefined && obj[nameProp] !== null) {
          suppliedName = String(obj[nameProp]).trim();
        }
      } else if (typeof rawInput === 'string') {
        keyStr = rawInput.trim();
      }

      if (keyStr.length === 0) {
        continue;
      }

      const tableResult = tableResults[sourceKey];
      if (!tableResult) {
        continue;
      }
      if (tableResult.status === 'config_error') {
        throw new DocumentLogConfigurationError(
          `config_error: ${tableResult.errorMessage ?? `Option table "${binding.rangeName}" is misconfigured.`}`
        );
      }

      const values: Record<string, string> = {
        [keyProp]: keyStr,
      };
      const linkedProps = new Set<string>();

      for (const sibling of targetSchema.fields) {
        if (sibling.linkedField?.sourceField !== field.key) {
          continue;
        }
        linkedProps.add(sibling.linkedField.sourceProperty);
        const linkedRaw = enrichedData[sibling.key] ?? documentData[sibling.key];
        if (typeof linkedRaw === 'string' && linkedRaw.trim().length > 0) {
          values[sibling.linkedField.sourceProperty] = linkedRaw.trim();
        }
      }

      if (nameProp && values[nameProp] === undefined && suppliedName.length > 0) {
        values[nameProp] = suppliedName;
      }

      const defaultNameProps = new Set<string>();
      if (nameProp && !linkedProps.has(nameProp)) {
        defaultNameProps.add(nameProp);
      }

      let sourceMap = coalescedBySource.get(sourceKey);
      if (!sourceMap) {
        sourceMap = new Map<string, PendingOptionWrite>();
        coalescedBySource.set(sourceKey, sourceMap);
        sourceOrder.push(sourceKey);
      }

      const normKey = keyStr.toLowerCase();
      const existingPending = sourceMap.get(normKey);
      if (existingPending) {
        for (const [prop, val] of Object.entries(values)) {
          if (
            (!existingPending.item.values[prop] || existingPending.item.values[prop].trim() === '') &&
            val.trim().length > 0
          ) {
            existingPending.item.values[prop] = val;
          }
        }
        for (const prop of defaultNameProps) {
          existingPending.defaultNameProps.add(prop);
        }
      } else {
        sourceMap.set(normKey, { item: { key: keyStr, values }, defaultNameProps });
      }
    }

    const targets: LogOptionWriteTarget[] = [];
    for (const sourceKey of sourceOrder) {
      const binding = optionBindings[sourceKey];
      const tableResult = tableResults[sourceKey];
      const sourceMap = coalescedBySource.get(sourceKey);
      if (!binding || !tableResult || tableResult.status !== 'ready' || !sourceMap) {
        continue;
      }

      const fieldForSource = targetSchema.fields.find((f) => f.options?.source === sourceKey);
      const keyProp = fieldForSource?.options?.key ?? 'key';
      const mappedProps = Array.from(new Set(Object.values(binding.columns)));

      const existingByNormKey = new Map<string, LogTargetDocumentOptionTuple>();
      for (const tuple of tableResult.tuples) {
        const rawTupleKey = tuple[keyProp];
        const norm =
          rawTupleKey !== undefined && rawTupleKey !== null ? String(rawTupleKey).trim().toLowerCase() : '';
        if (norm.length > 0 && !existingByNormKey.has(norm)) {
          existingByNormKey.set(norm, tuple);
        }
      }

      const itemsToWrite: LogOptionWriteItem[] = [];
      for (const { item, defaultNameProps } of sourceMap.values()) {
        const existingTuple = existingByNormKey.get(item.key.trim().toLowerCase());
        if (!existingTuple) {
          // Only synthesize Name = key when creating a brand-new row; existing blank Name cells stay untouched unless explicitly supplied.
          for (const prop of defaultNameProps) {
            if (!item.values[prop] || item.values[prop].trim() === '') {
              item.values[prop] = item.key.trim();
            }
          }
          itemsToWrite.push(item);
          continue;
        }
        const needsBackfill = mappedProps.some((prop) => {
          const existingCell = existingTuple[prop];
          const existingBlank =
            existingCell === undefined ||
            existingCell === null ||
            String(existingCell).trim() === '';
          const suppliedVal = (item.values[prop] ?? '').trim();
          return existingBlank && suppliedVal.length > 0;
        });
        if (needsBackfill) {
          itemsToWrite.push(item);
        }
      }

      if (itemsToWrite.length > 0) {
        targets.push({
          sheetName: binding.sheetName,
          rangeName: binding.rangeName,
          ...(binding.validationRangeName !== undefined
            ? { validationRangeName: binding.validationRangeName }
            : {}),
          endMarker: binding.endMarker,
          columns: { ...binding.columns },
          ...(keyProp !== 'key' ? { keyProperty: keyProp } : {}),
          items: itemsToWrite,
        });
      }
    }

    return targets;
  }

  async writeLog(request: WriteDocumentLogRequest): Promise<WriteDocumentLogResult> {
    const { document, fileUri, selectedLogId } = request;
    const { logSchema, targetSchema } = this.requireSchemasForDocumentType(document.type);

    const spreadsheetId = await this.resolveSpreadsheetId(document.space, selectedLogId);
    const { tuplesBySource: dynamicOptions, tableResults } = await this.readBoundOptionTables(
      document.type,
      spreadsheetId,
      logSchema
    );
    const enrichedData = enrichDocumentData(document.data, targetSchema, dynamicOptions);

    const optionWrites = this.buildOptionWriteTargets({
      documentData: document.data,
      enrichedData,
      logSchema,
      targetSchema,
      tableResults,
    });
    const templateSpreadsheetId =
      optionWrites.length > 0
        ? this.schemaRegistry.getDiscoveryConfig(document.space?.typeId)?.templateSpreadsheetId
        : undefined;

    const { rowData, readOnlyColumns } = mapDocumentToLogRow({
      document,
      logSchema,
      targetSchema,
      templateEvaluator: this.templateEvaluator,
      fileUri,
      enrichedData,
    });

    const targetKeys = computeTargetRowKeys({
      document,
      logSchema,
      targetSchema,
      templateEvaluator: this.templateEvaluator,
      enrichedData,
    });

    const rowKeyExtractor = buildRowKeyExtractor({
      logSchema,
      targetSchema,
      templateEvaluator: this.templateEvaluator,
      dynamicOptions,
    });

    const insertResult = await this.logStorage.insertRow({
      target: {
        spreadsheetId,
        sheetName: logSchema.target.sheetName,
        rangeName: logSchema.target.rangeName,
        extentMarker: logSchema.target.extentMarker,
        groupDividerMarker: logSchema.target.groupDividerMarker,
      },
      rowData,
      rowKeyExtractor,
      ...(targetKeys !== null ? { targetKeys } : {}),
      ...(readOnlyColumns.length > 0 ? { readOnlyColumns } : {}),
      ...(optionWrites.length > 0 ? { optionWrites } : {}),
      ...(templateSpreadsheetId !== undefined ? { templateSpreadsheetId } : {}),
      groupSortOrder: logSchema.grouping.groupSortOrder,
      rowSortOrder: logSchema.grouping.rowSortOrder,
      duplicatePolicy: logSchema.grouping.duplicatePolicy,
    });

    if (optionWrites.length > 0 && this.optionTablesMemo) {
      this.invalidateOptionTablesMemo(spreadsheetId);
    }

    const hasValidSheetId =
      insertResult.sheetId !== undefined && Number.isFinite(insertResult.sheetId);
    const uri = hasValidSheetId
      ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=${insertResult.sheetId}&range=${insertResult.rowNumber}:${insertResult.rowNumber}`
      : `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

    return {
      spreadsheetId,
      sheetName: logSchema.target.sheetName,
      ...(hasValidSheetId ? { sheetId: insertResult.sheetId } : {}),
      rowNumber: insertResult.rowNumber,
      action: insertResult.action,
      uri,
    };
  }

  private invalidateOptionTablesMemo(spreadsheetId: string): void {
    if (!this.optionTablesMemo) {
      return;
    }
    for (const memoKey of this.optionTablesMemo.keys()) {
      if (memoKey.includes(`::${spreadsheetId}::`)) {
        this.optionTablesMemo.delete(memoKey);
      }
    }
  }

  /**
   * Administrative bulk-write path (`DocumentLogBulkAdminPort`).
   * Writes a batch of grouped, sorted rows atomically and invalidates `optionTablesMemo`.
   */
  async writeLogBatch(
    request: WriteDocumentLogBatchRequest
  ): Promise<WriteDocumentLogBatchResult> {
    if (!this.logStorage.writeRowsBatch) {
      throw new DocumentLogConfigurationError(
        'LogStoragePort.writeRowsBatch is not implemented.'
      );
    }

    const { logSchema, targetSchema } = this.requireSchemasForDocumentType(
      request.documentTypeKey
    );
    const spreadsheetId = await this.resolveSpreadsheetId(
      request.space,
      request.selectedLogId
    );
    const { tuplesBySource: dynamicOptions } = await this.readBoundOptionTables(
      request.documentTypeKey,
      spreadsheetId,
      logSchema
    );

    let effectiveDynamicOptions = dynamicOptions;
    const optionWrites = request.optionWrites ?? [];
    if (optionWrites.length > 0 && logSchema.optionBindings) {
      const nextOptions: Record<string, LogTargetDocumentOptionTuple[]> = {};
      for (const [key, tuples] of Object.entries(dynamicOptions)) {
        nextOptions[key] = [...tuples];
      }
      for (const ow of optionWrites) {
        const matchedSourceKey = Object.entries(logSchema.optionBindings).find(
          ([, binding]) => binding.sheetName === ow.sheetName && binding.rangeName === ow.rangeName
        )?.[0];
        if (!matchedSourceKey) {
          continue;
        }
        const keyProp = ow.keyProperty ?? 'key';
        const incomingTuples: LogTargetDocumentOptionTuple[] = ow.items.map(
          ({ key: itemKey, values: itemValues }) => {
            const props: Record<string, string | undefined> = { ...itemValues };
            if (props[keyProp] === undefined) {
              props[keyProp] = itemKey;
            }
            const { name: nameVal } = itemValues;
            return {
              key: itemKey,
              ...(nameVal !== undefined && nameVal.trim().length > 0 ? { name: nameVal } : {}),
              properties: props,
            };
          }
        );
        if (ow.mode === 'replace') {
          nextOptions[matchedSourceKey] = incomingTuples;
        } else {
          const existing = [...(nextOptions[matchedSourceKey] ?? [])];
          const existingKeys = new Set(
            existing.map((t) => (t.key ?? '').trim().toLowerCase())
          );
          for (const tuple of incomingTuples) {
            const norm = (tuple.key ?? '').trim().toLowerCase();
            if (!existingKeys.has(norm)) {
              existing.push(tuple);
              existingKeys.add(norm);
            }
          }
          nextOptions[matchedSourceKey] = existing;
        }
      }
      effectiveDynamicOptions = nextOptions;
    }

    const readOnlyColumnsSet = new Set<string>();
    const rows: WriteLogRowsBatchItem[] = [];
    const writeMode = request.writeMode ?? (request.allowNonEmpty ? 'replace-tab' : 'fresh');
    const allowNonEmpty =
      request.allowNonEmpty ?? (writeMode === 'replace-tab' || writeMode === 'merge');

    const existingIdentityIds = new Set<string>();
    const skippedIdentityIds: string[] = [];
    let rowKeyExtractor: ((row: LogRowValues) => LogRowKey | null) | undefined;

    if (writeMode === 'merge') {
      const readRes = await this.logStorage.readRows({
        target: {
          spreadsheetId,
          sheetName: logSchema.target.sheetName,
          rangeName: logSchema.target.rangeName,
          extentMarker: logSchema.target.extentMarker,
          groupDividerMarker: logSchema.target.groupDividerMarker,
        },
      });
      const hydrate = buildLogRowHydrator({
        documentTypeKey: request.documentTypeKey,
        logSchema,
        targetSchema,
        templateEvaluator: this.templateEvaluator,
        dynamicOptions,
      });
      const existingEntries = readRes.rows.map((r) => hydrate(r).entry);

      if (optionWrites.length > 0 && logSchema.optionBindings) {
        for (const ow of optionWrites) {
          if (ow.mode !== 'replace') {
            continue;
          }
          const matchedSourceKey = Object.entries(logSchema.optionBindings).find(
            ([, binding]) => binding.sheetName === ow.sheetName && binding.rangeName === ow.rangeName
          )?.[0];
          if (!matchedSourceKey) {
            continue;
          }
          const validKeys = new Set(
            ow.items.map((item) => item.key.trim().toLowerCase()).filter((k) => k.length > 0)
          );
          for (const field of targetSchema.fields) {
            if (field.options?.source !== matchedSourceKey) {
              continue;
            }
            const keyProp = field.options.key ?? 'key';
            for (const existingEntry of existingEntries) {
              const rawVal = existingEntry.document.data[field.key];
              if (rawVal === undefined || rawVal === null) {
                continue;
              }
              let refKey = '';
              if (typeof rawVal === 'string') {
                refKey = rawVal.trim();
              } else if (typeof rawVal === 'object') {
                const record = rawVal as Record<string, unknown>;
                const nested = record[keyProp] ?? record.key;
                if (typeof nested === 'string') {
                  refKey = nested.trim();
                }
              }
              if (refKey.length > 0 && !validKeys.has(refKey.toLowerCase())) {
                throw new DocumentLogConfigurationError(
                  `Cannot replace "${matchedSourceKey}" on merge: retained target row ${existingEntry.rowNumber} references "${refKey}" in field "${field.key}", which would be orphaned.`
                );
              }
            }
          }
        }
      }

      for (const existingEntry of existingEntries) {
        const existingId = existingEntry.document.id?.trim();
        if (existingId && existingId.length > 0) {
          existingIdentityIds.add(existingId);
        }
      }

      rowKeyExtractor = buildRowKeyExtractor({
        logSchema,
        targetSchema,
        templateEvaluator: this.templateEvaluator,
        dynamicOptions: effectiveDynamicOptions,
      });
    }

    const identityIdTemplate =
      typeof targetSchema.identity?.id === 'string' ? targetSchema.identity.id : undefined;

    for (let idx = 0; idx < request.items.length; idx++) {
      const item = request.items[idx]!;
      const enrichedData = enrichDocumentData(
        item.document.data,
        targetSchema,
        effectiveDynamicOptions
      );

      if (writeMode === 'merge') {
        const candidateId =
          identityIdTemplate !== undefined
            ? this.templateEvaluator.evaluate(identityIdTemplate, enrichedData).trim()
            : (item.document.id?.trim() ?? '');
        if (candidateId.length > 0 && existingIdentityIds.has(candidateId)) {
          skippedIdentityIds.push(candidateId);
          continue;
        }
      }

      const { rowData, readOnlyColumns } = mapDocumentToLogRow({
        document: item.document,
        logSchema,
        targetSchema,
        templateEvaluator: this.templateEvaluator,
        fileUri: item.fileUri,
        enrichedData,
      });
      for (const col of readOnlyColumns) {
        readOnlyColumnsSet.add(col);
      }

      const targetKeys = computeTargetRowKeys({
        document: item.document,
        logSchema,
        targetSchema,
        templateEvaluator: this.templateEvaluator,
        enrichedData,
      });
      if (targetKeys === null) {
        throw new DocumentLogConfigurationError(
          `Batch item ${idx} is missing required grouping/sorting identity keys for "${request.documentTypeKey}".`
        );
      }
      rows.push({ rowData, targetKeys });
    }

    const readOnlyColumns = Array.from(readOnlyColumnsSet);
    const templateSpreadsheetId =
      optionWrites.length > 0
        ? this.schemaRegistry.getDiscoveryConfig(request.space.typeId)?.templateSpreadsheetId
        : undefined;

    const batchResult = await this.logStorage.writeRowsBatch({
      target: {
        spreadsheetId,
        sheetName: logSchema.target.sheetName,
        rangeName: logSchema.target.rangeName,
        extentMarker: logSchema.target.extentMarker,
        groupDividerMarker: logSchema.target.groupDividerMarker,
      },
      rows,
      writeMode,
      ...(rowKeyExtractor !== undefined ? { rowKeyExtractor } : {}),
      groupSortOrder: logSchema.grouping.groupSortOrder,
      rowSortOrder: logSchema.grouping.rowSortOrder,
      ...(readOnlyColumns.length > 0 ? { readOnlyColumns } : {}),
      allowNonEmpty,
      ...(optionWrites.length > 0 ? { optionWrites } : {}),
      ...(templateSpreadsheetId !== undefined ? { templateSpreadsheetId } : {}),
    });

    this.invalidateOptionTablesMemo(spreadsheetId);

    return {
      spreadsheetId,
      sheetName: logSchema.target.sheetName,
      ...(batchResult.sheetId !== undefined ? { sheetId: batchResult.sheetId } : {}),
      writtenRows: batchResult.writtenRows,
      ...(writeMode === 'merge' ? { skippedRows: skippedIdentityIds.length, skippedIdentityIds } : {}),
      groupCount: batchResult.groupCount,
      ...(batchResult.firstRowNumber !== undefined
        ? { firstRowNumber: batchResult.firstRowNumber }
        : {}),
      ...(batchResult.lastRowNumber !== undefined
        ? { lastRowNumber: batchResult.lastRowNumber }
        : {}),
    };
  }
}
