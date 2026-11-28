import type {
  DocumentLogTargetPort,
  DraftMigrationPlan,
  InspectedLegacyRow,
  InspectMigrationRequest,
  InspectMigrationResult,
  LegacyGridCell,
  LegacyGridRow,
  LegacyGridSheet,
  LegacyLogReaderPort,
  LogMigrationPort,
  MigrationWarning,
  TargetLogResolution,
} from './ports';
import { getMigrationProfile, type MigrationProfile } from './profiles/submittal-arch';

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

function findPrimarySheet(
  sheets: readonly LegacyGridSheet[],
  profile: MigrationProfile
): LegacyGridSheet {
  for (const candidateName of profile.primaryTabNames) {
    const match = sheets.find(
      (s) => s.title.trim().toLowerCase() === candidateName.toLowerCase()
    );
    if (match) {
      return match;
    }
  }
  if (sheets.length > 0) {
    return sheets[0]!;
  }
  throw new Error('Legacy spreadsheet contains no sheets.');
}

function detectHeaderRow(
  rows: readonly LegacyGridRow[],
  profile: MigrationProfile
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
      if (text && profile.headerMappings[text]) {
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
    if (isIgnoredHeader(headerName, profile)) {
      ignoredHeaders.push(headerName);
      continue;
    }
    const fieldKey = profile.headerMappings[headerName.toLowerCase()];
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

    const [legacyGrid, target] = await Promise.all([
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
    } = detectHeaderRow(primarySheet.rows, profile);

    const warnings: MigrationWarning[] = [];

    for (const header of unmappedHeaders) {
      warnings.push({
        code: 'unmapped_header',
        sheetName: primarySheet.title,
        message: `Unmapped legacy column header "${header}" in "${primarySheet.title}".`,
        details: { header },
      });
    }

    const writableInputCols = mappedColumns.filter((c) => c.fieldKey !== profile.linkFieldKey);
    const linkCol = mappedColumns.find((c) => c.fieldKey === profile.linkFieldKey);

    let skippedBlankOrErrorRows = 0;
    const rows: InspectedLegacyRow[] = [];
    const contactSet = new Set<string>();

    for (let i = headerRowIndex + 1; i < primarySheet.rows.length; i++) {
      const row = primarySheet.rows[i]!;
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
      if (fields.contact) {
        contactSet.add(fields.contact);
      }

      const linkCell = linkCol ? cellByCol.get(linkCol.columnIndex) : undefined;
      const link = linkCell?.link ?? null;

      if (linkCell?.linkAnomaly) {
        warnings.push({
          code: 'link_anomaly',
          sheetName: primarySheet.title,
          rowNumber: row.rowNumber,
          message: `Link anomaly (${linkCell.linkAnomaly}) on row ${row.rowNumber} of "${primarySheet.title}".`,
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
      contactCandidates: [...contactSet].sort(),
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
}
