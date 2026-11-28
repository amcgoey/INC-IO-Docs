import type {
  InspectedLegacyRow,
  MigrationPlan,
  RowExclusionRule,
  ValueNormalizationRule,
} from './ports';

export interface MigrationPresetDefinition {
  name: string;
  statusMappings?: Record<string, string>;
  actionMappings?: Record<string, string>;
  valueRules?: ValueNormalizationRule[];
  exclusionRules?: RowExclusionRule[];
  zeroPadFields?: Array<{ fieldKey: string; minLength: number }>;
  trimAllFields?: boolean;
}

const PRESET_REGISTRY: ReadonlyMap<string, MigrationPresetDefinition> = new Map([
  [
    'legacy-status-normalization',
    {
      name: 'legacy-status-normalization',
      statusMappings: {
        'No Objection as Corrected': 'Approved as Noted',
        'No Objection As Corrected': 'Approved as Noted',
      },
    },
  ],
  [
    'strip-test-rows',
    {
      name: 'strip-test-rows',
      exclusionRules: [
        {
          fieldKey: 'title',
          equals: 'Test',
          caseInsensitive: true,
          reason: 'Template Test row',
        },
        {
          fieldKey: 'specTitle',
          equals: 'Test',
          caseInsensitive: true,
          reason: 'Template Test row',
        },
      ],
    },
  ],
  [
    'zero-pad-number-3',
    {
      name: 'zero-pad-number-3',
      zeroPadFields: [{ fieldKey: 'number', minLength: 3 }],
    },
  ],
  [
    'trim-whitespace',
    {
      name: 'trim-whitespace',
      trimAllFields: true,
    },
  ],
]);

export function getPresetDefinition(name: string): MigrationPresetDefinition {
  const preset = PRESET_REGISTRY.get(name);
  if (!preset) {
    throw new Error(`Unknown migration variation preset: "${name}"`);
  }
  return preset;
}

export interface TransformedMigrationRow {
  rowNumber: number;
  fields: Record<string, string | null>;
  link: string | null;
  linkAnomaly?: InspectedLegacyRow['linkAnomaly'];
  candidateLinks?: string[] | undefined;
}

function matchesExclusionRule(
  fields: Readonly<Record<string, string | null>>,
  rule: RowExclusionRule
): boolean {
  const raw = fields[rule.fieldKey];
  if (raw === null || raw === undefined) {
    return false;
  }
  const value = raw.trim();
  if (rule.equals !== undefined) {
    if (rule.caseInsensitive) {
      return value.toLowerCase() === rule.equals.trim().toLowerCase();
    }
    return value === rule.equals;
  }
  if (rule.matchesRegex !== undefined) {
    const regex = new RegExp(rule.matchesRegex, rule.caseInsensitive ? 'i' : undefined);
    return regex.test(value);
  }
  return false;
}

/**
 * Applies `MigrationPlan` exclusions, presets, value normalization rules, status/action mappings,
 * and per-row overrides to inspected legacy rows.
 */
export function transformInspectedRows(
  rows: readonly InspectedLegacyRow[],
  plan: MigrationPlan
): {
  includedRows: TransformedMigrationRow[];
  excludedRowNumbers: number[];
} {
  const presetDefs = plan.presets.map(getPresetDefinition);
  const excludedSet = new Set(plan.excludedRowNumbers);
  const allExclusionRules: RowExclusionRule[] = [...plan.exclusionRules];
  const allValueRules: ValueNormalizationRule[] = [...plan.valueRules];
  const zeroPadFields: Array<{ fieldKey: string; minLength: number }> = [];
  let trimAll = false;

  for (const preset of presetDefs) {
    if (preset.exclusionRules) {
      allExclusionRules.push(...preset.exclusionRules);
    }
    if (preset.valueRules) {
      allValueRules.push(...preset.valueRules);
    }
    if (preset.zeroPadFields) {
      zeroPadFields.push(...preset.zeroPadFields);
    }
    if (preset.trimAllFields) {
      trimAll = true;
    }
  }

  const includedRows: TransformedMigrationRow[] = [];
  const excludedRowNumbers: number[] = [];

  for (const row of rows) {
    if (excludedSet.has(row.rowNumber)) {
      excludedRowNumbers.push(row.rowNumber);
      continue;
    }

    const fields: Record<string, string | null> = { ...row.fields };
    let link = row.link;

    if (trimAll) {
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === 'string') {
          const trimmed = v.trim();
          fields[k] = trimmed.length > 0 ? trimmed : null;
        }
      }
    }

    // Apply per-row overrides before/alongside exclusion checks
    const override = plan.rowOverrides[String(row.rowNumber)];
    if (override?.fields) {
      for (const [k, v] of Object.entries(override.fields)) {
        fields[k] = v;
      }
    }
    if (override && override.link !== undefined) {
      link = override.link;
    }

    if (allExclusionRules.some((rule) => matchesExclusionRule(fields, rule))) {
      excludedRowNumbers.push(row.rowNumber);
      continue;
    }

    // Apply status/action mappings
    if (typeof fields.status === 'string' && plan.statusMappings[fields.status] !== undefined) {
      fields.status = plan.statusMappings[fields.status]!;
    }
    if (typeof fields.action === 'string' && plan.actionMappings[fields.action] !== undefined) {
      fields.action = plan.actionMappings[fields.action]!;
    }

    // Apply zero-pad rules
    for (const pad of zeroPadFields) {
      const val = fields[pad.fieldKey];
      if (typeof val === 'string' && /^\d+$/.test(val.trim()) && val.trim().length < pad.minLength) {
        fields[pad.fieldKey] = val.trim().padStart(pad.minLength, '0');
      }
    }

    // Apply declarative valueRules
    for (const rule of allValueRules) {
      const current = fields[rule.fieldKey];
      if (typeof current !== 'string') {
        continue;
      }
      const matched = rule.caseInsensitive
        ? current.trim().toLowerCase() === rule.from.trim().toLowerCase()
        : current === rule.from;
      if (matched) {
        fields[rule.fieldKey] = rule.to;
      }
    }

    const linkResolved = override && override.link !== undefined;
    includedRows.push({
      rowNumber: row.rowNumber,
      fields,
      link,
      ...(!linkResolved && row.linkAnomaly !== undefined ? { linkAnomaly: row.linkAnomaly } : {}),
      ...(!linkResolved && row.candidateLinks !== undefined ? { candidateLinks: row.candidateLinks } : {}),
    });
  }

  return { includedRows, excludedRowNumbers };
}
