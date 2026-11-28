import type {
  DocumentFieldSchemaSnapshot,
  DocumentTypeSchemaSnapshot,
  DryRunTargetDiff,
  ExpectedPartialHydrationWarning,
  ExpectedWarningManifest,
  MigrationPlan,
  TargetLogEntrySummary,
  TargetLogResolution,
  TargetOptionTuple,
  Tier1ValidationError,
  Tier2BlockingError,
} from './ports';
import type { TransformedMigrationRow } from './plan-transforms';

const MUSTACHE_TOKEN_REGEX = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

function extractTemplateTokenPaths(template: string): string[][] {
  const paths: string[][] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  const regex = new RegExp(MUSTACHE_TOKEN_REGEX.source, 'g');
  while ((match = regex.exec(template)) !== null) {
    const rawPath = match[1]?.trim();
    if (rawPath && !seen.has(rawPath)) {
      seen.add(rawPath);
      paths.push(rawPath.split('.'));
    }
  }
  return paths;
}

function findOptionTuple(
  field: DocumentFieldSchemaSnapshot | undefined,
  rawValue: string,
  optionTables: Readonly<Record<string, readonly TargetOptionTuple[]>>
): TargetOptionTuple | undefined {
  const sourceKey = field?.options?.source;
  if (!sourceKey) {
    return undefined;
  }
  const tuples = optionTables[sourceKey] ?? [];
  const normalized = rawValue.trim().toLowerCase();
  return tuples.find(
    (t) =>
      t.key.trim().toLowerCase() === normalized ||
      (t.name !== undefined && t.name.trim().toLowerCase() === normalized)
  );
}

function evaluateIdentityTemplate(params: {
  template: string;
  fields: Readonly<Record<string, string | null>>;
  schema: DocumentTypeSchemaSnapshot;
  optionTables: Readonly<Record<string, readonly TargetOptionTuple[]>>;
}): string {
  const { template, fields, schema, optionTables } = params;
  const fieldMap = new Map(schema.fields.map((f) => [f.key, f]));

  return template.replace(MUSTACHE_TOKEN_REGEX, (_full, rawPath: string) => {
    const parts = rawPath.trim().split('.');
    const fieldKey = parts[0] ?? '';
    const prop = parts[1];
    const rawValue = fields[fieldKey];
    if (rawValue === null || rawValue === undefined || rawValue.trim().length === 0) {
      return '';
    }
    const trimmed = rawValue.trim();
    if (!prop) {
      return trimmed;
    }
    const tuple = findOptionTuple(fieldMap.get(fieldKey), trimmed, optionTables);
    if (!tuple) {
      return prop === 'key' ? trimmed : '';
    }
    if (prop === 'key') {
      return tuple.key;
    }
    if (prop === 'name') {
      return tuple.name ?? tuple.key;
    }
    return tuple.properties[prop] ?? '';
  });
}

export function buildEffectiveOptionTables(
  plan: MigrationPlan,
  target: TargetLogResolution | undefined
): Record<string, TargetOptionTuple[]> {
  const existingTables = target?.status === 'ready' ? target.optionTables : {};
  const allKeys = new Set([
    ...Object.keys(existingTables),
    ...Object.keys(plan.configOptions),
  ]);

  const effective: Record<string, TargetOptionTuple[]> = {};
  for (const key of allKeys) {
    const base = plan.configWriteMode === 'additive' ? (existingTables[key] ?? []) : [];
    const planned = plan.configOptions[key] ?? [];
    const byKey = new Map<string, TargetOptionTuple>();
    for (const tuple of base) {
      byKey.set(tuple.key.trim().toLowerCase(), tuple);
    }
    for (const tuple of planned) {
      const norm = tuple.key.trim().toLowerCase();
      if (plan.configWriteMode === 'replace' || !byKey.has(norm)) {
        byKey.set(norm, tuple);
      }
    }
    effective[key] = Array.from(byKey.values());
  }
  return effective;
}

/**
 * Pre-flight guard: blocks `_Config` `replace` on `merge` when any retained target row
 * references an option key that would be removed from the effective option table.
 */
export function findOrphanedOptionReferences(params: {
  plan: MigrationPlan;
  schema: DocumentTypeSchemaSnapshot;
  existingEntries: readonly TargetLogEntrySummary[];
  effectiveOptions: Readonly<Record<string, readonly TargetOptionTuple[]>>;
}): Tier1ValidationError[] {
  const { plan, schema, existingEntries, effectiveOptions } = params;
  if (plan.targetMode !== 'merge' || plan.configWriteMode !== 'replace') {
    return [];
  }

  const errors: Tier1ValidationError[] = [];
  const optionKeySets = new Map<string, Set<string>>();
  for (const [sourceKey, tuples] of Object.entries(effectiveOptions)) {
    optionKeySets.set(
      sourceKey,
      new Set(tuples.map((t) => t.key.trim().toLowerCase()).filter((k) => k.length > 0))
    );
  }

  for (const field of schema.fields) {
    if (!field.options) {
      continue;
    }
    const sourceKey = field.options.source;
    const validKeys = optionKeySets.get(sourceKey) ?? new Set<string>();
    const keyProp = field.options.key ?? 'key';

    for (const entry of existingEntries) {
      const rawVal = entry.data?.[field.key];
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
      if (refKey.length === 0) {
        continue;
      }
      if (!validKeys.has(refKey.toLowerCase())) {
        errors.push({
          code: 'orphaned_option_reference',
          rowNumber: entry.rowNumber,
          field: field.key,
          message: `Cannot replace "${sourceKey}" on merge: retained target row ${entry.rowNumber} references "${refKey}" in field "${field.key}", which would be orphaned.`,
        });
      }
    }
  }

  return errors;
}

export function validateRowsTwoTier(params: {
  includedRows: readonly TransformedMigrationRow[];
  plan: MigrationPlan;
  schema: DocumentTypeSchemaSnapshot;
  effectiveOptions: Readonly<Record<string, readonly TargetOptionTuple[]>>;
}): {
  tier1Errors: Tier1ValidationError[];
  tier2BlockingErrors: Tier2BlockingError[];
  expectedWarnings: ExpectedPartialHydrationWarning[];
  evaluatedRows: Array<{
    rowNumber: number;
    idGroup: string;
    identityId: string;
  }>;
} {
  const { includedRows, plan, schema, effectiveOptions } = params;
  const tier1Errors: Tier1ValidationError[] = [];
  const tier2BlockingErrors: Tier2BlockingError[] = [];
  const expectedWarnings: ExpectedPartialHydrationWarning[] = [];
  const evaluatedRows: Array<{ rowNumber: number; idGroup: string; identityId: string }> = [];

  const groupByTemplate = schema.identity[schema.grouping.groupBy];
  if (!groupByTemplate || groupByTemplate.trim().length === 0) {
    tier1Errors.push({
      code: 'invalid_plan_invariant',
      message: `grouping.groupBy "${schema.grouping.groupBy}" is missing from DocumentSchema identity.`,
    });
    return { tier1Errors, tier2BlockingErrors, expectedWarnings, evaluatedRows };
  }

  const groupByTokenPaths = extractTemplateTokenPaths(groupByTemplate);
  const idTemplate = schema.identity.id ?? '';
  const approvedSet = new Set(plan.approvedPartialRows.map((a) => a.rowNumber));
  const compiledPatterns = new Map<string, RegExp>();
  for (const field of schema.fields) {
    if (field.pattern) {
      compiledPatterns.set(field.key, new RegExp(field.pattern));
    }
  }

  for (const row of includedRows) {
    // Tier 1: check unresolved TODO mappings used by this row
    if (typeof row.fields.status === 'string' && row.fields.status.startsWith('TODO:')) {
      tier1Errors.push({
        code: 'unresolved_mapping',
        rowNumber: row.rowNumber,
        field: 'status',
        message: `Row ${row.rowNumber} has unresolved status mapping "${row.fields.status}".`,
      });
    }
    if (typeof row.fields.action === 'string' && row.fields.action.startsWith('TODO:')) {
      tier1Errors.push({
        code: 'unresolved_mapping',
        rowNumber: row.rowNumber,
        field: 'action',
        message: `Row ${row.rowNumber} has unresolved action mapping "${row.fields.action}".`,
      });
    }

    // Tier 1: every token referenced by grouping.groupBy (idGroup) must be non-blank
    let hasBlankGroupToken = false;
    for (const parts of groupByTokenPaths) {
      const fieldKey = parts[0] ?? '';
      const val = row.fields[fieldKey];
      if (val === null || val === undefined || val.trim().length === 0) {
        hasBlankGroupToken = true;
        tier1Errors.push({
          code: 'blank_id_group_token',
          rowNumber: row.rowNumber,
          field: fieldKey,
          message: `Row ${row.rowNumber} is missing required grouping.groupBy (${schema.grouping.groupBy}) token "${fieldKey}".`,
        });
      }
    }
    if (hasBlankGroupToken) {
      continue;
    }

    const idGroup = evaluateIdentityTemplate({
      template: groupByTemplate,
      fields: row.fields,
      schema,
      optionTables: effectiveOptions,
    });
    const identityId = idTemplate
      ? evaluateIdentityTemplate({
          template: idTemplate,
          fields: row.fields,
          schema,
          optionTables: effectiveOptions,
        })
      : '';

    evaluatedRows.push({ rowNumber: row.rowNumber, idGroup, identityId });

    // Tier 2: DocumentSchema compliance
    const rowViolations: Array<{ field: string; message: string }> = [];
    for (const field of schema.fields) {
      const fieldLabel = field.name ?? field.key;
      const rawVal = row.fields[field.key];
      const strVal = typeof rawVal === 'string' ? rawVal.trim() : '';

      if (strVal.length === 0) {
        if (field.required) {
          rowViolations.push({
            field: field.key,
            message: `Field "${field.key}" (${fieldLabel}) is required.`,
          });
        }
        continue;
      }

      const reasons: string[] = [];
      const sourceKey = field.options?.source;
      const isRestrictedLookup = Boolean(
        field.options &&
          sourceKey !== undefined &&
          !field.options.allowUserInput &&
          effectiveOptions[sourceKey] !== undefined
      );

      if (isRestrictedLookup && sourceKey !== undefined) {
        const matched = findOptionTuple(field, strVal, effectiveOptions);
        if (!matched) {
          reasons.push(`value "${strVal}" is not a valid option in "${sourceKey}"`);
        }
      } else {
        if (field.minLength !== undefined && strVal.length < field.minLength) {
          reasons.push(`must have length >= ${field.minLength}`);
        }
        const regex = compiledPatterns.get(field.key);
        if (regex && !regex.test(strVal)) {
          reasons.push(`does not match pattern "${field.pattern}"`);
        }
      }

      if (reasons.length > 0) {
        rowViolations.push({
          field: field.key,
          message: `Field "${field.key}" (${fieldLabel}): ${reasons.join('; ')}.`,
        });
      }
    }

    if (rowViolations.length > 0) {
      if (approvedSet.has(row.rowNumber)) {
        for (const v of rowViolations) {
          expectedWarnings.push({
            rowNumber: row.rowNumber,
            idGroup,
            identityId,
            field: v.field,
            message: v.message,
          });
        }
      } else {
        tier2BlockingErrors.push({
          code: 'unapproved_partial_row',
          rowNumber: row.rowNumber,
          idGroup,
          violations: rowViolations,
          message: `Row ${row.rowNumber} (${idGroup}) failed DocumentSchema validation and is not in approvedPartialRows.`,
        });
      }
    }
  }

  expectedWarnings.sort(
    (a, b) =>
      a.idGroup.localeCompare(b.idGroup) ||
      a.identityId.localeCompare(b.identityId) ||
      a.rowNumber - b.rowNumber ||
      a.field.localeCompare(b.field)
  );

  return {
    tier1Errors,
    tier2BlockingErrors,
    expectedWarnings,
    evaluatedRows,
  };
}

export function computeTargetDiff(params: {
  plan: MigrationPlan;
  evaluatedRows: ReadonlyArray<{ rowNumber: number; idGroup: string; identityId: string }>;
  existingEntries: readonly TargetLogEntrySummary[];
  target: TargetLogResolution | undefined;
}): DryRunTargetDiff {
  const { plan, evaluatedRows, existingEntries, target } = params;
  const existingIds = new Set(
    existingEntries
      .map((e) => e.identityId?.trim())
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  );

  const collisions: DryRunTargetDiff['collisions'] = [];
  let toAddCount = evaluatedRows.length;
  let toRemoveCount = 0;

  if (plan.targetMode === 'replace-tab') {
    toRemoveCount = existingEntries.length;
  } else if (plan.targetMode === 'merge') {
    toAddCount = 0;
    for (const row of evaluatedRows) {
      if (row.identityId && existingIds.has(row.identityId)) {
        collisions.push({
          rowNumber: row.rowNumber,
          idGroup: row.idGroup,
          identityId: row.identityId,
          reason: 'duplicate_identity_id',
        });
      } else {
        toAddCount++;
      }
    }
  }

  const existingTables = target?.status === 'ready' ? target.optionTables : {};
  const allOptionKeys = new Set([
    ...Object.keys(existingTables),
    ...Object.keys(plan.configOptions),
  ]);
  const configDiff: DryRunTargetDiff['configDiff'] = {};
  for (const key of allOptionKeys) {
    const existing = existingTables[key] ?? [];
    const existingKeySet = new Set(existing.map((t) => t.key.trim().toLowerCase()));
    const planned = plan.configOptions[key] ?? [];
    const toAddKeys =
      plan.configWriteMode === 'replace'
        ? planned.map((t) => t.key)
        : planned.filter((t) => !existingKeySet.has(t.key.trim().toLowerCase())).map((t) => t.key);

    configDiff[key] = {
      mode: plan.configWriteMode,
      existingCount: existing.length,
      plannedCount: planned.length,
      toAddKeys,
    };
  }

  return {
    existingRowCount: existingEntries.length,
    plannedRowCount: evaluatedRows.length,
    toAddCount,
    toRemoveCount,
    collisions,
    configDiff,
  };
}

export function formatDryRunReportMarkdown(params: {
  status: 'passed' | 'blocked';
  plan: MigrationPlan;
  manifest: ExpectedWarningManifest;
  tier1Errors: readonly Tier1ValidationError[];
  tier2BlockingErrors: readonly Tier2BlockingError[];
  diff: DryRunTargetDiff;
  excludedRowCount: number;
}): string {
  const { status, plan, manifest, tier1Errors, tier2BlockingErrors, diff, excludedRowCount } = params;
  const lines: string[] = [
    `# DryRunReport — ${status.toUpperCase()}`,
    '',
    `- **DocumentType**: \`${plan.documentTypeKey}\``,
    `- **Target Mode**: \`${plan.targetMode}\``,
    `- **Config Write Mode**: \`${plan.configWriteMode}\``,
    `- **Target Spreadsheet ID**: \`${manifest.targetSpreadsheetId ?? 'null (create)'}\``,
    `- **Plan Digest**: \`${manifest.planDigest}\``,
    `- **Expected Read Status**: \`${manifest.expectedReadStatus}\``,
    '',
    '## Row Summary',
    '',
    `- **Total Inspected**: ${plan.rowCount}`,
    `- **Excluded**: ${excludedRowCount}`,
    `- **Planned**: ${diff.plannedRowCount}`,
    `- **Existing Target Rows**: ${diff.existingRowCount}`,
    `- **To Add**: ${diff.toAddCount}`,
    `- **To Remove**: ${diff.toRemoveCount}`,
    `- **Identity.id Collisions**: ${diff.collisions.length}`,
  ];

  if (tier1Errors.length > 0) {
    lines.push('', '## Tier 1 Blocking Errors', '');
    for (const err of tier1Errors) {
      lines.push(`- [${err.code}]${err.rowNumber ? ` Row ${err.rowNumber}` : ''}: ${err.message}`);
    }
  }

  if (tier2BlockingErrors.length > 0) {
    lines.push('', '## Tier 2 Blocking Errors (Unapproved Partial Rows)', '');
    for (const err of tier2BlockingErrors) {
      lines.push(`- Row ${err.rowNumber} (\`${err.idGroup}\`): ${err.violations.map((v) => v.message).join(' | ')}`);
    }
  }

  if (manifest.expectedWarnings.length > 0) {
    lines.push('', '## Expected `partial_hydration` Warnings', '');
    for (const w of manifest.expectedWarnings) {
      lines.push(`- Row ${w.rowNumber} (\`${w.idGroup}\` / \`${w.identityId}\`) [${w.field}]: ${w.message}`);
    }
  }

  if (diff.collisions.length > 0) {
    lines.push('', '## Merge `Identity.id` Collisions', '');
    for (const c of diff.collisions) {
      lines.push(`- Row ${c.rowNumber} (\`${c.idGroup}\`): \`${c.identityId}\` (${c.reason})`);
    }
  }

  return lines.join('\n') + '\n';
}
