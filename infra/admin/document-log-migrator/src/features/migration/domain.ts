import type {
  ApplyMigrationRequest,
  ApplyMigrationResult,
  ConfigWriteMode,
  DocumentLogTargetPort,
  DraftMigrationPlan,
  DryRunMigrationRequest,
  DryRunMigrationResult,
  ExpectedPartialHydrationWarning,
  ExpectedWarningManifest,
  InspectedLegacyRow,
  InspectMigrationRequest,
  InspectMigrationResult,
  LegacyGridCell,
  LegacyGridRow,
  LegacyGridSheet,
  LegacyLogReaderPort,
  LogMigrationPort,
  MigrationPlan,
  MigrationWarning,
  OptionCandidateMapping,
  PlanMigrationRequest,
  PlanMigrationResult,
  RowHydrationWarningSummary,
  TargetLogEntrySummary,
  TargetLogResolution,
  TargetOptionTuple,
  TargetSpaceSummary,
  TargetWriteMode,
  Tier1ValidationError,
  VerifyMigrationRequest,
  VerifyMigrationResult,
} from './ports';
import {
  getMigrationProfile,
  type MigrationProfile,
  type SecondarySourceProfile,
} from './profiles';
import { computeCanonicalDigest } from './canonical-digest';
import { getPresetDefinition, transformInspectedRows } from './plan-transforms';
import {
  buildEffectiveOptionTables,
  computeTargetDiff,
  findOrphanedOptionReferences,
  formatDryRunReportMarkdown,
  validateRowsTwoTier,
} from './dry-run-validator';

const SHEET_ERROR_VALUES = new Set([
  '#REF!',
  '#N/A',
  '#VALUE!',
  '#NAME?',
  '#ERROR!',
  '#DIV/0!',
  '#NUM!',
  '#NULL!',
]);

function getCellText(cell: LegacyGridCell | undefined): string {
  if (!cell) {
    return '';
  }
  if (typeof cell.formattedValue === 'string') {
    return cell.formattedValue.trim();
  }
  if (cell.effectiveValue !== null && cell.effectiveValue !== undefined) {
    return String(cell.effectiveValue).trim();
  }
  if (cell.userEnteredValue !== null && cell.userEnteredValue !== undefined) {
    return String(cell.userEnteredValue).trim();
  }
  return '';
}

function isBlankOrSheetError(text: string): boolean {
  if (text.length === 0) {
    return true;
  }
  return SHEET_ERROR_VALUES.has(text.toUpperCase());
}

function isIgnoredHeader(headerName: string, profile: MigrationProfile): boolean {
  const lower = headerName.trim().toLowerCase();
  if (profile.ignoredHeaderNames.includes(lower)) {
    return true;
  }
  return profile.ignoredHeaderPrefixes.some((prefix) => lower.startsWith(prefix));
}

function findSheetByNames(
  sheets: readonly LegacyGridSheet[],
  candidateNames: readonly string[]
): LegacyGridSheet | undefined {
  for (const candidateName of candidateNames) {
    const match = sheets.find(
      (s) => s.title.trim().toLowerCase() === candidateName.toLowerCase()
    );
    if (match) {
      return match;
    }
  }
  return undefined;
}

function findPrimarySheet(
  sheets: readonly LegacyGridSheet[],
  profile: MigrationProfile
): LegacyGridSheet {
  const match = findSheetByNames(sheets, profile.primaryTabNames);
  if (match) {
    return match;
  }
  if (sheets.length > 0) {
    return sheets[0]!;
  }
  throw new Error('Legacy spreadsheet contains no sheets.');
}

function detectHeaderRow(
  rows: readonly LegacyGridRow[],
  headerMappings: Readonly<Record<string, string>>,
  ignoredFilter?: MigrationProfile
): {
  headerRowIndex: number;
  mappedColumns: Array<{ columnIndex: number; headerName: string; fieldKey: string }>;
  mappedRecord: Record<string, string>;
  ignoredHeaders: string[];
  unmappedHeaders: string[];
} {
  let bestIdx = -1;
  let bestScore = -1;
  const maxScan = Math.min(rows.length, 10);

  for (let i = 0; i < maxScan; i++) {
    const row = rows[i]!;
    let score = 0;
    for (const cell of row.cells) {
      const text = getCellText(cell).toLowerCase();
      if (text && headerMappings[text]) {
        score++;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx < 0 || bestScore <= 0) {
    throw new Error('Could not locate header row with mapped columns in legacy sheet.');
  }

  const headerRow = rows[bestIdx]!;
  const mappedColumns: Array<{ columnIndex: number; headerName: string; fieldKey: string }> = [];
  const mappedRecord: Record<string, string> = {};
  const ignoredHeaders: string[] = [];
  const unmappedHeaders: string[] = [];

  for (const cell of headerRow.cells) {
    const headerName = getCellText(cell);
    if (!headerName) {
      continue;
    }
    if (ignoredFilter && isIgnoredHeader(headerName, ignoredFilter)) {
      ignoredHeaders.push(headerName);
      continue;
    }
    const fieldKey = headerMappings[headerName.toLowerCase()];
    if (fieldKey) {
      mappedColumns.push({ columnIndex: cell.columnIndex, headerName, fieldKey });
      mappedRecord[headerName] = fieldKey;
    } else {
      unmappedHeaders.push(headerName);
    }
  }

  return {
    headerRowIndex: bestIdx,
    mappedColumns,
    mappedRecord,
    ignoredHeaders,
    unmappedHeaders,
  };
}

interface ExtractedSheetData {
  skippedBlankOrErrorRows: number;
  rows: InspectedLegacyRow[];
  warnings: MigrationWarning[];
}

function extractSheetRows(
  sheet: LegacyGridSheet,
  headerRowIndex: number,
  mappedColumns: ReadonlyArray<{ columnIndex: number; headerName: string; fieldKey: string }>,
  linkFieldKey?: string
): ExtractedSheetData {
  const writableInputCols = linkFieldKey
    ? mappedColumns.filter((c) => c.fieldKey !== linkFieldKey)
    : [...mappedColumns];
  const linkCol = linkFieldKey ? mappedColumns.find((c) => c.fieldKey === linkFieldKey) : undefined;

  let skippedBlankOrErrorRows = 0;
  const rows: InspectedLegacyRow[] = [];
  const warnings: MigrationWarning[] = [];

  for (let i = headerRowIndex + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i]!;
    const cellByCol = new Map<number, LegacyGridCell>();
    for (const cell of row.cells) {
      cellByCol.set(cell.columnIndex, cell);
    }

    const hasWritableData = writableInputCols.some(
      (col) => !isBlankOrSheetError(getCellText(cellByCol.get(col.columnIndex)))
    );
    if (!hasWritableData) {
      skippedBlankOrErrorRows++;
      continue;
    }

    const fields: Record<string, string | null> = {};
    for (const col of writableInputCols) {
      const text = getCellText(cellByCol.get(col.columnIndex));
      fields[col.fieldKey] = text.length > 0 ? text : null;
    }

    const linkCell = linkCol ? cellByCol.get(linkCol.columnIndex) : undefined;
    const link = linkCell?.link ?? null;

    if (linkCell?.linkAnomaly) {
      warnings.push({
        code: 'link_anomaly',
        sheetName: sheet.title,
        rowNumber: row.rowNumber,
        message: `Link anomaly (${linkCell.linkAnomaly}) on row ${row.rowNumber} of "${sheet.title}".`,
        details: {
          linkAnomaly: linkCell.linkAnomaly,
          ...(linkCell.candidateLinks ? { candidateLinks: linkCell.candidateLinks } : {}),
        },
      });
    }

    rows.push({
      rowNumber: row.rowNumber,
      fields,
      link,
      ...(linkCell?.linkAnomaly !== undefined ? { linkAnomaly: linkCell.linkAnomaly } : {}),
      ...(linkCell?.candidateLinks !== undefined ? { candidateLinks: linkCell.candidateLinks } : {}),
    });
  }

  return { skippedBlankOrErrorRows, rows, warnings };
}

function inspectViewTabs(
  sheets: readonly LegacyGridSheet[],
  profile: MigrationProfile
): MigrationWarning[] {
  const warnings: MigrationWarning[] = [];
  const prefixLower = profile.viewTabPrefix.toLowerCase();

  for (const sheet of sheets) {
    if (!sheet.title.trim().toLowerCase().startsWith(prefixLower)) {
      continue;
    }
    // Skip row 1 (header row) and check subsequent non-blank rows for manual non-formula entries
    for (const row of sheet.rows) {
      if (row.rowNumber <= 1) {
        continue;
      }
      const nonBlankCells = row.cells.filter((cell) => !isBlankOrSheetError(getCellText(cell)));
      if (nonBlankCells.length === 0) {
        continue;
      }
      const hasFormula = nonBlankCells.some(
        (cell) => typeof cell.userEnteredFormula === 'string' && cell.userEnteredFormula.trim().startsWith('=')
      );
      if (!hasFormula) {
        warnings.push({
          code: 'manual_view_tab_row',
          sheetName: sheet.title,
          rowNumber: row.rowNumber,
          message: `Manual non-formula row ${row.rowNumber} detected in view tab "${sheet.title}".`,
          details: {
            values: nonBlankCells.map((c) => getCellText(c)),
          },
        });
      }
    }
  }

  return warnings;
}

function collectDeviations(
  rows: readonly InspectedLegacyRow[],
  target: TargetLogResolution
): {
  statuses: string[];
  actions: string[];
  warnings: MigrationWarning[];
  statusMappings: Record<string, string>;
  actionMappings: Record<string, string>;
} {
  const distinctStatuses = new Set<string>();
  const distinctActions = new Set<string>();

  for (const row of rows) {
    const status = row.fields.status?.trim();
    if (status) {
      distinctStatuses.add(status);
    }
    const action = row.fields.action?.trim();
    if (action) {
      distinctActions.add(action);
    }
  }

  const statusMappings: Record<string, string> = {};
  const actionMappings: Record<string, string> = {};
  const statusDeviations: string[] = [];
  const actionDeviations: string[] = [];
  const warnings: MigrationWarning[] = [];

  if (target.status === 'ready') {
    const templateStatuses = new Map<string, string>();
    for (const tuple of target.optionTables.statuses ?? []) {
      templateStatuses.set(tuple.key.trim().toLowerCase(), tuple.key);
    }
    const templateActions = new Map<string, string>();
    for (const tuple of target.optionTables.actions ?? []) {
      templateActions.set(tuple.key.trim().toLowerCase(), tuple.key);
      if (tuple.name) {
        templateActions.set(tuple.name.trim().toLowerCase(), tuple.key);
      }
    }

    for (const status of distinctStatuses) {
      const matched = templateStatuses.get(status.toLowerCase());
      if (matched) {
        statusMappings[status] = matched;
      } else {
        statusDeviations.push(status);
        statusMappings[status] = `TODO:${status}`;
        warnings.push({
          code: 'status_deviation',
          message: `Legacy Status "${status}" is not in target DocumentLog template _Config Statuses.`,
          details: { legacyValue: status },
        });
      }
    }

    for (const action of distinctActions) {
      const matched = templateActions.get(action.toLowerCase());
      if (matched) {
        actionMappings[action] = matched;
      } else {
        actionDeviations.push(action);
        actionMappings[action] = `TODO:${action}`;
        warnings.push({
          code: 'action_deviation',
          message: `Legacy Action "${action}" is not in target DocumentLog template _Config Actions.`,
          details: { legacyValue: action },
        });
      }
    }
  } else {
    for (const status of distinctStatuses) {
      statusMappings[status] = status;
    }
    for (const action of distinctActions) {
      actionMappings[action] = action;
    }
  }

  return {
    statuses: statusDeviations,
    actions: actionDeviations,
    warnings,
    statusMappings,
    actionMappings,
  };
}

const KEY_STOP_WORDS = new Set(['and', 'of', 'the', 'co', 'inc', 'llc', 'ltd']);

function proposeCleanOptionKey(rawValue: string, usedKeysLower: Set<string>): string {
  const words = rawValue
    .replace(/[^a-zA-Z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);

  let baseKey: string;
  if (words.length === 0) {
    baseKey = 'KEY';
  } else if (words.length === 1) {
    const word = words[0]!;
    baseKey = word.length <= 8 ? word.toUpperCase() : word.slice(0, 6).toUpperCase();
  } else {
    const significant = words.filter((w) => !KEY_STOP_WORDS.has(w.toLowerCase()));
    const sourceWords = significant.length > 0 ? significant : words;
    baseKey = sourceWords.map((w) => w[0]!.toUpperCase()).join('');
  }

  let candidate = baseKey;
  let suffix = 2;
  while (usedKeysLower.has(candidate.toLowerCase())) {
    candidate = `${baseKey}${suffix}`;
    suffix++;
  }
  usedKeysLower.add(candidate.toLowerCase());
  return candidate;
}

function collectOptionCandidates(
  rows: readonly InspectedLegacyRow[],
  optionSourceFieldMap: Readonly<Record<string, string>> | undefined,
  candidatesBySource: Map<string, Set<string>>
): void {
  if (!optionSourceFieldMap) {
    return;
  }
  for (const row of rows) {
    for (const [fieldKey, sourceKey] of Object.entries(optionSourceFieldMap)) {
      const val = row.fields[fieldKey]?.trim();
      if (!val) {
        continue;
      }
      let set = candidatesBySource.get(sourceKey);
      if (!set) {
        set = new Set<string>();
        candidatesBySource.set(sourceKey, set);
      }
      set.add(val);
    }
  }
}

function resolveOptionMappings(
  candidatesBySource: ReadonlyMap<string, ReadonlySet<string>>,
  target: TargetLogResolution,
  aliasDictionaries: Readonly<Record<string, Record<string, string[]>>>
): Record<string, Record<string, OptionCandidateMapping>> {
  const result: Record<string, Record<string, OptionCandidateMapping>> = {};

  for (const [sourceKey, candidates] of candidatesBySource.entries()) {
    const targetTuples = target.status === 'ready' ? (target.optionTables[sourceKey] ?? []) : [];
    const targetLookup = new Map<string, string>();
    const usedKeysLower = new Set<string>();

    for (const tuple of targetTuples) {
      usedKeysLower.add(tuple.key.trim().toLowerCase());
      targetLookup.set(tuple.key.trim().toLowerCase(), tuple.key);
      if (tuple.name) {
        targetLookup.set(tuple.name.trim().toLowerCase(), tuple.key);
      }
    }

    const aliasDict = aliasDictionaries[sourceKey] ?? {};
    const aliasLookup = new Map<string, string>();
    for (const [canonicalKey, aliases] of Object.entries(aliasDict)) {
      usedKeysLower.add(canonicalKey.trim().toLowerCase());
      aliasLookup.set(canonicalKey.trim().toLowerCase(), canonicalKey);
      for (const alias of aliases) {
        const trimmed = alias.trim().toLowerCase();
        if (trimmed && !aliasLookup.has(trimmed)) {
          aliasLookup.set(trimmed, canonicalKey);
        }
      }
    }

    const mappingsForSource: Record<string, OptionCandidateMapping> = {};
    for (const rawValue of [...candidates].sort()) {
      const normalized = rawValue.trim().toLowerCase();
      const targetMatch = targetLookup.get(normalized);
      if (targetMatch) {
        mappingsForSource[rawValue] = {
          rawValue,
          proposedKey: targetMatch,
          matchedBy: 'target_option',
        };
        continue;
      }

      const aliasMatch = aliasLookup.get(normalized);
      if (aliasMatch) {
        mappingsForSource[rawValue] = {
          rawValue,
          proposedKey: aliasMatch,
          matchedBy: 'alias_dictionary',
        };
        continue;
      }

      mappingsForSource[rawValue] = {
        rawValue,
        proposedKey: proposeCleanOptionKey(rawValue, usedKeysLower),
        matchedBy: 'proposed',
      };
    }

    result[sourceKey] = mappingsForSource;
  }

  return result;
}

interface SecondaryExtraction {
  source: SecondarySourceProfile;
  sheetName: string;
  rows: InspectedLegacyRow[];
}

function extractSecondarySources(
  sheets: readonly LegacyGridSheet[],
  profile: MigrationProfile
): SecondaryExtraction[] {
  const extractions: SecondaryExtraction[] = [];
  for (const source of profile.secondarySources ?? []) {
    const sheet = findSheetByNames(sheets, source.tabNames);
    if (!sheet) {
      continue;
    }
    const { headerRowIndex, mappedColumns } = detectHeaderRow(sheet.rows, source.headerMappings);
    const extracted = extractSheetRows(sheet, headerRowIndex, mappedColumns);
    extractions.push({
      source,
      sheetName: sheet.title,
      rows: extracted.rows,
    });
  }
  return extractions;
}

function normalizeComparableFieldValue(
  fieldKey: string,
  rawValue: string,
  profile: MigrationProfile,
  optionMappings: Readonly<Record<string, Record<string, OptionCandidateMapping>>>
): string {
  const sourceKey = profile.optionSourceFieldMap[fieldKey];
  if (sourceKey) {
    const mapped = optionMappings[sourceKey]?.[rawValue];
    if (mapped && mapped.matchedBy !== 'proposed') {
      return mapped.proposedKey.trim().toLowerCase();
    }
  }
  return rawValue.trim().toLowerCase();
}

function reconcileSecondarySources(
  primarySheetName: string,
  primaryRows: readonly InspectedLegacyRow[],
  secondaryExtractions: readonly SecondaryExtraction[],
  profile: MigrationProfile,
  optionMappings: Readonly<Record<string, Record<string, OptionCandidateMapping>>>
): MigrationWarning[] {
  const warnings: MigrationWarning[] = [];

  for (const extraction of secondaryExtractions) {
    const { source, sheetName, rows: secondaryRows } = extraction;
    const secondaryByJoin = new Map<string, InspectedLegacyRow[]>();

    for (const secRow of secondaryRows) {
      const joinVal = secRow.fields[source.joinFieldKey]?.trim().toLowerCase();
      if (!joinVal) {
        continue;
      }
      const list = secondaryByJoin.get(joinVal) ?? [];
      list.push(secRow);
      secondaryByJoin.set(joinVal, list);
    }

    for (const primaryRow of primaryRows) {
      const joinRaw = primaryRow.fields[source.joinFieldKey]?.trim();
      if (!joinRaw) {
        continue;
      }
      const matches = secondaryByJoin.get(joinRaw.toLowerCase());
      if (!matches || matches.length === 0) {
        continue;
      }

      for (const secRow of matches) {
        for (const fieldKey of source.reconcileFieldKeys) {
          const primaryVal = primaryRow.fields[fieldKey]?.trim();
          const secondaryVal = secRow.fields[fieldKey]?.trim();
          if (!primaryVal || !secondaryVal) {
            continue;
          }

          const normPrimary = normalizeComparableFieldValue(
            fieldKey,
            primaryVal,
            profile,
            optionMappings
          );
          const normSecondary = normalizeComparableFieldValue(
            fieldKey,
            secondaryVal,
            profile,
            optionMappings
          );
          if (normPrimary !== normSecondary) {
            warnings.push({
              code: 'secondary_source_conflict',
              sheetName: primarySheetName,
              rowNumber: primaryRow.rowNumber,
              message: `Disagreement between "${primarySheetName}" (row ${primaryRow.rowNumber}) and "${sheetName}" (row ${secRow.rowNumber}) for ${source.joinFieldKey} "${joinRaw}" on "${fieldKey}": "${primaryVal}" vs "${secondaryVal}".`,
              details: {
                joinFieldKey: source.joinFieldKey,
                joinValue: joinRaw,
                fieldKey,
                primaryValue: primaryVal,
                secondarySheetName: sheetName,
                secondaryRowNumber: secRow.rowNumber,
                secondaryValue: secondaryVal,
              },
            });
          }
        }
      }
    }
  }

  return warnings;
}

/**
 * Pure Hexagonal domain service orchestrating DocumentLog migration inspection.
 */
export class LogMigrationService implements LogMigrationPort {
  constructor(
    private readonly legacyReader: LegacyLogReaderPort,
    private readonly targetPort: DocumentLogTargetPort
  ) {}

  async inspect(request: InspectMigrationRequest): Promise<InspectMigrationResult> {
    const profile = getMigrationProfile(request.documentTypeKey);

    const [legacyGrid, target, aliasDictionaries] = await Promise.all([
      this.legacyReader.readSpreadsheetGrid({
        spreadsheetId: request.legacySpreadsheetId,
      }),
      this.targetPort.resolveSpaceAndLog({
        spaceNameOrId: request.spaceNameOrId,
        documentTypeKey: request.documentTypeKey,
        ...(request.selectedLogId !== undefined ? { selectedLogId: request.selectedLogId } : {}),
      }),
      this.targetPort.loadAliasDictionaries(profile.aliasSourceKeys),
    ]);

    const primarySheet = findPrimarySheet(legacyGrid.sheets, profile);
    const {
      headerRowIndex,
      mappedColumns,
      mappedRecord,
      ignoredHeaders,
      unmappedHeaders,
    } = detectHeaderRow(primarySheet.rows, profile.headerMappings, profile);

    const warnings: MigrationWarning[] = [];

    for (const header of unmappedHeaders) {
      warnings.push({
        code: 'unmapped_header',
        sheetName: primarySheet.title,
        message: `Unmapped legacy column header "${header}" in "${primarySheet.title}".`,
        details: { header },
      });
    }

    const primaryExtracted = extractSheetRows(
      primarySheet,
      headerRowIndex,
      mappedColumns,
      profile.linkFieldKey
    );
    const { skippedBlankOrErrorRows, rows } = primaryExtracted;
    warnings.push(...primaryExtracted.warnings);

    const secondaryExtractions = extractSecondarySources(legacyGrid.sheets, profile);

    const candidatesBySource = new Map<string, Set<string>>();
    collectOptionCandidates(rows, profile.optionSourceFieldMap, candidatesBySource);
    for (const extraction of secondaryExtractions) {
      collectOptionCandidates(
        extraction.rows,
        extraction.source.optionSourceFieldMap,
        candidatesBySource
      );
    }

    const optionMappings = resolveOptionMappings(candidatesBySource, target, aliasDictionaries);
    const contactCandidates = Object.keys(optionMappings.contacts ?? {}).sort();

    warnings.push(
      ...reconcileSecondarySources(
        primarySheet.title,
        rows,
        secondaryExtractions,
        profile,
        optionMappings
      )
    );

    warnings.push(...inspectViewTabs(legacyGrid.sheets, profile));

    if (target.status === 'ambiguous') {
      warnings.push({
        code: 'ambiguous_target_log',
        message: target.message,
        details: { candidates: target.candidates },
      });
    } else if (target.status !== 'ready') {
      warnings.push({
        code: 'target_log_unavailable',
        message: target.message,
        details: { status: target.status },
      });
    }

    const deviationResult = collectDeviations(rows, target);
    warnings.push(...deviationResult.warnings);

    const draftPlan: DraftMigrationPlan = {
      version: 1,
      documentTypeKey: request.documentTypeKey,
      legacySpreadsheetId: request.legacySpreadsheetId,
      legacyTabName: primarySheet.title,
      ...(target.status === 'ready' || target.status === 'ambiguous' || target.status === 'missing_log'
        ? { targetSpaceId: target.space.id }
        : {}),
      ...(target.status === 'ready' ? { targetSpreadsheetId: target.spreadsheetId } : {}),
      columnMappings: mappedRecord,
      statusMappings: deviationResult.statusMappings,
      actionMappings: deviationResult.actionMappings,
      contactCandidates,
      optionMappings,
      rowCount: rows.length,
    };

    return {
      documentTypeKey: request.documentTypeKey,
      legacySpreadsheetId: request.legacySpreadsheetId,
      primarySheetName: primarySheet.title,
      headers: {
        mapped: mappedRecord,
        ignored: ignoredHeaders,
        unmapped: unmappedHeaders,
      },
      skippedBlankOrErrorRows,
      rows,
      deviations: {
        statuses: deviationResult.statuses,
        actions: deviationResult.actions,
      },
      target,
      warnings,
      draftPlan,
    };
  }

  async plan(request: PlanMigrationRequest): Promise<PlanMigrationResult> {
    const { inspection, basePlan, refinements } = request;
    const isFullPlan = 'targetMode' in basePlan;

    const targetMode: TargetWriteMode =
      refinements?.targetMode ?? (isFullPlan ? basePlan.targetMode : 'fresh');

    const defaultConfigMode: ConfigWriteMode = targetMode === 'merge' ? 'additive' : 'replace';
    const configWriteMode: ConfigWriteMode =
      refinements?.configWriteMode ??
      (refinements?.targetMode !== undefined
        ? defaultConfigMode
        : isFullPlan
          ? basePlan.configWriteMode
          : defaultConfigMode);

    const presets = Array.from(
      new Set([
        ...(isFullPlan ? basePlan.presets : []),
        ...(refinements?.presets ?? []),
      ])
    );

    const statusMappings: Record<string, string> = { ...basePlan.statusMappings };
    const actionMappings: Record<string, string> = { ...basePlan.actionMappings };
    for (const presetName of presets) {
      const preset = getPresetDefinition(presetName);
      if (preset.statusMappings) {
        for (const [k, v] of Object.entries(preset.statusMappings)) {
          if (statusMappings[k] === undefined || statusMappings[k]?.startsWith('TODO:')) {
            statusMappings[k] = v;
          }
        }
      }
      if (preset.actionMappings) {
        for (const [k, v] of Object.entries(preset.actionMappings)) {
          if (actionMappings[k] === undefined || actionMappings[k]?.startsWith('TODO:')) {
            actionMappings[k] = v;
          }
        }
      }
    }
    if (refinements?.statusMappings) {
      Object.assign(statusMappings, refinements.statusMappings);
    }
    if (refinements?.actionMappings) {
      Object.assign(actionMappings, refinements.actionMappings);
    }

    const retainBaselineContacts =
      refinements?.retainBaselineContacts ??
      (isFullPlan ? basePlan.retainBaselineContacts : true);

    const removedBaselineContactKeys = Array.from(
      new Set([
        ...(isFullPlan ? basePlan.removedBaselineContactKeys : []),
        ...(refinements?.removedBaselineContactKeys ?? []),
      ])
    );

    const configOptions: Record<string, TargetOptionTuple[]> = isFullPlan
      ? structuredClone(basePlan.configOptions)
      : inspection.target.status === 'ready'
        ? structuredClone(inspection.target.optionTables)
        : {};
    if (refinements?.configOptions) {
      for (const [sourceKey, tuples] of Object.entries(refinements.configOptions)) {
        configOptions[sourceKey] = structuredClone(tuples);
      }
    }

    // Retain baseline INC in contacts on replace unless explicitly removed
    if (
      configWriteMode === 'replace' &&
      retainBaselineContacts &&
      !removedBaselineContactKeys.some((k) => k.trim().toUpperCase() === 'INC')
    ) {
      const existingContacts = configOptions.contacts ?? [];
      const hasInc = existingContacts.some((c) => c.key.trim().toUpperCase() === 'INC');
      if (!hasInc) {
        const targetInc =
          inspection.target.status === 'ready'
            ? inspection.target.optionTables.contacts?.find(
                (c) => c.key.trim().toUpperCase() === 'INC'
              )
            : undefined;
        const baselineInc: TargetOptionTuple = targetInc
          ? structuredClone(targetInc)
          : {
              key: 'INC',
              name: 'INC Architecture',
              properties: { key: 'INC', name: 'INC Architecture' },
            };
        configOptions.contacts = [baselineInc, ...existingContacts];
      }
    }

    const rowOverrides = {
      ...(isFullPlan ? structuredClone(basePlan.rowOverrides) : {}),
      ...(refinements?.rowOverrides ? structuredClone(refinements.rowOverrides) : {}),
    };

    const plan: MigrationPlan = {
      version: 1,
      documentTypeKey: basePlan.documentTypeKey,
      legacySpreadsheetId: basePlan.legacySpreadsheetId,
      legacyTabName: basePlan.legacyTabName,
      ...(refinements?.targetSpaceId !== undefined
        ? { targetSpaceId: refinements.targetSpaceId }
        : basePlan.targetSpaceId !== undefined
          ? { targetSpaceId: basePlan.targetSpaceId }
          : {}),
      ...(refinements?.targetSpreadsheetId !== undefined
        ? { targetSpreadsheetId: refinements.targetSpreadsheetId }
        : basePlan.targetSpreadsheetId !== undefined
          ? { targetSpreadsheetId: basePlan.targetSpreadsheetId }
          : {}),
      targetMode,
      configWriteMode,
      presets,
      columnMappings: { ...basePlan.columnMappings },
      statusMappings,
      actionMappings,
      valueRules: [
        ...(isFullPlan ? basePlan.valueRules : []),
        ...(refinements?.valueRules ?? []),
      ],
      excludedRowNumbers: Array.from(
        new Set([
          ...(isFullPlan ? basePlan.excludedRowNumbers : []),
          ...(refinements?.excludedRowNumbers ?? []),
        ])
      ).sort((a, b) => a - b),
      exclusionRules: [
        ...(isFullPlan ? basePlan.exclusionRules : []),
        ...(refinements?.exclusionRules ?? []),
      ],
      rowOverrides,
      approvedPartialRows: [
        ...(isFullPlan ? basePlan.approvedPartialRows : []),
        ...(refinements?.approvedPartialRows ?? []),
      ],
      contactCandidates: [...basePlan.contactCandidates],
      configOptions,
      retainBaselineContacts,
      removedBaselineContactKeys,
      rowCount: inspection.rows.length,
    };

    const transformed = transformInspectedRows(inspection.rows, plan);
    const planDigest = computeCanonicalDigest(plan);

    return {
      plan,
      planDigest,
      appliedPresets: presets,
      excludedRowCount: transformed.excludedRowNumbers.length,
      includedRowCount: transformed.includedRows.length,
    };
  }

  async dryRun(request: DryRunMigrationRequest): Promise<DryRunMigrationResult> {
    const { plan, inspection } = request;
    const planDigest = computeCanonicalDigest(plan);
    const tier1Errors: Tier1ValidationError[] = [];

    const schema = this.targetPort.loadDocumentTypeSchema
      ? await this.targetPort.loadDocumentTypeSchema(plan.documentTypeKey)
      : undefined;

    if (!schema) {
      tier1Errors.push({
        code: 'missing_document_type_schema',
        message: `DocumentTypeDefinition schema for "${plan.documentTypeKey}" could not be loaded.`,
      });
      const manifest: ExpectedWarningManifest = {
        version: 1,
        dryRunStatus: 'blocked',
        documentTypeKey: plan.documentTypeKey,
        planDigest,
        targetSpreadsheetId: plan.targetSpreadsheetId ?? null,
        targetMode: plan.targetMode,
        configWriteMode: plan.configWriteMode,
        expectedReadStatus: 'ready',
        expectedWarnings: [],
      };
      const diff = computeTargetDiff({
        plan,
        evaluatedRows: [],
        existingEntries: [],
        target: inspection.target,
      });
      return {
        status: 'blocked',
        planDigest,
        tier1Errors,
        tier2BlockingErrors: [],
        manifest,
        diff,
        reportMarkdown: formatDryRunReportMarkdown({
          status: 'blocked',
          plan,
          manifest,
          tier1Errors,
          tier2BlockingErrors: [],
          diff,
          excludedRowCount: 0,
        }),
      };
    }

    const spaceQuery =
      request.spaceNameOrId ??
      plan.targetSpaceId ??
      (inspection.target.status !== 'missing_space' && inspection.target.status !== 'error'
        ? inspection.target.space.id
        : undefined);
    const selectedLogId = request.selectedLogId ?? plan.targetSpreadsheetId;

    const target: TargetLogResolution = spaceQuery
      ? await this.targetPort.resolveSpaceAndLog({
          spaceNameOrId: spaceQuery,
          documentTypeKey: plan.documentTypeKey,
          ...(selectedLogId !== undefined ? { selectedLogId } : {}),
        })
      : inspection.target;

    if (target.status === 'ambiguous') {
      tier1Errors.push({
        code: 'ambiguous_target_log',
        message: target.message,
      });
    } else if (
      target.status !== 'ready' &&
      !(plan.targetMode === 'create' && target.status === 'missing_log')
    ) {
      tier1Errors.push({
        code: 'target_log_unavailable',
        message: target.message,
      });
    }

    let existingEntries: TargetLogEntrySummary[] = [];
    if (
      target.status === 'ready' &&
      (plan.targetMode === 'merge' || plan.targetMode === 'replace-tab') &&
      this.targetPort.readTargetLogEntries
    ) {
      existingEntries = await this.targetPort.readTargetLogEntries({
        documentTypeKey: plan.documentTypeKey,
        space: target.space,
        selectedLogId: target.spreadsheetId,
      });
    }

    const transformed = transformInspectedRows(inspection.rows, plan);
    const effectiveOptions = buildEffectiveOptionTables(plan, target);
    const orphanedOptionErrors = findOrphanedOptionReferences({
      plan,
      schema,
      existingEntries,
      effectiveOptions,
    });
    tier1Errors.push(...orphanedOptionErrors);

    const validation = validateRowsTwoTier({
      includedRows: transformed.includedRows,
      plan,
      schema,
      effectiveOptions,
    });

    tier1Errors.push(...validation.tier1Errors);

    const targetSpreadsheetId =
      plan.targetMode === 'create'
        ? null
        : target.status === 'ready'
          ? target.spreadsheetId
          : (plan.targetSpreadsheetId ?? null);

    const status =
      tier1Errors.length === 0 && validation.tier2BlockingErrors.length === 0
        ? 'passed'
        : 'blocked';

    const manifest: ExpectedWarningManifest = {
      version: 1,
      dryRunStatus: status,
      documentTypeKey: plan.documentTypeKey,
      planDigest,
      targetSpreadsheetId,
      targetMode: plan.targetMode,
      configWriteMode: plan.configWriteMode,
      expectedReadStatus: validation.expectedWarnings.length > 0 ? 'partial_hydration' : 'ready',
      expectedWarnings: validation.expectedWarnings,
    };

    const diff = computeTargetDiff({
      plan,
      evaluatedRows: validation.evaluatedRows,
      existingEntries,
      target,
    });

    const reportMarkdown = formatDryRunReportMarkdown({
      status,
      plan,
      manifest,
      tier1Errors,
      tier2BlockingErrors: validation.tier2BlockingErrors,
      diff,
      excludedRowCount: transformed.excludedRowNumbers.length,
    });

    return {
      status,
      planDigest,
      tier1Errors,
      tier2BlockingErrors: validation.tier2BlockingErrors,
      manifest,
      diff,
      reportMarkdown,
    };
  }

  async apply(request: ApplyMigrationRequest): Promise<ApplyMigrationResult> {
    const { plan, inspection, expectedWarningManifest } = request;
    const planDigest = computeCanonicalDigest(plan);

    const effectiveDryRunStatus = request.dryRunStatus ?? expectedWarningManifest.dryRunStatus;
    if (effectiveDryRunStatus !== 'passed') {
      throw new Error(
        `Cannot apply migration: dry-run status is "${effectiveDryRunStatus ?? 'unknown'}" (blocked or unverified). Re-run dry-run until status is "passed".`
      );
    }

    if (expectedWarningManifest.planDigest !== planDigest) {
      throw new Error(
        `Stale dry-run manifest: planDigest mismatch (expected "${expectedWarningManifest.planDigest}", current "${planDigest}"). Re-run dry-run.`
      );
    }

    if (expectedWarningManifest.targetMode !== plan.targetMode) {
      throw new Error(
        `Stale dry-run manifest: targetMode mismatch (manifest "${expectedWarningManifest.targetMode}", plan "${plan.targetMode}"). Re-run dry-run.`
      );
    }

    if (request.targetMode !== undefined && request.targetMode !== expectedWarningManifest.targetMode) {
      throw new Error(
        `Stale dry-run manifest: targetMode mismatch (requested "${request.targetMode}", manifest "${expectedWarningManifest.targetMode}"). Re-run dry-run.`
      );
    }

    const explicitLogId = request.selectedLogId ?? plan.targetSpreadsheetId;
    if (plan.targetMode === 'create') {
      if (expectedWarningManifest.targetSpreadsheetId !== null) {
        throw new Error(
          `Stale dry-run manifest: targetSpreadsheetId mismatch for "create" mode (manifest "${expectedWarningManifest.targetSpreadsheetId}", expected null). Re-run dry-run.`
        );
      }
    } else if (
      explicitLogId !== undefined &&
      expectedWarningManifest.targetSpreadsheetId !== explicitLogId
    ) {
      throw new Error(
        `Stale dry-run manifest: targetSpreadsheetId mismatch (manifest "${expectedWarningManifest.targetSpreadsheetId ?? 'null'}", target "${explicitLogId}"). Re-run dry-run.`
      );
    }

    const spaceQuery =
      request.spaceNameOrId ??
      plan.targetSpaceId ??
      (inspection.target.status !== 'missing_space' && inspection.target.status !== 'error'
        ? inspection.target.space.id
        : undefined);

    if (!spaceQuery) {
      throw new Error('Cannot apply migration: target DocumentSpace is not specified.');
    }

    const target = await this.targetPort.resolveSpaceAndLog({
      spaceNameOrId: spaceQuery,
      documentTypeKey: plan.documentTypeKey,
      ...(explicitLogId !== undefined ? { selectedLogId: explicitLogId } : {}),
    });

    if (target.status === 'ambiguous') {
      throw new Error(
        `Ambiguous target DocumentLogs in space "${target.space.name}". Pass explicit --log-id; copyLog will not be called.`
      );
    }

    let targetSpace: TargetSpaceSummary;
    let targetSpreadsheetId: string;
    let createdNewLog = false;

    if (target.status === 'missing_log') {
      if (plan.targetMode !== 'create') {
        throw new Error(
          `No target DocumentLog found in "${target.space.name}" (expected in "${target.expectedFolderPath}"). Use targetMode "create" to provision from template.`
        );
      }
      if (!this.targetPort.provisionFreshLog) {
        throw new Error('DocumentLogTargetPort.provisionFreshLog is not available.');
      }
      const provisioned = await this.targetPort.provisionFreshLog({ space: target.space });
      const { space: resolvedSpace } = target;
      const { spreadsheetId: provisionedId, created: provisionedCreated } = provisioned;
      targetSpace = resolvedSpace;
      targetSpreadsheetId = provisionedId;
      createdNewLog = provisionedCreated;
    } else if (target.status === 'ready') {
      if (
        expectedWarningManifest.targetSpreadsheetId !== null &&
        expectedWarningManifest.targetSpreadsheetId !== target.spreadsheetId
      ) {
        throw new Error(
          `Stale dry-run manifest: targetSpreadsheetId mismatch (manifest "${expectedWarningManifest.targetSpreadsheetId}", resolved "${target.spreadsheetId}"). Re-run dry-run.`
        );
      }
      const { space: resolvedSpace, spreadsheetId: resolvedId } = target;
      targetSpace = resolvedSpace;
      targetSpreadsheetId = resolvedId;
    } else {
      throw new Error(target.message);
    }

    if (!this.targetPort.writeLogBatch) {
      throw new Error('DocumentLogTargetPort.writeLogBatch is not available.');
    }

    if (
      plan.targetMode === 'merge' &&
      plan.configWriteMode === 'replace' &&
      target.status === 'ready' &&
      this.targetPort.readTargetLogEntries &&
      this.targetPort.loadDocumentTypeSchema
    ) {
      const schema = await this.targetPort.loadDocumentTypeSchema(plan.documentTypeKey);
      if (schema) {
        const existingEntries = await this.targetPort.readTargetLogEntries({
          documentTypeKey: plan.documentTypeKey,
          space: targetSpace,
          selectedLogId: targetSpreadsheetId,
        });
        const effectiveOptions = buildEffectiveOptionTables(plan, target);
        const orphanedErrors = findOrphanedOptionReferences({
          plan,
          schema,
          existingEntries,
          effectiveOptions,
        });
        if (orphanedErrors.length > 0) {
          throw new Error(orphanedErrors[0]!.message);
        }
      }
    }

    const optionWrites = Object.entries(plan.configOptions).map(([sourceKey, items]) => ({
      sourceKey,
      mode: plan.configWriteMode,
      items: structuredClone(items),
    }));

    const transformed = transformInspectedRows(inspection.rows, plan);
    const items = transformed.includedRows.map((row) => {
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row.fields)) {
        if (v !== null) {
          data[k] = v;
        }
      }
      return {
        document: {
          type: plan.documentTypeKey,
          space: targetSpace,
          data,
        },
        ...(row.link !== null ? { fileUri: row.link } : {}),
      };
    });

    const writeMode: 'fresh' | 'replace-tab' | 'merge' =
      plan.targetMode === 'create' ? 'fresh' : plan.targetMode;
    const allowNonEmpty = writeMode === 'replace-tab' || writeMode === 'merge';

    const writeResult = await this.targetPort.writeLogBatch({
      documentTypeKey: plan.documentTypeKey,
      space: targetSpace,
      selectedLogId: targetSpreadsheetId,
      items,
      writeMode,
      allowNonEmpty,
      ...(optionWrites.length > 0 ? { optionWrites } : {}),
    });

    const verification = await this.verifyWithResolvedTarget({
      documentTypeKey: plan.documentTypeKey,
      space: targetSpace,
      spreadsheetId: targetSpreadsheetId,
      expectedWarningManifest: {
        ...expectedWarningManifest,
        targetSpreadsheetId,
      },
      expectedRowCount: writeResult.writtenRows,
    });

    return {
      status: verification.status === 'passed' ? 'applied' : 'failed_verification',
      planDigest,
      spreadsheetId: writeResult.spreadsheetId,
      sheetName: writeResult.sheetName,
      createdNewLog,
      writtenRows: writeResult.writtenRows,
      ...(writeResult.skippedRows !== undefined ? { skippedRows: writeResult.skippedRows } : {}),
      ...(writeResult.skippedIdentityIds !== undefined
        ? { skippedIdentityIds: writeResult.skippedIdentityIds }
        : {}),
      groupCount: writeResult.groupCount,
      verification,
    };
  }

  async verify(request: VerifyMigrationRequest): Promise<VerifyMigrationResult> {
    const { spaceNameOrId: spaceQuery } = request;
    if (!spaceQuery) {
      throw new Error('Cannot verify migration: target DocumentSpace is not specified.');
    }

    const selectedLogId =
      request.selectedLogId ?? request.expectedWarningManifest.targetSpreadsheetId ?? undefined;
    const target = await this.targetPort.resolveSpaceAndLog({
      spaceNameOrId: spaceQuery,
      documentTypeKey: request.documentTypeKey,
      ...(selectedLogId !== undefined ? { selectedLogId } : {}),
    });

    if (target.status === 'ambiguous') {
      throw new Error(
        `Ambiguous target DocumentLogs in space "${target.space.name}". Pass explicit --log-id.`
      );
    }
    if (target.status !== 'ready') {
      throw new Error(target.message);
    }

    return await this.verifyWithResolvedTarget({
      documentTypeKey: request.documentTypeKey,
      space: target.space,
      spreadsheetId: target.spreadsheetId,
      expectedWarningManifest: request.expectedWarningManifest,
      ...(request.expectedRowCount !== undefined ? { expectedRowCount: request.expectedRowCount } : {}),
    });
  }

  private async verifyWithResolvedTarget(params: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    spreadsheetId: string;
    expectedWarningManifest: ExpectedWarningManifest;
    expectedRowCount?: number | undefined;
  }): Promise<VerifyMigrationResult> {
    if (!this.targetPort.verifyLiveHydration) {
      throw new Error('DocumentLogTargetPort.verifyLiveHydration is not available.');
    }

    const live = await this.targetPort.verifyLiveHydration({
      documentTypeKey: params.documentTypeKey,
      space: params.space,
      selectedLogId: params.spreadsheetId,
    });

    const unmatchedExpected: ExpectedPartialHydrationWarning[] = [
      ...params.expectedWarningManifest.expectedWarnings,
    ];
    const unexpectedWarnings: RowHydrationWarningSummary[] = [];

    for (const actual of live.warnings) {
      const actualField = actual.field ?? '';
      const matchIdx = unmatchedExpected.findIndex(
        (exp) =>
          (exp.field === actualField || actualField === '') &&
          exp.message === actual.message
      );
      if (matchIdx !== -1) {
        unmatchedExpected.splice(matchIdx, 1);
      } else {
        unexpectedWarnings.push(actual);
      }
    }

    const rowCountMismatch =
      params.expectedRowCount !== undefined && live.entriesCount < params.expectedRowCount;
    const passed =
      live.optionTableErrors.length === 0 &&
      unexpectedWarnings.length === 0 &&
      !rowCountMismatch;

    const readStatus = live.warnings.length > 0 ? 'partial_hydration' : 'ready';
    const summaryParts: string[] = [
      `Verified ${live.entriesCount} hydrated row(s) on "${live.sheetName}" (${live.spreadsheetId}).`,
    ];
    if (unexpectedWarnings.length > 0) {
      summaryParts.push(`${unexpectedWarnings.length} unexpected hydration warning(s).`);
    }
    if (live.optionTableErrors.length > 0) {
      summaryParts.push(`${live.optionTableErrors.length} _Config option table error(s).`);
    }
    if (rowCountMismatch) {
      summaryParts.push(
        `Expected at least ${params.expectedRowCount} row(s), read ${live.entriesCount}.`
      );
    }

    return {
      status: passed ? 'passed' : 'failed',
      spreadsheetId: live.spreadsheetId,
      sheetName: live.sheetName,
      readStatus,
      entryCount: live.entriesCount,
      actualWarnings: live.warnings,
      unexpectedWarnings,
      missingExpectedWarnings: unmatchedExpected,
      optionTableErrors: live.optionTableErrors,
      summaryMessage: summaryParts.join(' '),
    };
  }
}
