import * as path from 'node:path';
import { Type } from '@sinclair/typebox';
import {
  DraftMigrationPlanSchema,
  ExpectedWarningManifestSchema,
  InspectMigrationResultSchema,
  MigrationPlanRefinementsSchema,
  MigrationPlanSchema,
  type ConfigWriteMode,
  type MigrationPlanRefinements,
  type TargetWriteMode,
} from '../features/migration/ports';
import { createMigrationCliWiring } from './migration.wiring';
import {
  fileExists,
  readJsonFile,
  resolveProjectWorkspaceDir,
  writeApplyScratchArtifact,
  writeDryRunScratchArtifacts,
  writeInspectScratchArtifacts,
  writePlanScratchArtifact,
  writeVerifyScratchArtifact,
} from '../infrastructure/scratch-workspace';

type ParsedCliArgs =
  | {
      command: 'inspect';
      documentTypeKey: string;
      legacySpreadsheetId: string;
      spaceNameOrId: string;
      selectedLogId?: string | undefined;
      manifestPath?: string | undefined;
      scratchRootDir: string;
    }
  | {
      command: 'plan';
      workspaceDir?: string | undefined;
      projectSlug?: string | undefined;
      refinementsPath?: string | undefined;
      targetMode?: TargetWriteMode | undefined;
      configWriteMode?: ConfigWriteMode | undefined;
      presets: string[];
      manifestPath?: string | undefined;
      scratchRootDir: string;
    }
  | {
      command: 'dry-run' | 'apply' | 'verify';
      workspaceDir?: string | undefined;
      projectSlug?: string | undefined;
      spaceNameOrId?: string | undefined;
      selectedLogId?: string | undefined;
      targetMode?: TargetWriteMode | undefined;
      manifestPath?: string | undefined;
      scratchRootDir: string;
    };

const VALID_TARGET_MODES: readonly TargetWriteMode[] = ['create', 'fresh', 'replace-tab', 'merge'];
const VALID_CONFIG_MODES: readonly ConfigWriteMode[] = ['additive', 'replace'];

function parseEnumFlag<T extends string>(flag: string, value: string, valid: readonly T[]): T {
  if (!valid.includes(value as T)) {
    throw new Error(`Invalid ${flag} "${value}". Expected one of: ${valid.join(', ')}.`);
  }
  return value as T;
}

interface SharedCliFlags {
  manifestPath?: string | undefined;
  scratchRootDir: string;
  workspaceDir?: string | undefined;
  projectSlug?: string | undefined;
  spaceNameOrId?: string | undefined;
  selectedLogId?: string | undefined;
}

function parseFlagPairs(
  args: readonly string[],
  allowedSharedFlags: ReadonlySet<string>,
  onCommandFlag: (flag: string, value: string) => boolean
): SharedCliFlags {
  const shared: SharedCliFlags = {
    scratchRootDir: path.resolve(process.cwd(), 'scratch/document-log-migrator'),
  };

  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid CLI argument near "${flag ?? ''}".`);
    }
    i++;

    if (allowedSharedFlags.has(flag)) {
      switch (flag) {
        case '--manifest':
          shared.manifestPath = path.resolve(value);
          continue;
        case '--scratch-dir':
          shared.scratchRootDir = path.resolve(value);
          continue;
        case '--workspace':
          shared.workspaceDir = path.resolve(value);
          continue;
        case '--project':
          shared.projectSlug = value;
          continue;
        case '--space':
          shared.spaceNameOrId = value;
          continue;
        case '--log-id':
          shared.selectedLogId = value;
          continue;
      }
    }

    if (!onCommandFlag(flag, value)) {
      throw new Error(`Unknown CLI flag "${flag}".`);
    }
  }

  return shared;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const [command, ...rest] = argv;

  if (command === 'inspect') {
    let documentTypeKey = '';
    let legacySpreadsheetId = '';

    const shared = parseFlagPairs(
      rest,
      new Set(['--manifest', '--scratch-dir', '--space', '--log-id']),
      (flag, value) => {
        switch (flag) {
          case '--type':
            documentTypeKey = value;
            return true;
          case '--legacy-id':
            legacySpreadsheetId = value;
            return true;
          default:
            return false;
        }
      }
    );

    if (!documentTypeKey || !legacySpreadsheetId || !shared.spaceNameOrId) {
      throw new Error('Missing required flags: --type, --legacy-id, and --space are all required.');
    }

    return {
      command,
      documentTypeKey,
      legacySpreadsheetId,
      spaceNameOrId: shared.spaceNameOrId,
      ...(shared.selectedLogId !== undefined ? { selectedLogId: shared.selectedLogId } : {}),
      ...(shared.manifestPath !== undefined ? { manifestPath: shared.manifestPath } : {}),
      scratchRootDir: shared.scratchRootDir,
    };
  }

  if (command === 'plan') {
    let refinementsPath: string | undefined;
    let targetMode: TargetWriteMode | undefined;
    let configWriteMode: ConfigWriteMode | undefined;
    const presets: string[] = [];

    const shared = parseFlagPairs(
      rest,
      new Set(['--manifest', '--scratch-dir', '--workspace', '--project']),
      (flag, value) => {
        switch (flag) {
          case '--refinements':
            refinementsPath = path.resolve(value);
            return true;
          case '--target-mode':
            targetMode = parseEnumFlag(flag, value, VALID_TARGET_MODES);
            return true;
          case '--config-mode':
            configWriteMode = parseEnumFlag(flag, value, VALID_CONFIG_MODES);
            return true;
          case '--preset':
            presets.push(value);
            return true;
          default:
            return false;
        }
      }
    );

    return {
      command,
      ...(shared.workspaceDir !== undefined ? { workspaceDir: shared.workspaceDir } : {}),
      ...(shared.projectSlug !== undefined ? { projectSlug: shared.projectSlug } : {}),
      ...(refinementsPath !== undefined ? { refinementsPath } : {}),
      ...(targetMode !== undefined ? { targetMode } : {}),
      ...(configWriteMode !== undefined ? { configWriteMode } : {}),
      presets,
      ...(shared.manifestPath !== undefined ? { manifestPath: shared.manifestPath } : {}),
      scratchRootDir: shared.scratchRootDir,
    };
  }

  if (command === 'dry-run' || command === 'apply' || command === 'verify') {
    let targetMode: TargetWriteMode | undefined;

    const shared = parseFlagPairs(
      rest,
      new Set(['--manifest', '--scratch-dir', '--workspace', '--project', '--space', '--log-id']),
      (flag, value) => {
        if (flag === '--mode') {
          targetMode = parseEnumFlag(flag, value, VALID_TARGET_MODES);
          return true;
        }
        return false;
      }
    );

    return {
      command,
      ...(shared.workspaceDir !== undefined ? { workspaceDir: shared.workspaceDir } : {}),
      ...(shared.projectSlug !== undefined ? { projectSlug: shared.projectSlug } : {}),
      ...(shared.spaceNameOrId !== undefined ? { spaceNameOrId: shared.spaceNameOrId } : {}),
      ...(shared.selectedLogId !== undefined ? { selectedLogId: shared.selectedLogId } : {}),
      ...(targetMode !== undefined ? { targetMode } : {}),
      ...(shared.manifestPath !== undefined ? { manifestPath: shared.manifestPath } : {}),
      scratchRootDir: shared.scratchRootDir,
    };
  }

  throw new Error(
    `Unsupported or missing command "${command ?? ''}". Supported commands: inspect, plan, dry-run, apply, verify.`
  );
}

export async function runMigratorCli(argv: readonly string[]): Promise<void> {
  const args = parseCliArgs(argv);
  const { logMigrationPort } = createMigrationCliWiring({
    ...(args.manifestPath !== undefined ? { manifestPath: args.manifestPath } : {}),
  });

  if (args.command === 'inspect') {
    const inspection = await logMigrationPort.inspect({
      documentTypeKey: args.documentTypeKey,
      legacySpreadsheetId: args.legacySpreadsheetId,
      spaceNameOrId: args.spaceNameOrId,
      ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
    });

    const projectSlug =
      inspection.target.status === 'ready' ||
      inspection.target.status === 'ambiguous' ||
      inspection.target.status === 'missing_log'
        ? inspection.target.space.name
        : args.spaceNameOrId;

    const artifacts = await writeInspectScratchArtifacts({
      scratchRootDir: args.scratchRootDir,
      projectSlug,
      inspection,
      draftPlan: inspection.draftPlan,
    });

    console.log(
      JSON.stringify(
        {
          documentTypeKey: inspection.documentTypeKey,
          primarySheetName: inspection.primarySheetName,
          rowCount: inspection.rows.length,
          skippedBlankOrErrorRows: inspection.skippedBlankOrErrorRows,
          targetStatus: inspection.target.status,
          deviations: inspection.deviations,
          warningCount: inspection.warnings.length,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  const workspaceDir = resolveProjectWorkspaceDir({
    workspaceDir: args.workspaceDir,
    scratchRootDir: args.scratchRootDir,
    projectSlug: args.projectSlug,
  });
  const inspection = await readJsonFile(
    path.join(workspaceDir, 'inspection.json'),
    InspectMigrationResultSchema
  );

  if (args.command === 'plan') {
    const planJsonPath = path.join(workspaceDir, 'plan.json');
    const draftPlanPath = path.join(workspaceDir, 'migration-plan.draft.json');
    const basePlanPath = (await fileExists(planJsonPath)) ? planJsonPath : draftPlanPath;
    const basePlan = await readJsonFile(
      basePlanPath,
      Type.Union([MigrationPlanSchema, DraftMigrationPlanSchema])
    );

    const fileRefinements = args.refinementsPath
      ? await readJsonFile(args.refinementsPath, MigrationPlanRefinementsSchema)
      : {};

    const refinements: MigrationPlanRefinements = {
      ...fileRefinements,
      ...(args.targetMode !== undefined ? { targetMode: args.targetMode } : {}),
      ...(args.configWriteMode !== undefined ? { configWriteMode: args.configWriteMode } : {}),
      ...(args.presets.length > 0
        ? { presets: [...(fileRefinements.presets ?? []), ...args.presets] }
        : {}),
    };

    const result = await logMigrationPort.plan({
      inspection,
      basePlan,
      refinements,
    });

    const artifacts = await writePlanScratchArtifact({
      workspaceDir,
      plan: result.plan,
    });

    console.log(
      JSON.stringify(
        {
          planDigest: result.planDigest,
          targetMode: result.plan.targetMode,
          configWriteMode: result.plan.configWriteMode,
          appliedPresets: result.appliedPresets,
          excludedRowCount: result.excludedRowCount,
          includedRowCount: result.includedRowCount,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  const plan = await readJsonFile(path.join(workspaceDir, 'plan.json'), MigrationPlanSchema);

  if (args.command === 'apply') {
    const expectedWarningManifest = await readJsonFile(
      path.join(workspaceDir, 'expected-warnings.manifest.json'),
      ExpectedWarningManifestSchema
    );
    const applyResult = await logMigrationPort.apply({
      plan,
      inspection,
      expectedWarningManifest,
      ...(args.targetMode !== undefined ? { targetMode: args.targetMode } : {}),
      ...(args.spaceNameOrId !== undefined ? { spaceNameOrId: args.spaceNameOrId } : {}),
      ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
    });

    const artifacts = await writeApplyScratchArtifact({
      workspaceDir,
      applyResult,
    });

    if (applyResult.status !== 'applied') {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          ...applyResult,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  if (args.command === 'verify') {
    const expectedWarningManifest = await readJsonFile(
      path.join(workspaceDir, 'expected-warnings.manifest.json'),
      ExpectedWarningManifestSchema
    );
    const verifyResult = await logMigrationPort.verify({
      documentTypeKey: plan.documentTypeKey,
      spaceNameOrId:
        args.spaceNameOrId ??
        plan.targetSpaceId ??
        (inspection.target.status !== 'missing_space' && inspection.target.status !== 'error'
          ? inspection.target.space.id
          : undefined),
      selectedLogId:
        args.selectedLogId ??
        expectedWarningManifest.targetSpreadsheetId ??
        plan.targetSpreadsheetId,
      expectedWarningManifest,
    });

    const artifacts = await writeVerifyScratchArtifact({
      workspaceDir,
      verifyResult,
    });

    if (verifyResult.status !== 'passed') {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          ...verifyResult,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  const dryRun = await logMigrationPort.dryRun({
    plan,
    inspection,
    ...(args.spaceNameOrId !== undefined ? { spaceNameOrId: args.spaceNameOrId } : {}),
    ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
  });

  const artifacts = await writeDryRunScratchArtifacts({
    workspaceDir,
    reportMarkdown: dryRun.reportMarkdown,
    manifest: dryRun.manifest,
  });

  if (dryRun.status === 'blocked') {
    process.exitCode = 1;
  }

  console.log(
    JSON.stringify(
      {
        status: dryRun.status,
        planDigest: dryRun.planDigest,
        tier1ErrorCount: dryRun.tier1Errors.length,
        tier2BlockingErrorCount: dryRun.tier2BlockingErrors.length,
        expectedReadStatus: dryRun.manifest.expectedReadStatus,
        expectedWarningCount: dryRun.manifest.expectedWarnings.length,
        diff: dryRun.diff,
        artifacts,
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  runMigratorCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
